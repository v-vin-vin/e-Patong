// ============================================================
// Where scan photos are kept.
// The folder is INSIDE backend/ and is NOT served by express.static,
// so a photo can only be opened through the admin-only route
// (routes/adminPhotos.js). The database stores only the file NAME.
// ============================================================
const fs   = require('fs');
const path = require('path');

const PHOTO_DIR = process.env.PHOTO_DIR
  ? path.resolve(process.env.PHOTO_DIR)
  : path.join(__dirname, '..', 'uploads', 'scan-photos');

fs.mkdirSync(PHOTO_DIR, { recursive: true });

// File names we create look exactly like:  123-9f2c4a1b7d3e5f60.jpg
// Anything else is refused (this also blocks "../" tricks).
const PHOTO_NAME_RE = /^\d{1,10}-[0-9a-f]{16}\.jpg$/;

module.exports = { PHOTO_DIR, PHOTO_NAME_RE };
