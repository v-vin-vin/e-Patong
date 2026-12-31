// GET /api/admin/feedback?page=1 : admin reads the system feedback
const express = require('express');
const db      = require('../config/db');
const router  = express.Router();

router.use(...require('../middleware/adminGuards'));

router.get('/', async (req, res) => {
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 100000);
  try {
    const [[sum]] = await db.query('SELECT COUNT(*) AS total, ROUND(AVG(rating), 1) AS average FROM system_feedback');
    const [rows] = await db.query(
      `SELECT f.id, f.rating, f.category, f.message, f.created_at, u.name, u.email
         FROM system_feedback f LEFT JOIN users u ON u.id = f.user_id
        ORDER BY f.id DESC LIMIT 20 OFFSET ?`, [(page - 1) * 20]);
    res.json({ rows, total: sum.total, average: sum.average, page, pages: Math.max(1, Math.ceil(sum.total / 20)) });
  } catch (err) {
    console.error('Feedback list failed:', err.message);
    res.status(500).json({ error: 'Could not load feedback.' });
  }
});

module.exports = router;
