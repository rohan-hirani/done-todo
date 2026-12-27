const crypto = require('crypto');

const TZ = () => process.env.APP_TZ || 'America/New_York';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = () => process.env.DONE_SECRET || 'dev-only-secret';

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest(); }

// ── password gate (legacy single-passcode + multi-user accounts) ─────────────
// Legacy: APP_PASSCODE (case-insensitive). Browsers get a signed httpOnly cookie;
// scripts/assistant may send the header "x-passcode" instead (always the legacy store).
// Accounts: username + scrypt password hash in done/accounts.json; each user gets
 // done/users/<username>/tasks.json. Cookie payload identifies the account.
const PASSWORD = () => String(process.env.APP_PASSCODE || 'rohan').trim().toLowerCase();
const COOKIE = 'done_auth';
const LEGACY_USER = 'legacy';
const USER_RE = /^[a-z][a-z0-9_-]{2,31}$/;
const RESERVED = new Set(['legacy', 'accounts', 'admin', 'root', 'api', 'done', 'system', 'null', 'undefined']);
function legacyToken() { return crypto.createHmac('sha256', SECRET()).update('done-v1:' + PASSWORD()).digest('hex'); }
function eq(a, b) { return crypto.timingSafeEqual(sha(a), sha(b)); }
const passwordOk = (p) => eq(String(p == null ? '' : p).trim().toLowerCase(), PASSWORD());

function passcodeFrom(req) {
  // Only the dedicated header (and Bearer when it is the APP_PASSCODE) open the legacy store.
  // Session tokens use x-done-session (or a Bearer that looks like a signed v2 token).
  const h = req.headers['x-passcode'];
  if (h) return String(h);
  const a = req.headers.authorization || '';
  const bearer = a.replace(/^Bearer\s+/i, '');
  if (bearer && passwordOk(bearer)) return bearer;
  return '';
}
/** Raw x-done-session header when present (including invalid values). */
function doneSessionHeader(req) {
  const h = req.headers['x-done-session'];
  if (h === undefined || h === null) return null;
  const s = String(h).trim();
  return s === '' ? null : s;
}
function sessionTokenFrom(req) {
  const h = doneSessionHeader(req);
  if (h) return h;
  const a = req.headers.authorization || '';
  const bearer = a.replace(/^Bearer\s+/i, '').trim();
  // A v2 session token is "base64url.hmacHex" — never treat a raw passcode as a session.
  if (bearer && bearer.includes('.') && !passwordOk(bearer)) return bearer;
  return '';
}
function cookieFrom(req) {
  const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}
function cookieSecure(req) {
  if (process.env.DONE_DEV) return false;
  const proto = String(req && (req.headers['x-forwarded-proto'] || '') || '').split(',')[0].trim();
  return proto === 'https' || !proto;
}
function cookieAttrs(req, maxAge) {
  return `Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${cookieSecure(req) ? '; Secure' : ''}`;
}

// Signed session cookie: base64url({v:2,u}) + '.' + hmac hex. Old HMAC-of-passcode cookies still mean legacy.
function signSession(userId) {
  const payload = Buffer.from(JSON.stringify({ v: 2, u: String(userId) }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET()).update('done-v2:' + payload).digest('hex');
  return `${payload}.${sig}`;
}
function parseSessionCookie(raw) {
  if (!raw) return null;
  if (eq(raw, legacyToken())) return { userId: LEGACY_USER };
  const i = raw.lastIndexOf('.');
  if (i < 1) return null;
  const payload = raw.slice(0, i), sig = raw.slice(i + 1);
  if (!/^[0-9a-f]{64}$/i.test(sig)) return null;
  const expect = crypto.createHmac('sha256', SECRET()).update('done-v2:' + payload).digest('hex');
  if (!eq(sig.toLowerCase(), expect.toLowerCase())) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || data.v !== 2 || typeof data.u !== 'string') return null;
    if (data.u === LEGACY_USER) return { userId: LEGACY_USER };
    if (!USER_RE.test(data.u) || RESERVED.has(data.u)) return null;
    return { userId: data.u };
  } catch { return null; }
}

/**
 * Resolve the caller. Order:
 *  1) x-passcode / Bearer APP_PASSCODE → always legacy (scheduled jobs, assistants)
 *  2) x-done-session (or Bearer session token) → that account (multi-account / multi-device)
 *  3) done_auth cookie → active cookie session
 * If x-done-session is present but invalid, returns null (401) — never falls back to the cookie.
 * Sessions are HMAC-signed and not stored server-side, so many devices can stay signed
 * into the same account; clearing a cookie/token on one device never revokes the others.
 * @returns {{ userId: string } | null}
 */
