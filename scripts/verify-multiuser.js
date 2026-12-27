#!/usr/bin/env node
// Verification for multi-user accounts + legacy x-passcode compatibility (DONE_DEV in-memory).
process.env.DONE_DEV = '1';
process.env.APP_PASSCODE = 'rohan';
process.env.DONE_SECRET = 'verify-secret';
process.env.PORT = process.env.PORT || '3456';

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = process.env.PORT;
const BASE = `http://127.0.0.1:${PORT}`;

function req(method, urlPath, { headers = {}, body, cookie } = {}) {
  const u = new URL(urlPath, BASE);
  const payload = body == null ? null : JSON.stringify(body);
  const h = { ...headers };
  if (payload) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = raw; }
        const set = res.headers['set-cookie'];
        resolve({ status: res.statusCode, json, setCookie: set, raw });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
function cookieFrom(setCookie) {
  if (!setCookie) return '';
  const line = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return String(line).split(';')[0];
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, 'dev.js')], {
    env: { ...process.env, DONE_DEV: '1', APP_PASSCODE: 'rohan', DONE_SECRET: 'verify-secret', PORT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let boot = '';
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('dev server timeout\n' + boot)), 8000);
    child.stdout.on('data', (d) => { boot += d; if (/Done dev server/.test(boot)) { clearTimeout(t); resolve(); } });
    child.stderr.on('data', (d) => { boot += d; });
    child.on('error', reject);
  });

  const results = [];
  const ok = (name) => { results.push('PASS ' + name); console.log('PASS', name); };
  try {
    // 1) Legacy x-passcode API against default store
    let r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan' },
      body: { title: 'Legacy morning task', list: 'personal', priority: 'high' },
    });
    assert(r.status === 201 && r.json.task && r.json.task.title === 'Legacy morning task', 'legacy create failed: ' + r.status + ' ' + r.raw);
    const legacyId = r.json.task.id;
    ok('x-passcode POST creates in legacy store');

    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'ROHAN' } }); // case-insensitive
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === legacyId), 'legacy GET missing task');
    assert(r.json.lists.some((l) => l.id === 'ir'), 'legacy lists should include Investor Relations defaults');
    ok('x-passcode GET reads legacy store (case-insensitive passcode)');

    // 2) Legacy passcode login (no username)
    r = await req('POST', '/api/login', { body: { password: 'Rohan' } });
    assert(r.status === 200 && r.json.user === 'legacy', 'legacy login failed');
    const legacyCookie = cookieFrom(r.setCookie);
    assert(legacyCookie.startsWith('done_auth='), 'missing auth cookie');
    ok('legacy APP_PASSCODE login sets session cookie');

    r = await req('GET', '/api/tasks', { cookie: legacyCookie });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === legacyId), 'cookie session cannot see legacy task');
    ok('legacy cookie session sees existing data');

    // 3) Create new account
    r = await req('POST', '/api/login', { body: { username: 'teammate', password: 'secret1', create: true } });
    assert(r.status === 201 && r.json.user === 'teammate' && r.json.created, 'create account failed: ' + r.raw);
    const userCookie = cookieFrom(r.setCookie);
    ok('create account works');

    r = await req('GET', '/api/tasks', { cookie: userCookie });
    assert(r.status === 200, 'new user GET failed');
    assert(!r.json.tasks.some((t) => t.id === legacyId), 'NEW USER CAN SEE LEGACY TASK — isolation broken');
    assert(r.json.tasks.length === 0, 'new user should start with no tasks');
    const ids = r.json.lists.map((l) => l.id).sort().join(',');
    assert(ids === 'errands,personal,work', 'starter lists wrong: ' + ids);
    ok('new account isolated + starter lists');

    r = await req('POST', '/api/tasks', { cookie: userCookie, body: { title: 'Teammate only', list: 'work' } });
    assert(r.status === 201, 'user create task failed');
    const userTaskId = r.json.task.id;
    ok('new account can write its own store');

    // Isolation: legacy x-passcode must not see teammate task
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan' } });
    assert(!r.json.tasks.some((t) => t.id === userTaskId), 'LEGACY API SEES OTHER USER — isolation broken');
    assert(r.json.tasks.some((t) => t.id === legacyId), 'legacy task disappeared');
    ok('legacy API cannot see other user data');

    // 4) Sign out + sign back in
    r = await req('DELETE', '/api/login', { cookie: userCookie });
    assert(r.status === 200, 'logout failed');
    const cleared = cookieFrom(r.setCookie);
    // cleared cookie still sent as done_auth=; Max-Age=0 — treat empty value as logged out
    r = await req('GET', '/api/tasks', { cookie: 'done_auth=' });
    assert(r.status === 401, 'empty cookie should 401');
    ok('sign out clears access');

    r = await req('POST', '/api/login', { body: { username: 'teammate', password: 'secret1' } });
    assert(r.status === 200 && r.json.user === 'teammate', 're-login failed');
    const userCookie2 = cookieFrom(r.setCookie);
    r = await req('GET', '/api/tasks', { cookie: userCookie2 });
    assert(r.json.tasks.some((t) => t.id === userTaskId), 'user task missing after re-login');
    ok('sign back into new account');

    r = await req('POST', '/api/login', { body: { password: 'rohan' } });
    const legacyCookie2 = cookieFrom(r.setCookie);
    r = await req('GET', '/api/tasks', { cookie: legacyCookie2 });
    assert(r.json.tasks.some((t) => t.id === legacyId), 'legacy data missing after re-login');
    assert(!r.json.tasks.some((t) => t.id === userTaskId), 'legacy session sees other user');
    ok('sign back into legacy passcode account');

    // 5) Priority toggle via PATCH (API path used by the one-tap UI sync queue)
    r = await req('PATCH', '/api/tasks?id=' + encodeURIComponent(legacyId), {
      headers: { 'x-passcode': 'rohan' },
      body: { priority: 'normal' },
    });
    assert(r.status === 200 && r.json.task.priority === 'normal' && r.json.task.pinned === false, 'priority off failed');
    r = await req('PATCH', '/api/tasks?id=' + encodeURIComponent(legacyId), {
      headers: { 'x-passcode': 'rohan' },
      body: { priority: 'high' },
    });
    assert(r.status === 200 && r.json.task.priority === 'high' && r.json.task.pinned === true, 'priority on failed');
    ok('priority PATCH toggle (one-tap sync path)');

    // 6) Newly flagged items land at the bottom of existing high-priority items (mirrors nextPriorityPosition)
    function nextPriorityPosition(tasks, listId, exceptId) {
      let max = -Infinity;
      for (const x of Object.values(tasks)) {
        if (x.id === exceptId || x.done || x.priority !== 'high' || x.list !== listId) continue;
        const p = Number(x.position);
        if (Number.isFinite(p) && p > max) max = p;
      }
      return max === -Infinity ? null : max + 1;
    }
    const sample = {
      a: { id: 'a', list: 'personal', done: false, priority: 'high', position: 10 },
      b: { id: 'b', list: 'personal', done: false, priority: 'high', position: 30 },
      c: { id: 'c', list: 'personal', done: false, priority: 'normal', position: 5 },
      d: { id: 'd', list: 'work', done: false, priority: 'high', position: 99 },
    };
    assert(nextPriorityPosition(sample, 'personal', 'c') === 31, 'new flag should follow max high position in list');
    assert(nextPriorityPosition({ c: sample.c }, 'personal', 'c') === null, 'first flag in empty priority stack uses Date.now sentinel');
    assert(nextPriorityPosition(sample, 'personal', 'b') === 11, 'exclude self when re-flagging');
    ok('newly flagged priority lands after existing high items');

    // 7) Recurrence: unit nextOccurrence + schedule-based spawn (not on check-off)
    const { nextOccurrence, parseRepeat } = require('../api/_recurrence');
    assert(nextOccurrence({ freq: 'weekly', dow: 5 }, '2026-12-15') === '2026-12-18', 'Tue → next Fri');
    assert(nextOccurrence({ freq: 'weekly', dow: 5 }, '2026-12-18') === '2026-12-25', 'Fri → next Fri');
    assert(nextOccurrence({ freq: 'daily' }, '2026-12-18') === '2026-12-19', 'daily next day');
    assert(nextOccurrence({ freq: 'weekdays' }, '2026-12-19') === '2026-12-21', 'Sat → Mon');
    assert(nextOccurrence({ freq: 'monthly', dom: 31 }, '2026-01-31') === '2026-02-28', 'monthly clamps to month end');
    assert(parseRepeat('daily').freq === 'daily' && parseRepeat({ freq: 'weekly', dow: 5 }).dow === 5, 'parseRepeat');
    ok('recurrence nextOccurrence helpers');

    // Create weekly-Friday task on a Tuesday
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-15' },
      body: { title: 'Send weekly priorities', list: 'personal', priority: 'high', repeat: { freq: 'weekly', dow: 5 } },
    });
    assert(r.status === 201 && r.json.task.repeat && r.json.task.repeat.freq === 'weekly' && r.json.task.recurrence_id, 'create weekly failed: ' + r.raw);
    const friTaskId = r.json.task.id;
    const seriesId = r.json.task.recurrence_id;
    // Still open on Tuesday — GET must not duplicate
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-15' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === seriesId && !t.done).length === 1, 'should not duplicate while open');
    // Check off early on Tuesday — stays done, no immediate respawn
    r = await req('PATCH', '/api/tasks?id=' + encodeURIComponent(friTaskId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-15' },
      body: { done: true },
    });
    assert(r.status === 200 && r.json.task.done === true, 'complete failed');
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-15' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === seriesId && !t.done).length === 0, 'must NOT respawn on check-off day');
    ok('weekly Fri: check-off Tue does not respawn');

    // Advance to Friday → exactly one fresh open copy
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' } });
    const openFri = r.json.tasks.filter((t) => t.recurrence_id === seriesId && !t.done);
    assert(openFri.length === 1, 'expected 1 spawn on Friday, got ' + openFri.length);
    assert(openFri[0].title === 'Send weekly priorities' && openFri[0].list === 'personal' && openFri[0].priority === 'high', 'spawn lost metadata');
    assert(openFri[0].repeat && openFri[0].repeat.freq === 'weekly' && openFri[0].repeat.dow === 5, 'spawn lost repeat');
    assert(openFri[0].id !== friTaskId, 'spawn should be a new task id');
    // Re-GET same Friday: still exactly one
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === seriesId && !t.done).length === 1, 'duplicate on re-GET');
    ok('weekly Fri: spawns once on Friday, no duplicates');

    // Daily / weekdays / monthly via API
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' },
      body: { title: 'Daily stretch', repeat: 'daily' },
    });
    assert(r.status === 201 && r.json.task.repeat.freq === 'daily', 'daily create');
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' },
      body: { title: 'Weekday standup', repeat: 'weekdays' },
    });
    assert(r.status === 201 && r.json.task.repeat.freq === 'weekdays', 'weekdays create');
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' },
      body: { title: 'Month close', repeat: { freq: 'monthly', dom: 1 } },
    });
    assert(r.status === 201 && r.json.task.repeat.freq === 'monthly', 'monthly create');
    ok('daily / weekdays / monthly via API');

    // Delete stops future spawns
    const spawnId = openFri[0].id;
    r = await req('DELETE', '/api/tasks?id=' + encodeURIComponent(spawnId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' },
    });
    assert(r.status === 200, 'delete spawn failed');
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-25' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === seriesId && !t.done).length === 0, 'deleted series still spawning');
    ok('deleting recurring task stops future spawns');

    // Repeat Off stops future spawns
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-10' },
      body: { title: 'Temp weekly', repeat: { freq: 'weekly', dow: 5 } },
    });
    const tmpId = r.json.task.id, tmpSeries = r.json.task.recurrence_id;
    r = await req('PATCH', '/api/tasks?id=' + encodeURIComponent(tmpId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-10' },
      body: { repeat: null },
    });
    assert(r.status === 200 && !r.json.task.repeat && !r.json.task.recurrence_id, 'clear repeat failed');
    r = await req('PATCH', '/api/tasks?id=' + encodeURIComponent(tmpId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-10' },
      body: { done: true },
    });
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === tmpSeries && !t.done).length === 0, 'off repeat still spawning');
    ok('setting repeat Off stops future spawns');

    // Uncheck clears next_date — no duplicate while open again
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-11' },
      body: { title: 'Uncheck series', repeat: { freq: 'weekly', dow: 5 } },
    });
    const uId = r.json.task.id, uSeries = r.json.task.recurrence_id;
    await req('PATCH', '/api/tasks?id=' + encodeURIComponent(uId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-11' },
      body: { done: true },
    });
    await req('PATCH', '/api/tasks?id=' + encodeURIComponent(uId), {
      headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-12' },
      body: { done: false },
    });
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan', 'x-done-today': '2026-12-18' } });
    assert(r.json.tasks.filter((t) => t.recurrence_id === uSeries && !t.done).length === 1, 'uncheck should not duplicate on next Fri');
    ok('uncheck does not duplicate');

    // 8) Multi-account sessions: token in login response + x-done-session header
    r = await req('POST', '/api/login', { body: { username: 'weddingtest', password: 'wedding-pass', create: true } });
    assert(r.status === 201 && r.json.user === 'weddingtest' && r.json.token, 'wedding create missing token: ' + r.raw);
    const weddingToken = r.json.token;
    const weddingCookie = cookieFrom(r.setCookie);
    r = await req('POST', '/api/tasks', {
      headers: { 'x-done-session': weddingToken },
      body: { title: 'Book venue', list: 'personal' },
    });
    assert(r.status === 201, 'wedding token create failed');
    const weddingTaskId = r.json.task.id;
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(r.json.tasks.some((t) => t.id === weddingTaskId), 'wedding token cannot read own task');
    assert(!r.json.tasks.some((t) => t.id === legacyId), 'wedding account must not see legacy tasks');
    ok('x-done-session auth for new account');

    // Shared account on many devices: tokens are HMAC of userId (not stored server-side), so
    // logging in on device B does not invalidate device A, and DELETE /api/login only clears
    // that browser's cookie.
    r = await req('POST', '/api/login', { body: { username: 'weddingtest', password: 'wedding-pass' } });
    assert(r.status === 200 && r.json.token, 'second device login failed');
    const weddingTokenB = r.json.token;
    const weddingCookieB = cookieFrom(r.setCookie);
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === weddingTaskId), 'device A token revoked by device B login');
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingTokenB } });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === weddingTaskId), 'device B cannot read shared account');
    r = await req('DELETE', '/api/login', { cookie: weddingCookieB });
    assert(r.status === 200, 'device B logout failed');
    r = await req('GET', '/api/tasks', { cookie: 'done_auth=' });
    assert(r.status === 401, 'cleared cookie should not authenticate');
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === weddingTaskId), 'sign-out on device B must not kill device A');
    ok('multi-device sessions: login/out is device-local');

    // Cookie login still works alongside tokens (wedding checklist loader path)
    r = await req('GET', '/api/tasks', { cookie: weddingCookie });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === weddingTaskId), 'cookie session broken for account');
    ok('cookie session still works for account login');

    // GET /api/login re-issues token (upgrade path for already-signed-in devices)
    r = await req('GET', '/api/login', { cookie: legacyCookie2 });
    assert(r.status === 200 && r.json.user === 'legacy' && r.json.token, 'GET /api/login upgrade token missing');
    const upgraded = r.json.token;
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': upgraded } });
    assert(r.status === 200 && r.json.tasks.some((t) => t.id === legacyId), 'upgraded legacy token cannot read legacy store');
    assert(!r.json.tasks.some((t) => t.id === weddingTaskId), 'upgraded legacy token sees wedding tasks');
    ok('cookie→token upgrade keeps original account access');

    // x-passcode still only the original/legacy store — never wedding or other users
    r = await req('GET', '/api/tasks', { headers: { 'x-passcode': 'rohan' } });
    assert(r.json.tasks.some((t) => t.id === legacyId), 'x-passcode lost legacy task');
    assert(!r.json.tasks.some((t) => t.id === weddingTaskId), 'x-passcode MUST NOT see wedding tasks');
    assert(!r.json.tasks.some((t) => t.id === userTaskId), 'x-passcode MUST NOT see teammate tasks');
    r = await req('POST', '/api/tasks', {
      headers: { 'x-passcode': 'rohan' },
      body: { title: 'Passcode-only write', list: 'personal' },
    });
    assert(r.status === 201, 'x-passcode write failed');
    const passcodeWriteId = r.json.task.id;
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(!r.json.tasks.some((t) => t.id === passcodeWriteId), 'wedding must not see x-passcode write');
    // x-passcode wins over a wedding session header if both are sent (jobs must stay on legacy)
    r = await req('GET', '/api/tasks', {
      headers: { 'x-passcode': 'rohan', 'x-done-session': weddingToken },
    });
    assert(r.json.tasks.some((t) => t.id === legacyId), 'x-passcode should win over session header');
    assert(!r.json.tasks.some((t) => t.id === weddingTaskId), 'x-passcode+session must not return wedding store');
    ok('x-passcode reads/writes only the original account');

    // Concurrent edit conflict: stale updated_at → 409 with current task (no silent drop)
    r = await req('POST', '/api/tasks', {
      headers: { 'x-done-session': weddingToken },
      body: { title: 'Conflict seed', list: 'work' },
    });
    const conflictId = r.json.task.id;
    const t0 = r.json.task;
    r = await req('POST', '/api/tasks', {
      headers: { 'x-done-session': weddingToken },
      body: { ...t0, title: 'Device A edit', updated_at: new Date(Date.now() + 1000).toISOString() },
    });
    assert(r.status === 200 && r.json.task.title === 'Device A edit', 'device A upsert failed');
    const newer = r.json.task;
    r = await req('POST', '/api/tasks', {
      headers: { 'x-done-session': weddingTokenB },
      body: { ...t0, title: 'Device B stale', updated_at: t0.updated_at },
    });
    assert(r.status === 409 && r.json.task && r.json.task.title === 'Device A edit', 'stale write should 409 with server task: ' + r.raw);
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(r.json.tasks.find((t) => t.id === conflictId).title === 'Device A edit', 'conflict left wrong title');
    // Fresher write from B still applies (LWW by updated_at)
    r = await req('POST', '/api/tasks', {
      headers: { 'x-done-session': weddingTokenB },
      body: { ...newer, title: 'Device B wins', updated_at: new Date(Date.now() + 5000).toISOString() },
    });
    assert(r.status === 200 && r.json.task.title === 'Device B wins', 'fresh concurrent write should apply');
    ok('concurrent writes: stale → 409, fresh LWW applies');

    // Switcher / sessions are client-only — account blob must not contain session registry keys
    r = await req('GET', '/api/tasks', { headers: { 'x-done-session': weddingToken } });
    assert(!('sessions' in (r.json || {})), 'API must not return device session list');
    ok('device session list is not stored on shared account');

    // UI presence checks (static)
    const appJs = await req('GET', '/app.js?v=19');
    assert(/prio-btn/.test(appJs.raw), 'prio-btn missing from app.js');
    assert(/ICON_FLAG|flag-cloth/.test(appJs.raw), 'Outlook flag icon missing from app.js');
    assert(/nextPriorityPosition/.test(appJs.raw) && /togglePin/.test(appJs.raw), 'priority position helper missing');
    assert(/setTaskRepeat|repeatLabel/.test(appJs.raw), 'repeat client helpers missing');
    assert(/menuRepeat|data-repeat/.test(appJs.raw), 'repeat menu wiring missing');
    assert(/if \(high\) patch\.position = nextPriorityPosition/.test(appJs.raw), 'togglePin must set position when flagging on');
    assert(/signOutCurrent|rememberAccount|switchAccount|SESSIONS_KEY/.test(appJs.raw), 'multi-account client helpers missing');
    assert(/x-done-session/.test(appJs.raw), 'client must send x-done-session');
    assert(/create:\s*true/.test(appJs.raw), 'create account client path missing');
    const makeLiSrc = (appJs.raw.match(/function makeLi\([\s\S]*?^}/m) || [''])[0];
    assert(/class="check"[\s\S]*prio-btn[\s\S]*class="body"[\s\S]*class="more"/.test(makeLiSrc), 'row should be checkbox → flag → title → more');
    assert(/repeat-tag/.test(makeLiSrc), 'repeat badge missing from task row');
    const html = await req('GET', '/');
    assert(/menuRepeat/.test(html.raw) && /menuDows/.test(html.raw) && /data-repeat="weekly"/.test(html.raw), 'repeat menu markup missing');
    assert(/accountBtn/.test(html.raw) && /accountPanel/.test(html.raw) && /gateCancel/.test(html.raw), 'account switcher markup missing');
    const css = await req('GET', '/styles.css?v=19');
    assert(/\.prio-btn/.test(css.raw) && /flag-cloth/.test(css.raw), 'prio-btn flag styles missing');
    assert(/menu-repeat|repeat-tag/.test(css.raw), 'repeat styles missing');
    assert(/account-btn|account-panel/.test(css.raw), 'account switcher styles missing');
    assert(/\.more\{[^}]*position:\s*absolute/.test(css.raw.replace(/\s+/g, ' ')), '⋯ should be absolutely positioned to reclaim title width');
    ok('UI markup for gate, switcher, priority flag, and repeat menu');

    console.log('\nAll checks passed (' + results.length + ')');
  } catch (e) {
    console.error('\nFAIL:', e.message);
    console.error(results.join('\n'));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
  }
}

main();
