// ============================================================
// e-Patong — Chat with the admin (for REGISTERED users and GUESTS)
// Every URL here starts with /api/chat (see server.js).
//
// HOW IT WORKS
//   Registered user : the conversation belongs to the account (user_id).
//                     One conversation per user.
//   Guest           : the server makes a random secret TOKEN the first time
//                     the guest sends a message. The browser keeps it in
//                     localStorage and sends it back in the X-Chat-Token
//                     header. Only a SHA-256 hash of it is saved in the
//                     database (user_id stays NULL = "guest").
//   Guest signs in  : the first time they use the chat while signed in, their
//                     guest conversation is attached to their account
//                     ("claimed"), so the old messages are not lost.
//
// The admin side is in routes/adminChat.js.
//
// SAFETY RULES (good to remember for your defense)
//   1. SAFE SQL  : text from the user only goes through "?" placeholders.
//   2. VALIDATION: message = text, 1–500 characters.
//   3. LIMITS    : max 20 messages/minute per person, and max 10 NEW guest
//                  conversations per hour per IP address.
//   4. JSON ONLY : sending must be JSON (blocks fake forms on other sites).
//   5. OWNERSHIP : a person can only ever read their OWN conversation —
//                  it is found from the login or from the secret token,
//                  never from an id sent by the browser.
// ============================================================
const crypto  = require('crypto');
const express = require('express');
const db      = require('../config/db');
const { createLimiter } = require('../middleware/rateLimit');
const router  = express.Router();

const MAX_BODY   = 500;
const PAGE_LIMIT = 200;                      // most messages sent in one answer
const TOKEN_RE   = /^[0-9a-f]{64}$/;

const sendLimiter     = createLimiter({ windowMs: 60 * 1000,       max: 20 });
const newGuestLimiter = createLimiter({ windowMs: 60 * 60 * 1000,  max: 10 });

const sha256   = (text) => crypto.createHash('sha256').update(text).digest('hex');
const isSignedIn = (req) => !!(req.isAuthenticated && req.isAuthenticated());

// Never let the browser keep an old chat answer.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Admins answer from the admin panel, not from this chat.
router.use((req, res, next) => {
  if (isSignedIn(req) && req.user && req.user.role === 'admin') {
    return res.status(403).json({ error: 'Admins reply from the Chat tab of the admin panel.' });
  }
  next();
});

// ── Who is asking? ─────────────────────────────────────────────
// Returns the guest token from the header, or null if it is missing / not shaped like a token.
function readGuestToken(req) {
  const t = req.get('X-Chat-Token');
  return typeof t === 'string' && TOKEN_RE.test(t) ? t : null;
}

// Finds THIS person's conversation (or null if they have none yet).
// Also does the "guest signs in" claim. Returns { conversation, claimed }.
async function findConversation(req) {
  const token = readGuestToken(req);

  if (isSignedIn(req)) {
    const userId = req.user.id;
    let [rows] = await db.query('SELECT * FROM chat_conversations WHERE user_id = ?', [userId]);
    if (rows.length) return { conversation: rows[0], claimed: false };

    // No conversation on the account yet: attach the guest one from this browser, if any.
    if (token) {
      try {
        const [upd] = await db.query(
          `UPDATE chat_conversations SET user_id = ?, guest_token_hash = NULL
            WHERE guest_token_hash = ? AND user_id IS NULL`,
          [userId, sha256(token)]
        );
        if (upd.affectedRows === 1) {
          [rows] = await db.query('SELECT * FROM chat_conversations WHERE user_id = ?', [userId]);
          if (rows.length) return { conversation: rows[0], claimed: true };
        }
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;   // two tabs claimed at once: the other one won
        [rows] = await db.query('SELECT * FROM chat_conversations WHERE user_id = ?', [userId]);
        if (rows.length) return { conversation: rows[0], claimed: false };
      }
    }
    return { conversation: null, claimed: false };
  }

  if (!token) return { conversation: null, claimed: false };
  const [rows] = await db.query(
    'SELECT * FROM chat_conversations WHERE guest_token_hash = ? AND user_id IS NULL',
    [sha256(token)]
  );
  return { conversation: rows[0] || null, claimed: false };
}

// What the browser is allowed to see of a message.
const publicMessage = (m) => ({ id: m.id, sender: m.sender, body: m.body, created_at: m.created_at });

// ── GET /api/chat/unread — how many admin replies has this person NOT opened? ──
// Does NOT mark anything as read (the chat window being closed must not count as reading).
router.get('/unread', async (req, res) => {
  try {
    const { conversation, claimed } = await findConversation(req);
    if (!conversation) return res.json({ unread: 0, claimed });
    const [[row]] = await db.query(
      `SELECT COUNT(*) AS unread FROM chat_messages
        WHERE conversation_id = ? AND sender = 'admin' AND read_at IS NULL`,
      [conversation.id]
    );
    res.json({ unread: Number(row.unread), claimed });
  } catch (err) {
    console.error('Chat unread error:', err);
    res.status(500).json({ error: 'Could not check your messages.' });
  }
});

