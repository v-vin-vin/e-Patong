-- ============================================================
-- Migration 008: MULTI-ANGLE SCANS (Quick = 1 photo, Accurate = 3 angles)
-- Run this ONCE on your existing database (epatong_db),
-- AFTER migrations 006 and 007.
-- New installs using the updated epatong.sql do not need it.
--
-- It only ADDS things. No old row changes (old scans count as 1 photo).
--
--   scans.views_count : how many photos were combined for this scan
--                       (1 = Quick scan, 3 = Accurate scan)
--   scans.views_agree : how many of those photos agreed with the final guess
--                       (NULL for a Quick scan). For statistics only.
--   scan_photos       : the EXTRA photos of an Accurate scan.
--                       slot 2 = back, slot 3 = side.
--                       (slot 1 = front is still scans.photo_path, so old
--                        scans and the admin gallery keep working as before.)
--
-- Same photo rules as before (routes/scanPhoto.js): registered users only,
-- only after the scan earned points, only for an Accurate scan's own slots.
-- ============================================================
USE epatong_db;

ALTER TABLE scans
  ADD COLUMN views_count TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER photo_at,
  ADD COLUMN views_agree TINYINT UNSIGNED NULL AFTER views_count;

CREATE TABLE IF NOT EXISTS scan_photos (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  scan_id    INT NOT NULL,
  slot       TINYINT UNSIGNED NOT NULL,          -- 2 = back, 3 = side
  photo_path VARCHAR(120) NOT NULL,              -- file NAME only (file lives in backend/uploads/scan-photos/)
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scan_slot (scan_id, slot),
  FOREIGN KEY (scan_id) REFERENCES scans(id) ON DELETE CASCADE
);