function session(req) {
  const pass = passcodeFrom(req);
  if (pass && passwordOk(pass)) return { userId: LEGACY_USER };
  const explicit = doneSessionHeader(req);
  if (explicit !== null) {
    // Present but invalid → reject; do not silently use another account's cookie.
    return parseSessionCookie(explicit);
  }
  const a = req.headers.authorization || '';
  const bearer = a.replace(/^Bearer\s+/i, '').trim();
  if (bearer && bearer.includes('.') && !passwordOk(bearer)) {
    return parseSessionCookie(bearer);
  }
  return parseSessionCookie(cookieFrom(req));
}
function authed(req) { return !!session(req); }
function setAuthCookie(res, userId = LEGACY_USER, req) {
  const token = signSession(userId);
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs(req, 31536000)}`);
  return token;
}
function clearAuthCookie(res, req) {
  // Device-local only: there is no server session list to revoke.
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(req, 0)}`);
}

function normalizeUsername(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}
function validateUsername(v) {
  const u = normalizeUsername(v);
  if (!USER_RE.test(u)) throw Object.assign(new Error('username must be 3–32 chars: start with a letter, then letters, numbers, _ or -'), { status: 400 });
  if (RESERVED.has(u)) throw Object.assign(new Error('that username is reserved'), { status: 400 });
  return u;
}
function validatePassword(v) {
  const p = String(v == null ? '' : v);
  if (p.length < 4) throw Object.assign(new Error('password must be at least 4 characters'), { status: 400 });
  if (p.length > 200) throw Object.assign(new Error('password is too long'), { status: 400 });
  return p;
}

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(String(password), salt, 64, SCRYPT);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}
function verifyPassword(password, saltHex, hashHex) {
  try {
    const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64, SCRYPT);
    const expect = Buffer.from(hashHex, 'hex');
    return expect.length === hash.length && crypto.timingSafeEqual(hash, expect);
  } catch { return false; }
}

