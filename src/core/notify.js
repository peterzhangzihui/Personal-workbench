'use strict';
const db = require('../db/connection');

function notify(userId, type, title, link, body) {
  try {
    db.run(
      'INSERT INTO notifications(user_id, type, title, body, link) VALUES (?, ?, ?, ?, ?)',
      userId,
      type || 'info',
      title,
      body || null,
      link || null
    );
  } catch (err) {
    console.error('[notify] write failed:', err.message);
  }
}

function unreadCount(userId) {
  const row = db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId);
  return row ? Number(row.n) : 0;
}

module.exports = { notify, unreadCount };
