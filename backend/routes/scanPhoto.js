// ============================================================
// e-Patong — Save the photo of a scan  (POST /api/scan/photo)
//
// WHO / WHEN  (all checked HERE, on the server — never trusted from the browser)
//   1) the user must be SIGNED IN          -> guests never get a photo saved
//   2) the scan must be THEIRS             -> proven by the claim ticket (X-Scan-Ref)
//   3) the scan must have EARNED POINTS    -> points_earned > 0
//   4) that photo slot is still empty      -> never replaced
//   5) the scan is recent (30 minutes)     -> a photo can't be attached to an old scan later
//   6) the slot is allowed for this scan   -> a Quick scan (1 photo) only has slot 1;
//                                             an Accurate scan (3 angles) has slots 1, 2, 3.
//                                             Slot 1 (front) must come first.

//  SLOTS:  1 = front (scans.photo_path, as before)   2 = back, 3 = side (table scan_photos)
//  The browser says which one in the header  X-Photo-Slot: 1 | 2 | 3   (missing = 1)
//
// HOW THE PHOTO TRAVELS
//   The scan page shrinks the photo (max 1024 px, JPEG) in the browser, which
//   also strips hidden data like GPS location. It is sent as the raw request
//   body:  Content-Type: image/jpeg  +  header  X-Scan-Ref: <ticket>.
//   Here we check size and that it REALLY is a JPEG (first bytes), save it
//   under a random file name in backend/uploads/scan-photos/ and store only
//   the file name in scans.photo_path.
//
// Only an admin can look at the photo (routes/adminPhotos.js).
// ============================================================
const crypto  = require('crypto');
const fs      = require('fs');
const path    = require('path');
const express = require('express');
const db      = require('../config/db');
const { requireAuth } = require('../middleware/authMiddleware');
const { readScanRef } = require('../config/scanTicket');
const { PHOTO_DIR }   = require('../config/photoStorage');
const router  = express.Router();

const MAX_BYTES      = 2 * 1024 * 1024;     // 2 MB (a 1024 px JPEG is usually 100–300 KB)
const MIN_BYTES      = 500;                 // smaller than this can't be a real photo
const MAX_AGE_MINUTES = 30;

// The body is read as raw bytes, and only when the browser says it is a JPEG.
const readJpegBody = express.raw({ type: 'image/jpeg', limit: MAX_BYTES });

router.post('/', requireAuth, readJpegBody, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let savedFile = null;
  try {
    const userId = req.user.id;

    // 1) The ticket must be genuine and belong to THIS person.
    const scanId = readScanRef(req.get('X-Scan-Ref'), userId);
    if (!scanId) return res.status(403).json({ error: 'This scan could not be verified.' });

    // 1b) Which photo of the scan is this? (1 = front, 2 = back, 3 = side)
    const slotHeader = req.get('X-Photo-Slot');
    const slot = slotHeader === undefined ? 1 : (/^[1-3]$/.test(slotHeader) ? Number(slotHeader) : null);
    if (slot === null) return res.status(400).json({ error: 'The photo slot must be 1, 2 or 3.' });

    // 2) The body must be a real JPEG of a sensible size.
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < MIN_BYTES) {
      return res.status(400).json({ error: 'Please send the photo as a JPEG image.' });
    }
    const looksLikeJpeg = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
    if (!looksLikeJpeg) return res.status(400).json({ error: 'The photo is not a valid JPEG.' });

    // 3) The scan must be theirs, have earned points, have no photo yet, and be recent.
    const [found] = await db.query(
      `SELECT id, user_id, points_earned, photo_path, views_count,
              TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS age_minutes
         FROM scans WHERE id = ?`,
      [scanId]
    );
    const scan = found[0];
    if (!scan || scan.user_id !== userId) return res.status(404).json({ error: 'Scan not found.' });
    if (!(scan.points_earned > 0)) {
      return res.status(409).json({ error: 'Photos are only saved for scans that earned points.' });
    }
    if (scan.age_minutes > MAX_AGE_MINUTES)  return res.status(409).json({ error: 'This scan is too old to add a photo.' });
    if (slot > scan.views_count) {
      return res.status(409).json({ error: `This scan used ${scan.views_count} photo(s), so slot ${slot} is not allowed.` });
    }
    if (slot === 1 && scan.photo_path) return res.status(409).json({ error: 'This scan already has that photo.' });
    if (slot > 1 && !scan.photo_path)  return res.status(409).json({ error: 'The front photo must be saved first.' });

    // 4) Save the file under a random name, then record the name.
    const fileName = `${scanId}-${crypto.randomBytes(8).toString('hex')}.jpg`;
    await fs.promises.writeFile(path.join(PHOTO_DIR, fileName), buf, { flag: 'wx' });
    savedFile = fileName;

    // Record it. Both ways are atomic: only a slot that is still EMPTY (on a scan that earned points) can change.
    let recorded = false;
    if (slot === 1) {
      const [upd] = await db.query(
        `UPDATE scans SET photo_path = ?, photo_at = NOW()
          WHERE id = ? AND user_id = ? AND photo_path IS NULL AND points_earned > 0`,
        [fileName, scanId, userId]
      );
      recorded = upd.affectedRows === 1;
    } else {
      try {
        // INSERT ... SELECT: the row is only created if the scan is still the user's, earned points and has its front photo.
        const [ins] = await db.query(
          `INSERT INTO scan_photos (scan_id, slot, photo_path)
           SELECT id, ?, ? FROM scans
            WHERE id = ? AND user_id = ? AND points_earned > 0 AND photo_path IS NOT NULL AND views_count >= ?`,
          [slot, fileName, scanId, userId, slot]
        );
        recorded = ins.affectedRows === 1;
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;      // UNIQUE (scan_id, slot): that slot is already taken
      }
    }
    if (!recorded) {
      await fs.promises.unlink(path.join(PHOTO_DIR, fileName)).catch(() => {});
      savedFile = null;
      return res.status(409).json({ error: 'This scan already has that photo.' });
    }
    savedFile = null;          // saved and recorded: nothing to clean up
    res.json({ success: true, slot });

  } catch (err) {
    if (savedFile) await fs.promises.unlink(path.join(PHOTO_DIR, savedFile)).catch(() => {});
    console.error('Scan photo error:', err);
    res.status(500).json({ error: 'Could not save the photo.' });
  }
});

// Too-big bodies are stopped by express.raw before our code runs: answer in JSON, like the rest of the API.
router.use((err, req, res, next) => {          // eslint-disable-line no-unused-vars
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'The photo is too large.' });
  }
  console.error('Scan photo upload error:', err);
  res.status(400).json({ error: 'The photo could not be read.' });
});

module.exports = router;
