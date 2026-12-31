// ============================================================
// e-Patong — Admin: photos of scans that earned points
// Every URL here starts with /api/admin/photos (see server.js).
//
// WHAT THE ADMIN MAY SEE (the SQL below enforces all three at once):
//   - registered users only      (s.user_id IS NOT NULL)
//   - scans that earned points   (s.points_earned > 0)
//   - scans that have a photo    (s.photo_path IS NOT NULL)
// Guest scans, 0-point scans (LOW, "Other", unconfirmed MEDIUM) and scans
// whose photo was never uploaded are never listed and the image is refused.
//
// An Accurate (3-angle) scan has up to 3 photos: slot 1 = front, 2 = back, 3 = side.
// Slot 1 lives in scans.photo_path, slots 2 and 3 in the table scan_photos.
// The same three rules apply to every slot.
//
// The image files are NOT in a public folder. This route is the only way
// to open one, and it is admin-only (middleware/adminGuards.js).
// ============================================================
const express = require('express');
const db      = require('../config/db');
const adminGuards = require('../middleware/adminGuards');
const { PHOTO_DIR, PHOTO_NAME_RE } = require('../config/photoStorage');
const router  = express.Router();

router.use(...adminGuards);

const PAGE_SIZE = 12;

// The three rules above, as ONE fixed piece of SQL (no user text inside).
const ALLOWED = `s.user_id IS NOT NULL AND s.points_earned > 0 AND s.photo_path IS NOT NULL`;

function readInt(raw) {
  return /^\d{1,10}$/.test(String(raw)) ? Number(raw) : null;
}

// ── GET /api/admin/photos?q=...&user_id=...&page=1 ─────────────
router.get('/', async (req, res) => {
  try {
    const page   = Math.min(Math.max(readInt(req.query.page) || 1, 1), 100000);
    const q      = String(req.query.q || '').trim().slice(0, 100);
    const userId = readInt(req.query.user_id);

    const where = [ALLOWED];
    const args  = [];
    if (userId) { where.push('s.user_id = ?'); args.push(userId); }
    if (q) {
      const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
      where.push('(u.name LIKE ? OR u.email LIKE ? OR s.item_name LIKE ?)');
      args.push(like, like, like);
    }
    const whereSql = 'WHERE ' + where.join(' AND ');        // pieces above are fixed text

    const [[count]] = await db.query(
      `SELECT COUNT(*) AS total FROM scans s JOIN users u ON u.id = s.user_id ${whereSql}`, args
    );
    const [rows] = await db.query(
      `SELECT s.id, s.item_name, s.condition_status, s.condition_label,
              s.scrap_value_min, s.scrap_value_max, s.points_earned,
              s.confidence, s.confidence_level, s.user_confirmed,
              s.top1_category, s.top1_confidence, s.top2_category, s.top2_confidence,
              s.created_at, s.photo_at, s.views_count, s.views_agree,
              (SELECT GROUP_CONCAT(sp.slot ORDER BY sp.slot) FROM scan_photos sp WHERE sp.scan_id = s.id) AS extra_slots,
              u.id AS user_id, u.name AS user_name, u.email AS user_email
         FROM scans s JOIN users u ON u.id = s.user_id
         ${whereSql}
        ORDER BY s.created_at DESC, s.id DESC
        LIMIT ? OFFSET ?`,
      [...args, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    );
    // slots = which photos exist for the admin to open: always 1, plus 2 and/or 3 for an Accurate scan
    const shaped = rows.map(({ extra_slots, ...r }) => ({
      ...r,
      slots: [1, ...(extra_slots ? String(extra_slots).split(',').map(Number) : [])],
    }));
    res.json({ rows: shaped, page, pageSize: PAGE_SIZE, total: Number(count.total) });
  } catch (err) {
    console.error('Admin photos list error:', err);
    res.status(500).json({ error: 'Could not load the photos.' });
  }
});

// ── GET /api/admin/photos/accuracy — does multi-angle help? ────
// Uses the "Was this right?" answers users already give. Groups ALL rated scans
// (guests too) by how many photos were combined, so the admin (and your paper)
// can compare Quick scans (1 photo) with Accurate scans (3 angles).
router.get('/accuracy', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT views_count,
              SUM(user_feedback = 'right') AS right_count,
              SUM(user_feedback = 'wrong') AS wrong_count
         FROM scans
        WHERE user_feedback IN ('right', 'wrong')
        GROUP BY views_count
        ORDER BY views_count`
    );
    res.json({
      groups: rows.map((r) => {
        const right = Number(r.right_count), wrong = Number(r.wrong_count), total = right + wrong;
        return {
          views: Number(r.views_count), right, wrong, total,
          percent_right: total ? Math.round((right / total) * 1000) / 10 : null,
        };
      }),
    });
  } catch (err) {
    console.error('Admin photo accuracy error:', err);
    res.status(500).json({ error: 'Could not load the accuracy numbers.' });
  }
});

// ── GET /api/admin/photos/:scanId/image?slot=1|2|3 — the picture itself ──
router.get('/:scanId/image', async (req, res) => {
  try {
    const scanId = readInt(req.params.scanId);
    if (!scanId) return res.status(400).json({ error: 'Invalid id.' });
    const slot = req.query.slot === undefined ? 1 : (/^[1-3]$/.test(String(req.query.slot)) ? Number(req.query.slot) : null);
    if (slot === null) return res.status(400).json({ error: 'The photo slot must be 1, 2 or 3.' });

    // Slot 1 is on the scan itself; slots 2 and 3 are in scan_photos. The same 3 rules apply to all.
    const [rows] = slot === 1
      ? await db.query(`SELECT s.photo_path FROM scans s WHERE s.id = ? AND ${ALLOWED}`, [scanId])
      : await db.query(
          `SELECT sp.photo_path FROM scans s JOIN scan_photos sp ON sp.scan_id = s.id AND sp.slot = ?
            WHERE s.id = ? AND ${ALLOWED}`, [slot, scanId]);
    const file = rows[0] && rows[0].photo_path;
    if (!file || !PHOTO_NAME_RE.test(file)) return res.status(404).json({ error: 'Photo not found.' });

    res.sendFile(file, {
      root: PHOTO_DIR,                       // can only ever open a file INSIDE the photo folder
      dotfiles: 'deny',
      headers: {
        'Content-Type':           'image/jpeg',
        'Cache-Control':          'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Photo not found.' });
    });
  } catch (err) {
    console.error('Admin photo image error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not load the photo.' });
  }
});

module.exports = router;
