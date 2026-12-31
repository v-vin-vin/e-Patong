// ============================================================
// e-Patong — Admin side of the chat
// Every URL here starts with /api/admin/chat (see server.js).
//
// The admin sees two kinds of conversations, kept apart:
//   "registered" : the person signed in with Google (user_id is filled)
//   "guest"      : the person did not sign in (user_id is empty)
// A guest is shown as "Guest #<conversation id>" — the server knows nothing
// else about them (no name, no email).
//
// SAFETY: the 3 admin locks come from middleware/adminGuards.js
//         (admin only, no-store, JSON only), and user text is only ever
//         passed through "?" placeholders.
// ============================================================
const express = require('express');
const db      = require('../config/db');
const adminGuards = require('../middleware/adminGuards');
const router  = express.Router();

router.use(...adminGuards);

const MAX_BODY   = 1000;     // admins may write a little more than users
const PAGE_LIMIT = 200;
const LIST_LIMIT = 100;

// Turn a database row into what the admin page needs.
function describeConversation(c) {
  const isGuest = c.user_id === null || c.user_id === undefined;
  return {
    id:              c.id,
    type:            isGuest ? 'guest' : 'registered',
    label:           isGuest ? `Guest #${c.id}` : (c.name || '(removed user)'),
    email:           isGuest ? null : c.email,
    avatar:          isGuest ? null : c.avatar,
    created_at:      c.created_at,
    last_message_at: c.last_message_at,
  };
}

function readId(raw) {
  return /^\d{1,10}$/.test(String(raw)) && Number(raw) > 0 ? Number(raw) : null;
}

// ── GET /api/admin/chat/summary — numbers for the tab badges ───
// { registered: {conversations, unread}, guest: {...}, unread: total }
router.get('/summary', async (req, res) => {
  try {
    const [counts] = await db.query(
      `SELECT (user_id IS NULL) AS is_guest, COUNT(*) AS conversations
         FROM chat_conversations GROUP BY (user_id IS NULL)`
    );
    const [unreads] = await db.query(
      `SELECT (c.user_id IS NULL) AS is_guest, COUNT(*) AS unread
         FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
        WHERE m.sender = 'user' AND m.read_at IS NULL
        GROUP BY (c.user_id IS NULL)`
    );
    const out = {
      registered: { conversations: 0, unread: 0 },
      guest:      { conversations: 0, unread: 0 },
    };
    counts.forEach((r)  => { out[Number(r.is_guest) ? 'guest' : 'registered'].conversations = Number(r.conversations); });
    unreads.forEach((r) => { out[Number(r.is_guest) ? 'guest' : 'registered'].unread        = Number(r.unread); });
    out.unread = out.registered.unread + out.guest.unread;
    res.json(out);
  } catch (err) {
    console.error('Admin chat summary error:', err);
    res.status(500).json({ error: 'Could not load the chat numbers.' });
  }
});

// ── GET /api/admin/chat/conversations?type=all|registered|guest&q=... ──
// Newest activity first. Search only looks at registered users' name / email.
router.get('/conversations', async (req, res) => {
  try {
    const type = ['registered', 'guest'].includes(req.query.type) ? req.query.type : 'all';
    const q    = String(req.query.q || '').trim().slice(0, 100);

    const where = [];
    const args  = [];
    if (type === 'registered') where.push('c.user_id IS NOT NULL');     // fixed text, not user text
    if (type === 'guest')      where.push('c.user_id IS NULL');
    if (q) {
      // Escape % and _ so the text is searched as plain text, not as wildcards.
      const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
      where.push('(u.name LIKE ? OR u.email LIKE ?)');
      args.push(like, like);
    }

    const [rows] = await db.query(
      `SELECT c.id, c.user_id, c.created_at, c.last_message_at,
              u.name, u.email, u.avatar,
              (SELECT m.body   FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_body,
              (SELECT m.sender FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
              (SELECT COUNT(*) FROM chat_messages m
                WHERE m.conversation_id = c.id AND m.sender = 'user' AND m.read_at IS NULL) AS unread
         FROM chat_conversations c
         LEFT JOIN users u ON u.id = c.user_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY c.last_message_at DESC, c.id DESC
        LIMIT ?`,
      [...args, LIST_LIMIT]
    );

    res.json({
      conversations: rows.map((r) => ({
        ...describeConversation(r),
        last_body:   r.last_body,
        last_sender: r.last_sender,
        unread:      Number(r.unread),
      })),
    });
  } catch (err) {
    console.error('Admin chat list error:', err);
    res.status(500).json({ error: 'Could not load the conversations.' });
  }
});

// Loads one conversation (with who it belongs to), or null.
async function loadConversation(id) {
  const [rows] = await db.query(
    `SELECT c.id, c.user_id, c.created_at, c.last_message_at, u.name, u.email, u.avatar
       FROM chat_conversations c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.id = ?`,
    [id]
  );
  return rows[0] || null;
}

// ── GET /api/admin/chat/conversations/:id/messages?after=<id> ──
// Opening a conversation marks the user's messages as read.
router.get('/conversations/:id/messages', async (req, res) => {
  try {
    const id = readId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid id.' });
    const conv = await loadConversation(id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const after = /^\d{1,10}$/.test(String(req.query.after || '')) ? Number(req.query.after) : 0;
    let rows;
    if (after > 0) {
      [rows] = await db.query(
        `SELECT id, sender, body, created_at FROM chat_messages
          WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
        [id, after, PAGE_LIMIT]
      );
    } else {
      [rows] = await db.query(
        `SELECT * FROM (
            SELECT id, sender, body, created_at FROM chat_messages
             WHERE conversation_id = ? ORDER BY id DESC LIMIT ?
         ) latest ORDER BY id ASC`,
        [id, PAGE_LIMIT]
      );
    }

    await db.query(
      `UPDATE chat_messages SET read_at = NOW()
        WHERE conversation_id = ? AND sender = 'user' AND read_at IS NULL`,
      [id]
    );
    res.json({ conversation: describeConversation(conv), messages: rows });
  } catch (err) {
    console.error('Admin chat read error:', err);
    res.status(500).json({ error: 'Could not load the messages.' });
  }
});

// ── POST /api/admin/chat/conversations/:id/messages — reply ────
router.post('/conversations/:id/messages', async (req, res) => {
  try {
    const id = readId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid id.' });

    const raw = (req.body || {}).body;
    if (typeof raw !== 'string') return res.status(400).json({ error: 'Please type a message.' });
    const text = raw
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
    if (!text) return res.status(400).json({ error: 'Please type a message.' });
    if (text.length > MAX_BODY) {
      return res.status(400).json({ error: `Messages can be at most ${MAX_BODY} characters.` });
    }

    const conv = await loadConversation(id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const conn = await db.getConnection();
    let messageId;
    try {
      await conn.beginTransaction();
      const [ins] = await conn.query(
        `INSERT INTO chat_messages (conversation_id, sender, admin_id, body) VALUES (?, 'admin', ?, ?)`,
        [id, req.user.id, text]
      );
      await conn.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [id]);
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
    res.json({ message: saved[0] });
  } catch (err) {
    console.error('Admin chat reply error:', err);
    res.status(500).json({ error: 'Could not send your reply.' });
  }
});

module.exports = router;