function dayKey(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
/** Calendar "today" in APP_TZ; DONE_TODAY or x-done-today (DONE_DEV) override for tests. */
function calendarToday(req) {
  if (process.env.DONE_DEV && req) {
    const h = req.headers && (req.headers['x-done-today'] || req.headers['X-Done-Today']);
    const q = req.query && req.query.today;
    const v = String(h || q || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  }
  if (process.env.DONE_TODAY && /^\d{4}-\d{2}-\d{2}$/.test(String(process.env.DONE_TODAY).trim())) return String(process.env.DONE_TODAY).trim();
  return dayKey(0);
}

const nyDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
const dateOrNull = (v) => { if (v === null || v === undefined || v === '') return null; const s = String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z'))) throw new Error('invalid date'); return s; };

// Backfills (lists, priority, planned_date) and the one-time v9 due-date migration run in normalize() below.
// Does not touch updated_at except for the migration. Returns true if anything changed.
// Topic lists live in the blob doc as data.lists = [{id, name, color, order}] so every device shows the same
// names, colors and order. Ids are stable slugs (built-ins: personal, website, ir, social; user-added lists get a
// slug generated from their name). "personal" always exists and is the fallback: tasks whose list is missing or
// unknown (pre-lists tasks, or tasks of a deleted list) live there.
const DEFAULT_LISTS = [
  { id: 'personal', name: 'Personal', color: '#e5484d', order: 0 },
  { id: 'ir', name: 'Investor Relations', color: '#2fb36d', order: 1 },
  { id: 'social', name: 'Social Media', color: '#a855f7', order: 2 },
  { id: 'website', name: 'Strategy.com', color: '#2f6bff', order: 3 },
];
// Fresh accounts get these starter lists (rename/recolor/reorder/add/delete freely). Legacy store keeps DEFAULT_LISTS.
const STARTER_LISTS = [
  { id: 'personal', name: 'Personal', color: '#e5484d', order: 0 },
  { id: 'work', name: 'Work', color: '#2f6bff', order: 1 },
  { id: 'errands', name: 'Errands', color: '#2fb36d', order: 2 },
];
const LIST_ALIASES = { web: 'website', site: 'website', investor: 'ir', investors: 'ir', 'investor relations': 'ir', 'investor-relations': 'ir', investor_relations: 'ir', 'social media': 'social', 'social-media': 'social', social_media: 'social' };
const MAX_LISTS = 20;
const HEX = /^#[0-9a-f]{6}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const cleanName = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40);
const slugify = (name) => cleanName(name).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'list';
function uniqueSlug(base, taken) { let id = base, n = 2; while (taken.has(id)) id = `${base}-${n++}`; return id; }
// Valid, de-duplicated lists sorted by order (orders renumbered 0..n-1). Seeds the defaults when nothing is saved.
function listSettings(data, fallbackLists = DEFAULT_LISTS) {
  const saved = Array.isArray(data && data.lists) && data.lists.length ? data.lists : fallbackLists;
  const seen = new Set(), out = [];
  saved.forEach((s, i) => {
    if (!s || !SLUG.test(String(s.id || '')) || seen.has(s.id) || out.length >= MAX_LISTS) return;
    seen.add(s.id);
    const d = fallbackLists.find((x) => x.id === s.id) || DEFAULT_LISTS.find((x) => x.id === s.id);
    out.push({ id: s.id, name: cleanName(s.name) || (d ? d.name : s.id), color: HEX.test(String(s.color || '')) ? String(s.color).toLowerCase() : d ? d.color : '#7d838d', order: Number.isFinite(+s.order) ? +s.order : 1000 + i, ...(s.updated_at ? { updated_at: s.updated_at } : {}) });
  });
  if (!seen.has('personal')) out.unshift({ ...(fallbackLists.find((x) => x.id === 'personal') || DEFAULT_LISTS[0]), order: -1 });
  out.sort((a, b) => a.order - b.order);
  out.forEach((l, i) => { l.order = i; });
  return out;
}
const publicLists = (data) => listSettings(data).map(({ id, name, color, order }) => ({ id, name, color, order }));
// Accepts a list id, the list's current display name (case-insensitive), or a legacy alias. Ids win over names.
function parseList(v, lists = DEFAULT_LISTS) {
  if (v === undefined || v === null || v === '') return 'personal';
  const k = String(v).replace(/\s+/g, ' ').trim().toLowerCase();
  if (lists.some((l) => l.id === k)) return k;
  const byName = lists.find((l) => l.name.toLowerCase() === k);
  if (byName) return byName.id;
  if (LIST_ALIASES[k] && lists.some((l) => l.id === LIST_ALIASES[k])) return LIST_ALIASES[k];
  throw new Error('invalid list (use a list id or name: ' + lists.map((l) => `${l.id} = ${l.name}`).join(', ') + ')');
}

// Priority: "high" | "normal". Accepts "high"/"normal"/"low"/"none", true/false, "!" and null. Replaces the old Top-3 `pinned` star.
function parsePriority(v) {
  if (v === true) return 'high';
  if (v === false || v === null || v === undefined) return 'normal';
  const k = String(v).trim().toLowerCase();
  if (['high', '!', 'urgent', 'true', '1', 'yes'].includes(k)) return 'high';
  if (['normal', 'none', 'low', '', 'false', '0', 'no'].includes(k)) return 'normal';
  throw new Error('invalid priority (use "high" or "normal", or true/false)');
}

// One-time v9 migration: before v8, every task had a "day" (date) that auto-rolled forward; since v8 `date` is an
// optional due date. Open tasks created before v8 get their old day cleared (kept in `pre_v9_date` for reference).
const V8_CUTOFF = '2026-11-02T00:00:00.000Z';
const { materializeRecurrences, ensureRecurrences } = require('./_recurrence');
function normalize(data, today = calendarToday()) {
  let changed = false;
  data.tasks = data.tasks || {};
  data.deleted = data.deleted || {};
  ensureRecurrences(data);
  const lists = listSettings(data);
  if (JSON.stringify(lists) !== JSON.stringify(data.lists)) { data.lists = lists; changed = true; }   // seed/repair list settings
  const ids = new Set(lists.map((l) => l.id));
  data.migrations = data.migrations || {};
  if (!data.migrations.v9_due_dates) {
    const now = new Date().toISOString();
    for (const t of Object.values(data.tasks)) {
      if (!t.done && t.date && (t.created_at || '') < V8_CUTOFF) { t.pre_v9_date = t.date; t.date = null; t.updated_at = now; }
    }
    data.migrations.v9_due_dates = now;
    changed = true;
  }
  for (const t of Object.values(data.tasks)) {
    if (!('planned_date' in t)) { t.planned_date = t.date || null; changed = true; }   // backfill: first scheduled date (Someday stays unplanned)
    if (t.rollovers === undefined) { t.rollovers = 0; changed = true; }
    if (!ids.has(t.list)) { t.list = 'personal'; changed = true; }   // backfill: pre-lists tasks / deleted lists -> Personal
    if (t.priority !== 'high' && t.priority !== 'normal') { t.priority = t.pinned ? 'high' : 'normal'; changed = true; }   // migrate Top-3 stars to high priority
    if (t.pinned !== (t.priority === 'high')) { t.pinned = t.priority === 'high'; changed = true; }   // keep legacy mirror in sync
    // Timestamps: created_at (create) + done_at (complete). Never invent dates — UUID v4 ids encode no time.
    // Ensure done_at key exists (null when open) so every task has a stable shape; leave missing created_at alone.
    if (!('done_at' in t)) { t.done_at = null; changed = true; }
    if (!('repeat' in t)) { t.repeat = null; changed = true; }
    if (!('recurrence_id' in t)) { t.recurrence_id = null; changed = true; }
    // Preserve archived_at if a future/legacy writer set it; archive UI still derives membership from done_at.
    // No auto-rollover: `date` is a due date and stays put; past-due open tasks show as Overdue.
  }
  if (materializeRecurrences(data, today)) changed = true;
  return changed;
}

function parseDate(v) {
  if (v === undefined) return null;   // no due date unless one is given
  if (v === null) return null;
  const s = String(v).trim().toLowerCase();
  if (s === '' || s === 'someday' || s === 'null') return null;
  if (s === 'today') return dayKey(0);
  if (s === 'tomorrow') return dayKey(1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(s + 'T00:00:00Z');
    if (!isNaN(d) && d.toISOString().slice(0, 10) === s) return s;
  }
  throw new Error('invalid date (use YYYY-MM-DD, "today", "tomorrow", "someday" or null)');
}

function configured() {
  return !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.DONE_DEV);
}

// ── storage: one JSON document per account in a private Vercel Blob ──────────
// Legacy (APP_PASSCODE / x-passcode): done/tasks.json — never moved or renamed.
// Per-user accounts: done/users/<username>/tasks.json
// Accounts registry: done/accounts.json { users: { [username]: { salt, hash, created_at } } }
// Writes use the blob ETag (optimistic concurrency) and retry on conflict, so
// concurrent writers (phone, laptop, assistant) never clobber each other.
const { put, get, BlobPreconditionFailedError } = require('@vercel/blob');
const LEGACY_PATH = 'done/tasks.json';
const ACCOUNTS_PATH = 'done/accounts.json';

function tasksPath(userId) {
  if (!userId || userId === LEGACY_USER) return LEGACY_PATH;
  if (!USER_RE.test(userId) || RESERVED.has(userId)) throw Object.assign(new Error('invalid user'), { status: 400 });
  return `done/users/${userId}/tasks.json`;
}

function emptyDoc(lists = STARTER_LISTS) {
  const now = new Date().toISOString();
  return {
    tasks: {},
    deleted: {},
    lists: lists.map((l, i) => ({ ...l, order: i })),
    recurrences: {},
    migrations: { v9_due_dates: now },
  };
}

const memTasks = new Map();   // DONE_DEV only
let memAccounts = { users: {} };

function memGet(userId) {
  const id = userId || LEGACY_USER;
  if (!memTasks.has(id)) memTasks.set(id, emptyDoc(id === LEGACY_USER ? DEFAULT_LISTS : STARTER_LISTS));
  return JSON.parse(JSON.stringify(memTasks.get(id)));
}
function memSet(userId, data) { memTasks.set(userId || LEGACY_USER, data); }

async function loadBlob(path) {
  const r = await get(path, { access: 'private', useCache: false });
  if (!r || r.statusCode !== 200) return { data: null, etag: null };
  const text = await new Response(r.stream).text();
  const data = JSON.parse(text || '{}');
  return { data, etag: String(r.blob.etag || '').replace(/^W\//, '') || null };
}

async function putBlob(path, data, etag) {
  await put(path, JSON.stringify(data), {
    access: 'private', contentType: 'application/json', addRandomSuffix: false,
    allowOverwrite: true, ...(etag ? { ifMatch: etag } : {}),
  });
}

async function mutateBlob(path, seed, fn) {
  for (let i = 0; i < 9; i++) {
    let { data, etag } = await loadBlob(path);
    if (!data) data = typeof seed === 'function' ? seed() : JSON.parse(JSON.stringify(seed));
    const result = await fn(data);
    if (result && result.skip) return result.value;
    try {
      await putBlob(path, data, etag);
      return result;
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError || /precondition|etag/i.test(String(e && e.message))) { await new Promise((r) => setTimeout(r, 120 * (i + 1) + Math.random() * 150)); continue; }
      throw e;
    }
  }
  const err = new Error('write conflict, please retry'); err.status = 409; throw err;
}

async function load(userId = LEGACY_USER) {
  if (process.env.DONE_DEV) return { data: memGet(userId), etag: null };
  const { data, etag } = await loadBlob(tasksPath(userId));
  if (!data) return { data: emptyDoc(userId === LEGACY_USER ? DEFAULT_LISTS : STARTER_LISTS), etag: null };
  return {
    data: {
      tasks: data.tasks || {},
      deleted: data.deleted || {},
      lists: data.lists || null,
      recurrences: data.recurrences || {},
      migrations: data.migrations || {},
    },
    etag,
  };
}

async function mutate(userId, fn, opts = {}) {
  // Back-compat: mutate(fn) treated as legacy store (should not be used by new callers).
  if (typeof userId === 'function') { opts = fn || {}; fn = userId; userId = LEGACY_USER; }
  const id = userId || LEGACY_USER;
  const today = opts.today || calendarToday();
  if (process.env.DONE_DEV) {
    const data = memGet(id);
    const changed = !!normalize(data, today);
    const result = await fn(data);
    // Persist handler writes, or normalize/materialize changes even when the handler skips
    // (GET uses skip so we don't rewrite the blob on every poll).
    if (!(result && result.skip) || changed) memSet(id, data);
    return result && result.skip ? result.value : result;
  }
  for (let i = 0; i < 9; i++) {
    const { data, etag } = await load(id);
    const changed = !!normalize(data, today);
    const result = await fn(data);
    if (result && result.skip && !changed) return result.value;
    // prune old tombstones
    const cutoff = new Date(Date.now() - 90 * 86400000).toISOString();
    for (const k of Object.keys(data.deleted)) if (data.deleted[k] < cutoff) delete data.deleted[k];
    try {
      await putBlob(tasksPath(id), data, etag);
      return result && result.skip ? result.value : result;
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError || /precondition|etag/i.test(String(e && e.message))) { await new Promise((r) => setTimeout(r, 120 * (i + 1) + Math.random() * 150)); continue; }
      throw e;
    }
  }
  const err = new Error('write conflict, please retry'); err.status = 409; throw err;
}

async function loadAccounts() {
  if (process.env.DONE_DEV) return { data: JSON.parse(JSON.stringify(memAccounts)), etag: null };
  const { data, etag } = await loadBlob(ACCOUNTS_PATH);
  return { data: { users: (data && data.users) || {} }, etag };
}

async function mutateAccounts(fn) {
  if (process.env.DONE_DEV) {
    const data = JSON.parse(JSON.stringify(memAccounts));
    const result = await fn(data);
    if (!(result && result.skip)) memAccounts = data;
    return result && result.skip ? result.value : result;
  }
  return mutateBlob(ACCOUNTS_PATH, () => ({ users: {} }), async (data) => {
    data.users = data.users || {};
    return fn(data);
  });
}

async function createAccount(username, password) {
  const u = validateUsername(username);
  const p = validatePassword(password);
  const { salt, hash } = hashPassword(p);
  const now = new Date().toISOString();
  await mutateAccounts((data) => {
    if (data.users[u]) throw Object.assign(new Error('username already taken'), { status: 409 });
    data.users[u] = { salt, hash, created_at: now };
    return { username: u };
  });
  // Seed an isolated empty store (never touches done/tasks.json).
  if (process.env.DONE_DEV) memSet(u, emptyDoc(STARTER_LISTS));
  else await putBlob(tasksPath(u), emptyDoc(STARTER_LISTS), null);
  return { username: u };
}

async function authenticateUser(username, password) {
  const u = normalizeUsername(username);
  if (!USER_RE.test(u) || RESERVED.has(u)) return null;
  const { data } = await loadAccounts();
  const rec = data.users[u];
  if (!rec || !rec.salt || !rec.hash) return null;
  if (!verifyPassword(password, rec.salt, rec.hash)) return null;
  return { userId: u };
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-passcode, authorization, x-done-today, x-done-session');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
}

function json(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  return b && typeof b === 'object' ? b : {};
}

module.exports = {
  parsePriority, DEFAULT_LISTS, STARTER_LISTS, MAX_LISTS, HEX, SLUG, cleanName, slugify, uniqueSlug,
  listSettings, publicLists, parseList, passwordOk, setAuthCookie, clearAuthCookie, signSession, parseSessionCookie,
  nyDate, dayDiff, dateOrNull,
  normalize, authed, session, LEGACY_USER, COOKIE, configured, load, mutate, cors, json, readBody, parseDate, dayKey, calendarToday, UUID,
  createAccount, authenticateUser, validateUsername, validatePassword, normalizeUsername,
};
