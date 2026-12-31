-- Migration 009: feedback about the system (guests and registered users).
-- Run ONCE on your existing database. It only adds one new table.
USE epatong_db;

CREATE TABLE IF NOT EXISTS system_feedback (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NULL,                          -- NULL = guest
  rating     TINYINT UNSIGNED NOT NULL,         -- 1 to 5
  category   VARCHAR(30) NOT NULL,
  message    VARCHAR(1000) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
