-- ============================================================
-- Migration 007: SCAN PHOTOS (admin can see the photo of a scan
--                that earned points, registered users only)
-- Run this ONCE on your existing database (epatong_db),
-- AFTER migration 006 (or any time after 005).
--
-- It only ADDS 2 empty columns to `scans`. No old row changes.
--   photo_path : file NAME of the saved photo (the file itself lives in
--                backend/uploads/scan-photos/, NOT in the database and
--                NOT in the public frontend folder)
--   photo_at   : when the photo was saved
--
-- A photo is saved ONLY when all of these are true:
--   1) the user is registered (guest photos are never sent or saved)
--   2) the scan earned points (points_earned > 0)
-- ============================================================
USE epatong_db;

ALTER TABLE scans
  ADD COLUMN photo_path VARCHAR(120) NULL AFTER feedback_at,
  ADD COLUMN photo_at   TIMESTAMP    NULL AFTER photo_path,
  ADD INDEX idx_scans_photo (user_id, photo_path);
