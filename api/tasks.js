const crypto = require('crypto');
const {
  parsePriority, parseList, listSettings, publicLists, session, configured, load, mutate, cors, json, readBody,
  parseDate, dateOrNull, normalize, UUID, calendarToday,
} = require('./_lib');
const {
  parseRepeat, applyRepeatToTask, onDoneChange, removeRecurrence,
} = require('./_recurrence');

const validIso = (v) => { const d = new Date(v); return v && !isNaN(d) ? d.toISOString() : null; };

const MERGE_FIELDS = [
  'title', 'list', 'date', 'done', 'done_at', 'priority', 'pinned',
  'planned_date', 'original_date', 'rollovers', 'position', 'repeat',
  'recurrence_id', 'archived_at', 'source',
];
function fieldEqual(a, b) {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (typeof a === 'object' || typeof b === 'object') {
    try { return JSON.stringify(a ?? null) === JSON.stringify(b ?? null); } catch { return false; }
  }
  return false;
}
function taskContentEqual(a, b) {
  if (!a || !b) return false;
  return MERGE_FIELDS.every((k) => fieldEqual(a[k] ?? null, b[k] ?? null));
}
function changedFromBase(base, local) {
  if (!base || typeof base !== 'object') return MERGE_FIELDS.slice();
  return MERGE_FIELDS.filter((k) => local[k] !== undefined && !fieldEqual(base[k] ?? null, local[k] ?? null));
}
/** Merge fields this device changed onto the server's current task; same field = LWW incoming. */
function mergeChanged(server, incoming, base) {
  const out = { ...server };
  for (const k of changedFromBase(base, incoming)) {
    if (incoming[k] !== undefined) out[k] = incoming[k];
  }
  out.pinned = out.priority === 'high';
  return out;
}

function fields(b, { partial, today }) {
  const out = {};
  if (!partial || b.title !== undefined) {
    const t = typeof b.title === 'string' ? b.title.trim() : '';
    if (!t) throw new Error('title is required');
    out.title = t.slice(0, 500);
  }
  if (!partial) out.date = parseDate(b.date);
  else if (b.date !== undefined) out.date = parseDate(b.date);
  if (b.done !== undefined) {
    out.done = !!b.done;
    out.done_at = out.done ? validIso(b.done_at) || new Date().toISOString() : null;
  }
  if (b.position !== undefined) {
    const p = Number(b.position);
    if (!isFinite(p)) throw new Error('position must be a number');
    out.position = p;
  }
  // priority: "high"/"normal" or boolean; `high: true|false` and the legacy `pinned` flag are accepted as aliases.
  const pr = b.priority !== undefined ? b.priority : b.high !== undefined ? b.high : b.pinned !== undefined ? !!b.pinned : undefined;
  if (pr !== undefined) { out.priority = parsePriority(pr); out.pinned = out.priority === 'high'; }
  if (b.list !== undefined && b.list !== null && b.list !== '') out.list = String(b.list);   // resolved against current list names inside mutate()
  if (b.planned_date !== undefined) out.planned_date = dateOrNull(b.planned_date);
  if (b.original_date !== undefined) out.original_date = dateOrNull(b.original_date);
  if (b.rollovers !== undefined) out.rollovers = Math.max(0, Math.min(10000, parseInt(b.rollovers, 10) || 0));
  if (typeof b.source === 'string') out.source = b.source.slice(0, 40);
  if (b.recurrence_id !== undefined) out.recurrence_id = b.recurrence_id ? String(b.recurrence_id) : null;
  if (b.repeat !== undefined) {
    const due = out.date !== undefined ? out.date : null;
    const dow = due ? new Date(due + 'T12:00:00Z').getUTCDay() : new Date(today + 'T12:00:00Z').getUTCDay();
    const dom = due ? Number(due.slice(8, 10)) : Number(today.slice(8, 10));
    out.repeat = parseRepeat(b.repeat, { defaultDow: dow, defaultDom: dom });
  }
  return out;
}

/**
 * GET    /api/tasks              {tasks, lists}  (materializes due recurrences)
 * POST   /api/tasks              create/upsert; optional repeat
 * PATCH  /api/tasks?id=<uuid>    partial update (incl. done, repeat)
 * DELETE /api/tasks?id=<uuid>    delete (+ removes linked recurrence rule)
 * Requires the password cookie or an x-passcode header (see README).
 * DONE_DEV: send x-done-today: YYYY-MM-DD to simulate the calendar day.
 */
