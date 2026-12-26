'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

function knowledgePage(ctx, opts) {
  const sc = scopeFilter(ctx, 'note', 'n');
  const q = opts && opts.q ? String(opts.q).trim().slice(0, 80) : '';
  const where = ['n.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(n.title LIKE ? ESCAPE '\\' OR n.body_md LIKE ? ESCAPE '\\' OR n.category LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp);
  }
  const notes = db.all(`SELECT n.* FROM notes n WHERE ${where.join(' AND ')} ORDER BY n.id DESC`, ...params);
  const rows = notes.map((n) => {
    const tags = ui.parseJson(n.tags_json, []);
    const body = String(n.body_md || '');
    const clipped = body.length > 900 ? body.slice(0, 900) + '\n……' : body;
    return {
      id: 'note-' + n.id,
      cells: [
        n.title,
        n.category || '—',
        n.visibility === 'internal' ? '内部' : '公开',
        tags.join('、') || '—',
        ui.fmtDate(n.updated_at || n.created_at),
      ],
      detail: {
        title: n.title,
        subtitle: `${n.category || '笔记'} · ${n.visibility === 'internal' ? '内部可见' : '公开'}`,
        fields: [
          ['分类', n.category || '—'],
          ['可见性', n.visibility === 'internal' ? '内部' : '公开'],
          ['标签', tags.join('、') || '—'],
          ['更新时间', ui.fmtDate(n.updated_at || n.created_at)],
        ],
        sections: [{ title: '正文（纯文本预览）', lines: body ? clipped.split('\n') : ['（空）'] }],
      },
    };
  });
  return {
    title: '知识库',
    moduleCode: 'M09',
    headerIcon: 'note',
    subtitle: '方法论、模板、复盘、常见问答（全文检索 FTS5 在 B5 接入）',
    primary: { label: '新建笔记' },
    columns: ['标题', '分类', '可见性', '标签', '更新时间'],
    rows,
    empty: { title: '还没有笔记', hint: '把复盘、模板和学员常问的问题先记下来，后续可以一键检索。' },
  };
}

module.exports = { knowledgePage };
