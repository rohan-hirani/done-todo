// Schedule-based recurring tasks (not spawn-on-checkoff).
// Rules live in data.recurrences[id]; open/completed tasks carry recurrence_id + repeat.
const crypto = require('crypto');

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FREQS = new Set(['daily', 'weekdays', 'weekly', 'monthly']);

function addDaysYmd(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dowOf(ymd) {
  return new Date(ymd + 'T12:00:00Z').getUTCDay(); // 0=Sun … 6=Sat
}

function dayOfMonth(ymd) {
  return Number(ymd.slice(8, 10));
}

function daysInMonth(ymd) {
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function maxYmd(a, b) {
  return a >= b ? a : b;
}

/** First calendar date of the recurrence strictly after afterYmd. */
function nextOccurrence(repeat, afterYmd) {
  if (!repeat || !FREQS.has(repeat.freq)) throw new Error('invalid repeat');
  let ymd = addDaysYmd(afterYmd, 1);
  for (let i = 0; i < 400; i++) {
    if (matchesRepeat(repeat, ymd)) return ymd;
    ymd = addDaysYmd(ymd, 1);
  }
  throw new Error('could not find next occurrence');
}

function matchesRepeat(repeat, ymd) {
  const dow = dowOf(ymd);
  if (repeat.freq === 'daily') return true;
  if (repeat.freq === 'weekdays') return dow >= 1 && dow <= 5;
  if (repeat.freq === 'weekly') return dow === (repeat.dow | 0);
  if (repeat.freq === 'monthly') {
    const dom = Math.min(Math.max(1, repeat.dom | 0 || 1), 31);
    return dayOfMonth(ymd) === Math.min(dom, daysInMonth(ymd));
  }
  return false;
}

/**
 * Parse repeat from API/client body.
 * null/false/'off' → null (clear). undefined → leave unchanged (partial).
 * Object: { freq, dow?, dom? } or string aliases.
 */
function parseRepeat(v, { defaultDow = 5, defaultDom = 1 } = {}) {
  if (v === undefined) return undefined;
  if (v === null || v === false || v === '' || v === 'off' || v === 'none') return null;
  if (typeof v === 'string') {
    const k = v.trim().toLowerCase();
    if (k === 'daily') return { freq: 'daily' };
    if (k === 'weekdays' || k === 'weekday') return { freq: 'weekdays' };
    if (k === 'monthly') return { freq: 'monthly', dom: defaultDom };
    if (k === 'weekly') return { freq: 'weekly', dow: defaultDow };
    const m = k.match(/^weekly[:\s-]?([0-6]|sun|mon|tue|wed|thu|fri|sat)$/i);
    if (m) return { freq: 'weekly', dow: parseDow(m[1], defaultDow) };
  }
  if (typeof v === 'object') {
    const freq = String(v.freq || '').trim().toLowerCase();
    if (!FREQS.has(freq)) throw Object.assign(new Error('invalid repeat freq (daily|weekdays|weekly|monthly)'), { status: 400 });
    if (freq === 'daily') return { freq: 'daily' };
    if (freq === 'weekdays') return { freq: 'weekdays' };
    if (freq === 'weekly') {
      const dow = v.dow !== undefined ? parseDow(v.dow, defaultDow) : (Array.isArray(v.days) && v.days.length ? parseDow(v.days[0], defaultDow) : defaultDow);
      return { freq: 'weekly', dow };
    }
    if (freq === 'monthly') {
      const dom = v.dom !== undefined ? Math.min(31, Math.max(1, parseInt(v.dom, 10) || defaultDom)) : defaultDom;
      return { freq: 'monthly', dom };
    }
  }
  throw Object.assign(new Error('invalid repeat'), { status: 400 });
}

function parseDow(v, fallback = 5) {
  if (typeof v === 'number' && v >= 0 && v <= 6) return v | 0;
  const k = String(v == null ? '' : v).trim().toLowerCase();
  if (/^[0-6]$/.test(k)) return +k;
  const map = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  if (k in map) return map[k];
  return fallback;
}

function publicRepeat(r) {
  if (!r) return null;
  if (r.freq === 'daily') return { freq: 'daily' };
  if (r.freq === 'weekdays') return { freq: 'weekdays' };
  if (r.freq === 'weekly') return { freq: 'weekly', dow: r.dow | 0 };
  if (r.freq === 'monthly') return { freq: 'monthly', dom: r.dom | 0 || 1 };
  return null;
}

function repeatLabel(r) {
  const p = publicRepeat(r);
  if (!p) return '';
  if (p.freq === 'daily') return '↻ Daily';
  if (p.freq === 'weekdays') return '↻ Weekdays';
  if (p.freq === 'weekly') return '↻ ' + DOW_NAMES[p.dow | 0];
  if (p.freq === 'monthly') return '↻ Monthly';
  return '';
}

function ensureRecurrences(data) {
  if (!data.recurrences || typeof data.recurrences !== 'object' || Array.isArray(data.recurrences)) data.recurrences = {};
  return data.recurrences;
}

function highPosition(data, listId, exceptId) {
  let max = -Infinity;
  for (const t of Object.values(data.tasks || {})) {
    if (!t || t.id === exceptId || t.done || t.priority !== 'high' || t.list !== listId) continue;
    const p = Number(t.position);
    if (Number.isFinite(p) && p > max) max = p;
  }
  return max === -Infinity ? Date.now() : max + 1;
}

const UUID_OK = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));

