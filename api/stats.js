// GET /api/stats -> productivity numbers (see _stats.js for definitions). Requires the login cookie or x-passcode header.
const { session, configured, load, normalize, cors, json } = require('./_lib');
const { computeStats } = require('./_stats');

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return json(res, 204, {});
  if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
  const auth = session(req);
  if (!auth) return json(res, 401, { error: 'unauthorized' });
  if (!configured()) return json(res, 503, { error: 'storage_not_configured' });
  try {
    const { data } = await load(auth.userId);
    normalize(data);
    return json(res, 200, computeStats(data));
  } catch (e) { return json(res, 500, { error: String(e && e.message || e) }); }
};
