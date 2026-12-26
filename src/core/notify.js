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

function localDateStr(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function dateOfValue(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return localDateStr(d);
}

/** 同一用户 + 类型 + 标题（含事件日期）+ 链接 只通知一次，实现幂等 */
function notifyOnce(userId, type, title, link, body) {
  const exists = db.get(
    'SELECT id FROM notifications WHERE user_id = ? AND type = ? AND title = ? AND link = ? LIMIT 1',
    userId,
    type,
    title,
    link || ''
  );
  if (exists) return false;
  notify(userId, type, title, link, body);
  return true;
}

/**
 * 定时扫描（docs/05 §九）：启动后每 10 分钟扫一次，可传入 now 便于测试。
 * 1) 交付清单项：到期前 3 天内（还有 3 / 2 / 1 天）与当天各提醒 1 次（给清单项负责人，缺省兜底给场次主讲师 / 主理人），只提醒未完成项；同一天重复扫描不重复；
 * 2) 场次次日开始：前一天 09:00 起通知主讲师 + 助教（delivery_staff + lead_trainer_id / assistant_id）。
 * 幂等键 = 用户 + 类型 + 标题（标题内含到期 / 开课日期）+ 链接：同事件同日重复扫描不会重复插入。
 */
function scanDueNotifications(nowInput) {
  const now = nowInput instanceof Date ? nowInput : nowInput ? new Date(nowInput) : new Date();
  const out = { created: 0, taskDue: 0, taskToday: 0, deliverySoon: 0 };
  if (Number.isNaN(now.getTime())) return out;

  const today = localDateStr(now);
  const tomorrow = localDateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const ownerRow = db.get('SELECT id FROM users WHERE is_owner = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
  const ownerId = ownerRow ? ownerRow.id : null;

  const add = (bucket, userId, type, title, link, body) => {
    if (!userId) return;
    if (notifyOnce(userId, type, title, link, body)) {
      out.created += 1;
      out[bucket] += 1;
    }
  };

  try {
    const tasks = db.all(
      `SELECT t.id, t.item, t.due_at, t.status, t.assignee_id, t.delivery_id, d.title AS delivery_title,
              d.lead_trainer_id, d.assistant_id
       FROM delivery_tasks t
       JOIN deliveries d ON d.id = t.delivery_id
       WHERE t.status != 'done' AND t.due_at IS NOT NULL AND d.deleted_at IS NULL AND d.status != 'cancelled'`
    );
    for (const t of tasks) {
      const dueDate = new Date(t.due_at);
      if (Number.isNaN(dueDate.getTime())) continue;
      const dueDay = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate());
      const diffDays = Math.round((dueDay.getTime() - todayStart.getTime()) / 86400000);
      if (diffDays < 0 || diffDays > 3) continue;
      const due = localDateStr(dueDay);
      const uid = t.assignee_id || t.lead_trainer_id || t.assistant_id || ownerId;
      if (diffDays === 0) {
        add(
          'taskToday',
          uid,
          'delivery_task_today',
          '交付清单今日到期：' + t.item + '（' + due + '）',
          '/app/delivery',
          '场次「' + (t.delivery_title || '') + '」的交付清单项「' + t.item + '」今天到期，请尽快处理并勾选完成。'
        );
      } else {
        add(
          'taskDue',
          uid,
          'delivery_task_due',
          '交付清单还有 ' + diffDays + ' 天到期：' + t.item + '（' + due + '）',
          '/app/delivery',
          '场次「' + (t.delivery_title || '') + '」的交付清单项「' + t.item + '」将于 ' + due + ' 到期（还有 ' + diffDays + ' 天），请提前准备。'
        );
      }
    }
  } catch (err) {
    console.error('[scan] load delivery tasks failed:', err.message);
  }

  try {
    const deliveries = db.all(
      "SELECT id, title, start_at, city, lead_trainer_id, assistant_id FROM deliveries WHERE deleted_at IS NULL AND status != 'cancelled' AND start_at IS NOT NULL"
    );
    if (now.getHours() >= 9) {
      const staffBy = {};
      for (const s of db.all('SELECT delivery_id, user_id FROM delivery_staff')) {
        if (!staffBy[s.delivery_id]) staffBy[s.delivery_id] = new Set();
        staffBy[s.delivery_id].add(Number(s.user_id));
      }
      for (const d of deliveries) {
        if (dateOfValue(d.start_at) !== tomorrow) continue;
        const ids = staffBy[d.id] || new Set();
        if (d.lead_trainer_id) ids.add(Number(d.lead_trainer_id));
        if (d.assistant_id) ids.add(Number(d.assistant_id));
        if (!ids.size && ownerId) ids.add(Number(ownerId));
        for (const uid of ids) {
          add(
            'deliverySoon',
            uid,
            'delivery_soon',
            '明日开课提醒：' + d.title + '（' + tomorrow + '）',
            '/app/delivery',
            '场次「' + d.title + '」将于 ' + tomorrow + ' 开始' +
              (d.city ? '（' + d.city + '）' : '') +
              '，请确认课件、物料、设备与签到表已就绪。'
          );
        }
      }
    }
  } catch (err) {
    console.error('[scan] load deliveries failed:', err.message);
  }

  return out;
}

module.exports = { notify, unreadCount, scanDueNotifications, localDateStr };
