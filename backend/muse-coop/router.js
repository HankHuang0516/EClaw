// Member points lookup API (fake-data stage, board #937). Not mounted yet:
// mounting + auth wait for Hank item G (login method) and Dot review.
// Policy: no session 401; unknown member 404; left member 403.
// A member can only read their own view (query memberId is ignored).
'use strict';
const { createCoop } = require('./points');
function createRouter(express, coop = createCoop()) {
  const r = express.Router();
  r.get('/me/points', (req, res) => {
    const memberId = req.session && req.session.memberId;
    if (!memberId) return res.status(401).json({ error: 'login required' });
    const view = coop.memberView(memberId);
    if (!view) return res.status(404).json({ error: 'member not found' });
    if (view.left) return res.status(403).json({ error: 'member left' });
    res.json(view);
  });
  return r;
}
module.exports = { createRouter };
