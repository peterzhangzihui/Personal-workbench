'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

function deliveryPage(ctx, opts) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const q = opts && opts.q ? String(opts.q).trim().slice(0, 80) : '';
  const where = ['d.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(d.title LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\' OR d.city LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp);
  }
  const deliveries = db.all(
    `SELECT d.*, c.name AS client_name, k.title AS course_title, u.name AS trainer_name
     FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id
     LEFT JOIN courses k ON k.id = d.course_id LEFT JOIN users u ON u.id = d.lead_trainer_id
     WHERE ${where.join(' AND ')} ORDER BY d.start_at DESC`,
    ...params
  );
  const rows = deliveries.map((d) => {
    const tasks = db.all('SELECT * FROM delivery_tasks WHERE delivery_id = ? ORDER BY sort_order, id', d.id);
    const students = db.all('SELECT * FROM delivery_students WHERE delivery_id = ? ORDER BY id', d.id);
    const assist = d.assistant_id ? db.get('SELECT name FROM users WHERE id = ?', d.assistant_id) : null;
    return {
      id: 'delivery-' + d.id,
      cells: [
        d.title,
        d.client_name || '—',
        d.course_title || '—',
        ui.fmtDateTime(d.start_at),
        d.city || '—',
        ui.badge(d.status),
        d.trainer_name || '—',
      ],
      detail: {
        title: d.title,
        subtitle: `${d.code || '场次'} · ${ui.statusText(d.status)}`,
        fields: [
          ['场次编号', d.code || '—'],
          ['客户', d.client_name || '—'],
          ['课程', d.course_title || '—'],
          ['开始时间', ui.fmtDateTime(d.start_at)],
          ['结束时间', ui.fmtDateTime(d.end_at)],
          ['城市', d.city || '—'],
          ['场地', d.venue || '—'],
          ['形式', ui.statusText(d.mode)],
          ['学员层级', ui.levelLabel(d.audience_level)],
          ['人数', d.headcount ? String(d.headcount) : '—'],
          ['主讲师', d.trainer_name || '—'],
          ['助教', assist ? assist.name : '—'],
          ['费用', ctx.isOwner ? ui.fmtMoney(d.fee_amount) : '—'],
          ['复盘摘要', d.review_summary_md || '—'],
          ['改进项', d.review_improve_md || '—'],
        ],
        sections: [
          {
            title: `交付清单（${tasks.filter((t) => t.status === 'done').length} / ${tasks.length}）`,
            lines: tasks.length
              ? tasks.map((t) => `${t.status === 'done' ? '已完成' : '待处理'} · ${t.item} · 截止 ${ui.fmtDate(t.due_at)}`)
              : ['暂无清单项'],
          },
          {
            title: `学员名单（${students.length} 人）`,
            lines: students.length
              ? students.map((s) => `${s.name} · ${s.company || '—'} · ${s.title || '—'}`)
              : ['暂无学员名单'],
          },
        ],
      },
    };
  });
  return {
    title: '交付与排期',
    moduleCode: 'M05',
    headerIcon: 'calendar',
    subtitle: '场次日历、交付清单、学员名单与复盘',
    primary: { label: '新建场次' },
    columns: ['场次', '客户', '课程', '开始时间', '城市', '状态', '主讲师'],
    rows,
    empty: { title: '还没有场次', hint: '确定排期后新建场次，交付清单会自动生成 6 项。' },
  };
}

module.exports = { deliveryPage };