/** Stable spawn id so GET's preview-normalize and mutate-normalize create the same task. */
function spawnTaskId(ruleId, nextDate) {
  const h = crypto.createHash('sha256').update(`done-recurrence:${ruleId}:${nextDate}`).digest();
  h[6] = (h[6] & 0x0f) | 0x40;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = h.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** On complete: advance next_date. On uncheck: clear next_date (open instance covers the series). */
function onDoneChange(data, task, becameDone, today) {
  ensureRecurrences(data);
  if (!task.recurrence_id) return;
  const rule = data.recurrences[task.recurrence_id];
  if (!rule || !rule.repeat) return;
  if (becameDone) {
    rule.next_date = nextOccurrence(rule.repeat, maxYmd(today, task.date || today));
    rule.title = task.title;
    rule.list = task.list || rule.list;
    rule.priority = task.priority === 'high' ? 'high' : 'normal';
    rule.updated_at = new Date().toISOString();
  } else {
    rule.next_date = null;
    rule.updated_at = new Date().toISOString();
  }
}

function removeRecurrence(data, recurrenceId) {
  if (!recurrenceId) return;
  ensureRecurrences(data);
  delete data.recurrences[recurrenceId];
}

/**
 * Spawn open tasks for rules whose next_date <= today when no open instance exists.
 * Returns true if data changed.
 */
function materializeRecurrences(data, today) {
  ensureRecurrences(data);
  data.tasks = data.tasks || {};
  let changed = false;
  const now = new Date().toISOString();
  for (const rule of Object.values(data.recurrences)) {
    if (!rule || !rule.repeat || !rule.next_date) continue;
    if (rule.next_date > today) continue;
    const open = Object.values(data.tasks).find((t) => t && t.recurrence_id === rule.id && !t.done);
    if (open) continue;
    const tid = spawnTaskId(rule.id, rule.next_date);
    // Already have this occurrence (e.g. completed same-day id collision) — don't overwrite.
    if (data.tasks[tid]) continue;
    const priority = rule.priority === 'high' ? 'high' : 'normal';
    const position = priority === 'high' ? highPosition(data, rule.list || 'personal', null) : Date.now();
    data.tasks[tid] = {
      id: tid,
      title: rule.title,
      list: rule.list || 'personal',
      date: null,
      planned_date: null,
      original_date: null,
      rollovers: 0,
      done: false,
      done_at: null,
      priority,
      pinned: priority === 'high',
      position,
      created_at: now,
      updated_at: now,
      source: 'recurrence',
      repeat: publicRepeat(rule.repeat),
      recurrence_id: rule.id,
    };
    // Keep next_date until completed so re-GET won't advance; open task blocks duplicates.
    changed = true;
  }
  return changed;
}

/** Upsert/clear recurrence when creating or updating a task with a repeat field. */
function applyRepeatToTask(data, task, repeat, today, { fromPartial = false } = {}) {
  ensureRecurrences(data);
  if (repeat === undefined) {
    // Preserve existing; still sync rule metadata from task fields if linked
    if (task.recurrence_id && data.recurrences[task.recurrence_id] && task.repeat) {
      const rule = data.recurrences[task.recurrence_id];
      rule.title = task.title;
      rule.list = task.list || rule.list;
      rule.priority = task.priority === 'high' ? 'high' : 'normal';
      rule.updated_at = new Date().toISOString();
    }
    return;
  }
  if (repeat === null) {
    removeRecurrence(data, task.recurrence_id);
    task.repeat = null;
    task.recurrence_id = null;
    return;
  }
  const id = (task.recurrence_id && UUID_OK(task.recurrence_id)) ? task.recurrence_id : crypto.randomUUID();
  const prev = data.recurrences[id];
  task.recurrence_id = id;
  task.repeat = publicRepeat(repeat);
  let next_date;
  if (task.done) {
    next_date = nextOccurrence(task.repeat, maxYmd(today, task.date || today));
  } else if (prev && prev.next_date != null) {
    next_date = prev.next_date;
  } else {
    next_date = nextOccurrence(task.repeat, maxYmd(today, task.date || today));
  }
  data.recurrences[id] = {
    id,
    title: task.title,
    list: task.list || 'personal',
    priority: task.priority === 'high' ? 'high' : 'normal',
    repeat: task.repeat,
    next_date,
    updated_at: new Date().toISOString(),
    created_at: (prev && prev.created_at) || new Date().toISOString(),
  };
}

module.exports = {
  DOW_NAMES, addDaysYmd, nextOccurrence, matchesRepeat, parseRepeat, parseDow, publicRepeat, repeatLabel,
  ensureRecurrences, materializeRecurrences, onDoneChange, removeRecurrence, applyRepeatToTask, maxYmd, highPosition,
  spawnTaskId,
};
