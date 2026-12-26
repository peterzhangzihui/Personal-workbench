'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

const TYPE_LABELS = { article: '文章', video: '视频', note: '图文' };
const STATUS_LABELS = { idea: '选题', draft: '草稿', scheduled: '待发', published: '已发' };

function marketingPage(ctx) {
  const sc = scopeFilter(ctx, 'content', 'c');
  const items = db.all(`SELECT c.* FROM content_items c WHERE c.deleted_at IS NULL AND ${sc.sql} ORDER BY c.id DESC`, ...sc.params);
  const rows = items.map((c) => {
    const tags = ui.parseJson(c.tags_json, []);
    return {
      id: 'content-' + c.id,
      cells: [
        c.title,
        TYPE_LABELS[c.type] || c.type || '—',
        c.platform || '—',
        ui.badge(c.status),
        ui.fmtDate(c.publish_at),
        tags.join('、') || '—',
      ],
      detail: {
        title: c.title,
        subtitle: `${TYPE_LABELS[c.type] || c.type || '内容'} · ${c.platform || '—'} · ${STATUS_LABELS[c.status] || c.status}`,
        fields: [
          ['类型', TYPE_LABELS[c.type] || c.type || '—'],
          ['平台', c.platform || '—'],
          ['状态', STATUS_LABELS[c.status] || c.status],
          ['计划发布时间', ui.fmtDate(c.publish_at)],
          ['链接', c.url || '—'],
          ['标签', tags.join('、') || '—'],
          ['备注', c.note || '—'],
        ],
        sections: [],
      },
    };
  });
  return {
    title: '内容营销',
    moduleCode: 'M07',
    headerIcon: 'megaphone',
    subtitle: '内容日历：选题 → 草稿 → 待发 → 已发（对外发布需人工确认）',
    primary: { label: '新建内容' },
    columns: ['标题', '类型', '平台', '状态', '计划发布时间', '标签'],
    rows,
    empty: { title: '还没有内容计划', hint: '把想写的选题先记下来，再从选题一步步推进到发布。' },
  };
}

module.exports = { marketingPage };
