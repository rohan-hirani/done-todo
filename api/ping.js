const { session, configured, cors, json } = require('./_lib');

// Health check: reports whether server storage is configured.
module.exports = (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return json(res, 204, {});
  const auth = session(req);
  json(res, 200, { ok: true, configured: configured(), authed: !!auth, user: auth ? auth.userId : null });
};
