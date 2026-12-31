// POST /api/feedback : guests and registered users (not admins) rate the system
const express = require('express');
const db      = require('../config/db');
const { createLimiter } = require('../middleware/rateLimit');
const router  = express.Router();

const CATEGORIES = ['General', 'Scanning', 'Rewards', 'Problem or bug', 'Suggestion'];
const limiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 5 });

router.post('/', async (req, res) => {
  const user = req.isAuthenticated && req.isAuthenticated() ? req.user : null;
  if (user && user.role === 'admin') return res.status(403).json({ error: 'Admins cannot send feedback.' });
  if (!req.is('application/json')) return res.status(415).json({ error: 'Requests must be sent as JSON.' });

  const rating   = Number(req.body.rating);
  const category = String(req.body.category || '');
  const message  = String(req.body.message || '').trim();
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Choose a rating from 1 to 5 stars.' });
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Choose a topic.' });
  if (!message || message.length > 1000) return res.status(400).json({ error: 'Write a message of up to 1000 characters.' });

  const gate = limiter.hit(user ? `user:${user.id}` : `ip:${req.ip}`);
  if (!gate.ok) return res.status(429).json({ error: `Too many messages. Try again in ${Math.ceil(gate.retryAfterSec / 60)} minute(s).` });

  try {
    await db.query('INSERT INTO system_feedback (user_id, rating, category, message) VALUES (?, ?, ?, ?)',
      [user ? user.id : null, rating, category, message]);
    res.status(201).json({ success: true });
  } catch (err) {
    console.error('Feedback save failed:', err.message);
    res.status(500).json({ error: 'Could not save your feedback.' });
  }
});

module.exports = router;
