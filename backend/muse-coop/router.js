// Member points lookup API (fake-data stage, board #937). Not mounted yet:
// mounting + auth wait for Hank item G (login method) and Dot review.
// A member can only read their own view; the handler never trusts a
// memberId from the query string for another member.
'use strict';
const { createCoop } = require('./points');
function createRouter(express, coop = createCoop()) {
  const r = express.Router();
  r.get('/me/points', (req, res) => {
    const memberId = req.session && req.session.memberId;
    if (!memberId) return res.status(401).json({ error: 'login required' });
    res.json(coop.memberView(memberId));
  });
  return r;
}
module.exports = { createRouter };
