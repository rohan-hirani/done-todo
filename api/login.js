// POST /api/login — set a 1-year httpOnly cookie.
//   Legacy: { password } matching APP_PASSCODE  → Rohan's existing store (done/tasks.json)
//   Sign in: { username, password }             → that user's store
//   Create:  { username, password, create: true }
// DELETE /api/login — clear the cookie.
const {
  passwordOk, setAuthCookie, clearAuthCookie, cors, json, readBody, LEGACY_USER,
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
  if (req.method === 'DELETE') {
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
      setAuthCookie(res, u, req);
      return json(res, 201, { ok: true, user: u, created: true });
    }

    // Sign in with username + password
    if (username) {
      const auth = await authenticateUser(username, password);
      if (!auth) { fail(ip); return json(res, 401, { error: 'wrong username or password' }); }
      fails.delete(ip);
      setAuthCookie(res, auth.userId, req);
      return json(res, 200, { ok: true, user: auth.userId });
    }

    // Legacy single-passcode login (no username) — opens Rohan's existing data
    if (!passwordOk(password)) { fail(ip); return json(res, 401, { error: 'wrong password' }); }
    fails.delete(ip);
    setAuthCookie(res, LEGACY_USER, req);
    return json(res, 200, { ok: true, user: LEGACY_USER });
  } catch (e) {
    const status = e.status || 400;
    if (status === 401 || status === 409) fail(ip);
    return json(res, status, { error: e.message || 'login failed' });
  }
};