module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return json(res, 204, {});
  const auth = session(req);
  if (!auth) return json(res, 401, { error: 'invalid or missing passcode' });
  if (!configured()) return json(res, 503, { error: 'storage_not_configured' });
  const userId = auth.userId;
  const today = calendarToday(req);

  try {
    const id = req.query && req.query.id;
    if (req.method === 'GET') {
      // Single normalize+materialize path so spawned ids match the store. Skip the
      // write when nothing changed so polling GET doesn't thrash the blob.
      const data = await mutate(userId, (d) => ({ skip: true, value: d }), { today });
      const tasks = Object.values(data.tasks).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      return json(res, 200, { tasks, lists: publicLists(data) });
    }
    if (req.method === 'POST') {
      const b = readBody(req);
      const f = fields(b, { partial: false, today });
      const now = new Date().toISOString();
      const upsert = b.id !== undefined;
      if (upsert && !UUID.test(String(b.id))) throw new Error('id must be a uuid');
      const tid = upsert ? String(b.id).toLowerCase() : crypto.randomUUID();
      const stamp = (upsert && validIso(b.updated_at)) || now;
      let created = true;
      const task = await mutate(userId, (data) => {
        if (f.list) {
          try { f.list = parseList(f.list, listSettings(data)); }
          catch (e) { if (!upsert) throw e; f.list = 'personal'; }
        }
        const old = data.tasks[tid];
        if (data.deleted[tid] && data.deleted[tid] >= stamp) return { skip: true, value: null };
        // Build the client's desired task (full replace semantics from the body).
        const draft = {
          id: tid,
          title: f.title,
          list: f.list || (old && old.list) || 'personal',
          date: f.date,
          done: f.done ?? false,
          done_at: f.done_at ?? null,
          priority: f.priority || (old && old.priority) || 'normal',
          pinned: (f.priority || (old && old.priority)) === 'high',
          planned_date: f.planned_date !== undefined ? f.planned_date : old ? (f.date !== old.date ? f.date : old.planned_date ?? f.date) : f.date,
          original_date: f.original_date !== undefined ? f.original_date : old && f.date === old.date ? old.original_date ?? null : null,
          rollovers: f.rollovers ?? (old ? old.rollovers || 0 : 0),
          position: f.position ?? (old ? old.position : Date.now()),
          created_at: (upsert && validIso(b.created_at)) || (old && old.created_at) || now,
          source: f.source || (old && old.source) || (upsert ? 'app' : 'api'),
          repeat: f.repeat !== undefined ? f.repeat : (old && old.repeat) || null,
          recurrence_id: f.recurrence_id !== undefined ? f.recurrence_id : (old && old.recurrence_id) || null,
        };
        const archivedAt = validIso(b.archived_at) || (old && validIso(old.archived_at));
        if (archivedAt) draft.archived_at = archivedAt;

        // Optimistic concurrency via prev_updated_at (server-confirmed revision the client started from).
        const prev = validIso(b.prev_updated_at) || validIso(b.base_updated_at);
        const baseSnap = b.base && typeof b.base === 'object' ? b.base : null;
        if (old && prev && old.updated_at !== prev) {
          // Lost response / idempotent retry: payload already matches server → succeed.
          if (taskContentEqual(old, draft)) return { skip: true, value: old };
          // Different fields from two devices: merge this client's changes onto server copy.
          if (baseSnap) {
            Object.assign(draft, mergeChanged(old, draft, baseSnap));
            draft.id = tid;
            draft.created_at = old.created_at || draft.created_at;
          } else {
            const err = new Error('revision'); err.status = 409; err.code = 'revision'; err.task = old; throw err;
          }
        } else if (old && !prev && old.updated_at > stamp) {
          if (taskContentEqual(old, draft)) return { skip: true, value: old };
          const err = new Error('revision'); err.status = 409; err.code = 'revision'; err.task = old; throw err;
        }

        created = !old;
        delete data.deleted[tid];
        const wasDone = !!(old && old.done);
        // Server clock for updated_at — avoids cross-device clock skew fighting.
        const t = { ...draft, updated_at: now, pinned: draft.priority === 'high' };
        if (f.repeat !== undefined) applyRepeatToTask(data, t, f.repeat, today);
        else if (t.recurrence_id) applyRepeatToTask(data, t, undefined, today);
        if (old && wasDone !== !!t.done && t.recurrence_id) onDoneChange(data, t, !!t.done, today);
        data.tasks[tid] = t;
        return t;
      }, { today });
      if (!task) return json(res, 200, { task: null, deleted: true });
      return json(res, upsert ? 200 : created ? 201 : 200, { task });
    }
    if (req.method === 'PATCH') {
      if (!id || !UUID.test(id)) throw new Error('?id=<uuid> required');
      const b = readBody(req);
      const f = fields(b, { partial: true, today });
      const task = await mutate(userId, (data) => {
        if (f.list) f.list = parseList(f.list, listSettings(data));
        const old = data.tasks[id];
        if (!old) return { skip: true, value: null };
        const wasDone = !!old.done;
        const moved = f.date !== undefined && f.date !== old.date;
        const t = {
          ...old, ...f,
          ...(moved ? { planned_date: f.planned_date !== undefined ? f.planned_date : f.date, original_date: f.original_date !== undefined ? f.original_date : null } : {}),
          updated_at: new Date().toISOString(),
        };
        if (f.repeat !== undefined) applyRepeatToTask(data, t, f.repeat, today);
        else if (t.recurrence_id && (f.title !== undefined || f.list !== undefined || f.priority !== undefined)) {
          applyRepeatToTask(data, t, undefined, today);
        }
        if (f.done !== undefined && wasDone !== !!t.done) onDoneChange(data, t, !!t.done, today);
        return (data.tasks[id] = t);
      }, { today });
      return task ? json(res, 200, { task }) : json(res, 404, { error: 'not found' });
    }
    if (req.method === 'DELETE') {
      if (!id || !UUID.test(id)) throw new Error('?id=<uuid> required');
      await mutate(userId, (data) => {
        const old = data.tasks[id];
        if (old && old.recurrence_id) removeRecurrence(data, old.recurrence_id);
        delete data.tasks[id];
        data.deleted[id] = new Date().toISOString();
        return true;
      }, { today });
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'method not allowed' });
  } catch (e) {
    if (e.status === 409) {
      // revision = stale task version (has task); bare "write conflict" = blob ETag retry
      return json(res, 409, {
        error: e.message || 'conflict',
        code: e.code || (e.task ? 'revision' : 'write_conflict'),
        task: e.task || null,
      });
    }
    return json(res, 400, { error: e.message });
  }
};
