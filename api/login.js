// POST /api/login — set a 1-year httpOnly cookie and return a session token.
//   Legacy: { password } matching APP_PASSCODE  → Rohan's existing store (done/tasks.json)
//   Sign in: { username, password }             → that user's store
//   Create:  { username, password, create: true }
// Response always includes { token } (same value as the cookie) so a device can keep
// several signed-in accounts and send x-done-session per request. Tokens are not stored
// server-side: signing out on one device never signs out other devices.
// DELETE /api/login — clear the cookie on this browser only (other devices stay signed in).
// GET  /api/login — { user } for the current session (header token or cookie).
const {
  passwordOk, setAuthCookie, clearAuthCookie, signSession, cors, json, readBody, LEGACY_USER, session,
  createAccount, authenticateUser, normalizeUsername,
} = require('./_lib');
const fails = new Map();   // best-effort per-instance throttle

function throttle(ip) {
  const f = fails.get(ip) || { n: 0, t: 0 };
  if (f.n >= 10 && Date.now() - f.t < 60000) return true;
  return false;
}
function fail(ip) {
  const f = fails.get(ip) || { n: 0, t: 0 };
  fails.set(ip, { n: (Date.now() - f.t < 60000 ? f.n : 0) + 1, t: Date.now() });
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return json(res, 204, {});
  if (req.method === 'GET') {
    const s = session(req);
    if (!s) return json(res, 401, { error: 'invalid or missing passcode' });
    // Re-issue a token so devices upgrading to multi-account can persist it locally
    // without asking the user to sign in again. Does not revoke other devices.
    const token = signSession(s.userId);
    setAuthCookie(res, s.userId, req);
    return json(res, 200, { ok: true, user: s.userId, token });
  }
  if (req.method === 'DELETE') {
    // Device-local cookie clear only — does not revoke other devices' tokens.
    clearAuthCookie(res, req);
    return json(res, 200, { ok: true });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  if (throttle(ip)) return json(res, 429, { error: 'too many attempts, try again in a minute' });

  const body = readBody(req);
  const username = normalizeUsername(body.username);
  const password = body.password;
  const create = !!(body.create || body.mode === 'create' || body.action === 'create');

  try {
    // Create account
    if (create) {
      if (!username) return json(res, 400, { error: 'username is required' });
      const { username: u } = await createAccount(username, password);
      fails.delete(ip);
      const token = setAuthCookie(res, u, req);
      return json(res, 201, { ok: true, user: u, created: true, token });
    }

    // Sign in with username + password
    if (username) {
      const auth = await authenticateUser(username, password);
      if (!auth) { fail(ip); return json(res, 401, { error: 'wrong username or password' }); }
      fails.delete(ip);
      const token = setAuthCookie(res, auth.userId, req);
      return json(res, 200, { ok: true, user: auth.userId, token });
    }

    // Legacy single-passcode login (no username) — opens Rohan's existing data
    if (!passwordOk(password)) { fail(ip); return json(res, 401, { error: 'wrong password' }); }
    fails.delete(ip);
    const token = setAuthCookie(res, LEGACY_USER, req);
    return json(res, 200, { ok: true, user: LEGACY_USER, token });
  } catch (e) {
    const status = e.status || 400;
    if (status === 401 || status === 409) fail(ip);
    return json(res, status, { error: e.message || 'login failed' });
  }
};
