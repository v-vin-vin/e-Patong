-- ============================================================
-- Migration 006: CHAT (users and guests talk to the admin)
-- Run this ONCE on your existing database (epatong_db),
-- AFTER migrations 003, 004 and 005.
-- New installs using the updated epatong.sql do not need it.
--
-- It only ADDS two tables. No old row changes.
--
--   chat_conversations : one row per person who chats with the admin
--       user_id NOT NULL -> a REGISTERED user (one conversation per user)
--       user_id NULL     -> a GUEST (found again by a secret token that
--                           lives in the guest's browser; only a hash of
--                           the token is saved here)
--   chat_messages      : every message in a conversation
--       sender 'user'  -> written by the user / guest
--       sender 'admin' -> written by an admin
--       read_at        -> when the OTHER side opened it (NULL = unread)
-- ============================================================
USE epatong_db;

CREATE TABLE IF NOT EXISTS chat_conversations (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  user_id          INT NULL,
  guest_token_hash CHAR(64) NULL,
  created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  last_message_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_chat_user  (user_id),
  UNIQUE KEY uq_chat_guest (guest_token_hash),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_chat_last (last_message_at)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  sender          ENUM('user','admin') NOT NULL,
  admin_id        INT NULL,
  body            VARCHAR(1000) NOT NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  read_at         TIMESTAMP NULL,
  FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_chat_msg_conv   (conversation_id, id),
  INDEX idx_chat_msg_unread (conversation_id, sender, read_at)
);
