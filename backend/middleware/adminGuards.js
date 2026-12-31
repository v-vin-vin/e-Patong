// ============================================================
// The same 3 locks that routes/admin.js uses, as a list you can
// put at the top of any other admin-only router:
//
//     router.use(...adminGuards);
//
//   1. requireAdmin  : not signed in -> 401, signed in but not admin -> 403
//   2. no-store      : the browser never keeps old admin answers
//   3. JSON only     : changes (POST/PUT/PATCH/DELETE) must be JSON, so a fake
//                      form on another website cannot trigger them
// ============================================================
const { requireAdmin } = require('./authMiddleware');

const noStore = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

const jsonOnlyForChanges = (req, res, next) => {
  const isChange = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  if (isChange && !req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must be sent as JSON.' });
  }
  next();
};

module.exports = [requireAdmin, noStore, jsonOnlyForChanges];