// ── GET /api/chat/messages?after=<id> — read the conversation ──
// after=0 (or missing): the latest messages.  after=N: only messages newer than N.
// Opening the chat marks the admin's messages as read.
router.get('/messages', async (req, res) => {
  try {
    const { conversation, claimed } = await findConversation(req);
    if (!conversation) return res.json({ messages: [], claimed });

    const after = /^\d{1,10}$/.test(String(req.query.after || '')) ? Number(req.query.after) : 0;
    let rows;
    if (after > 0) {
      [rows] = await db.query(
        `SELECT id, sender, body, created_at FROM chat_messages
          WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
        [conversation.id, after, PAGE_LIMIT]
      );
    } else {
      [rows] = await db.query(
        `SELECT * FROM (
            SELECT id, sender, body, created_at FROM chat_messages
             WHERE conversation_id = ? ORDER BY id DESC LIMIT ?
         ) latest ORDER BY id ASC`,
        [conversation.id, PAGE_LIMIT]
      );
    }

    await db.query(
      `UPDATE chat_messages SET read_at = NOW()
        WHERE conversation_id = ? AND sender = 'admin' AND read_at IS NULL`,
      [conversation.id]
    );
    res.json({ messages: rows.map(publicMessage), claimed });
  } catch (err) {
    console.error('Chat read error:', err);
    res.status(500).json({ error: 'Could not load your messages.' });
  }
});

// ── POST /api/chat/messages — send a message to the admin ──────
// Body: { body: "text" }.  A guest's first message creates the conversation
// and the answer also holds { token } — the browser must keep it.
router.post('/messages', async (req, res) => {
  try {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Requests must be sent as JSON.' });
    }

    // 1) Check the text
    const raw = (req.body || {}).body;
    if (typeof raw !== 'string') return res.status(400).json({ error: 'Please type a message.' });
    const text = raw
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')   // control characters (new lines are kept)
      .trim();
    if (!text) return res.status(400).json({ error: 'Please type a message.' });
    if (text.length > MAX_BODY) {
      return res.status(400).json({ error: `Messages can be at most ${MAX_BODY} characters.` });
    }

    // 2) Too many messages?
    const signedIn = isSignedIn(req);
    const token    = readGuestToken(req);
    const who      = signedIn ? `user:${req.user.id}` : (token ? `guest:${token.slice(0, 16)}` : `ip:${req.ip}`);
    const rate     = sendLimiter.hit(who);
    if (!rate.ok) {
      res.set('Retry-After', String(rate.retryAfterSec));
      return res.status(429).json({ error: 'You are sending messages too fast. Please wait a moment.' });
    }

    // 3) Find the conversation, or start one
    let { conversation } = await findConversation(req);
    let newToken = null;

    if (!conversation) {
      if (signedIn) {
        // INSERT ... ON DUPLICATE KEY: if two tabs start the chat at the same moment, both get the same id.
        const [made] = await db.query(
          `INSERT INTO chat_conversations (user_id) VALUES (?)
           ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
          [req.user.id]
        );
        conversation = { id: made.insertId };
      } else {
        const hit = newGuestLimiter.hit(`ip:${req.ip}`);
        if (!hit.ok) {
          res.set('Retry-After', String(hit.retryAfterSec));
          return res.status(429).json({ error: 'Too many new chats from this connection. Please try again later.' });
        }
        newToken = crypto.randomBytes(32).toString('hex');
        const [made] = await db.query(
          'INSERT INTO chat_conversations (guest_token_hash) VALUES (?)',
          [sha256(newToken)]
        );
        conversation = { id: made.insertId };
      }
    }

    // 4) Save the message and bump the conversation (both, or neither)
    const conn = await db.getConnection();
    let messageId;
    try {
      await conn.beginTransaction();
      const [ins] = await conn.query(
        `INSERT INTO chat_messages (conversation_id, sender, body) VALUES (?, 'user', ?)`,
        [conversation.id, text]
      );
      await conn.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
      await conn.commit();
      messageId = ins.insertId;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [saved] = await db.query(
      'SELECT id, sender, body, created_at FROM chat_messages WHERE id = ?', [messageId]
    );
    const answer = { message: publicMessage(saved[0]) };
    if (newToken) answer.token = newToken;
    res.json(answer);

  } catch (err) {
    console.error('Chat send error:', err);
    res.status(500).json({ error: 'Could not send your message.' });
  }
});

module.exports = router;
