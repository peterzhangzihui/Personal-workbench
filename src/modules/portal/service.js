'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');

function portalConfigPage() {
  const rows = [];
  const sections = db.all('SELECT * FROM portal_sections ORDER BY sort_order, id');
  for (const s of sections) {
    rows.push({
      id: 'section-' + s.id,
      cells: [
        s.title || s.key,
        '门户段落',
        ui.badge(s.publish_state),
        'key = ' + s.key,
        ui.fmtDate(s.updated_at),
      ],
      detail: {
        title: s.title || '（无标题段落）',
        subtitle: '门户段落 · key = ' + s.key,
        fields: [
          ['key', s.key],
          ['状态', ui.statusText(s.publish_state)],
          ['排序', String(s.sort_order)],
          ['更新时间', ui.fmtDate(s.updated_at)],
        ],
        sections: [{ title: '段落内容', lines: String(s.content_md || '（空）').split('\n') }],
      },
    });
  }
  const courses = db.all("SELECT * FROM courses WHERE deleted_at IS NULL AND publish_state = 'public' ORDER BY sort_order, id");
  for (const k of courses) {
    rows.push({
      id: 'course-' + k.id,
      cells: [k.title, '对外课程', ui.badge(k.publish_state), '/courses/' + k.slug, ui.fmtDate(k.updated_at || k.created_at)],
      detail: {
        title: k.title,
        subtitle: '对外课程 · /courses/' + k.slug,
        fields: [
          ['适用学员', ui.levelsText(k.target_levels_json)],
          ['时长', k.duration_min ? k.duration_min + ' 分钟' : '—'],
          ['状态', '对外公开（在门户展示）'],
        ],
        sections: [{ title: '简介', lines: [k.summary || '—'] }],
      },
    });
  }
  const cases = db.all("SELECT * FROM cases WHERE deleted_at IS NULL AND publish_state = 'public' ORDER BY sort_order, id");
  for (const cs of cases) {
    rows.push({
      id: 'case-' + cs.id,
      cells: [cs.title, '对外案例', ui.badge(cs.publish_state), '/cases/' + cs.slug, ui.fmtDate(cs.updated_at || cs.created_at)],
      detail: {
        title: cs.title,
        subtitle: '对外案例 · /cases/' + cs.slug,
        fields: [
          ['客户称呼（脱敏）', cs.client_display_name],
          ['行业', cs.industry || '—'],
          ['适用学员', ui.levelsText(cs.target_levels_json)],
        ],
        sections: [
          { title: '挑战', lines: [cs.challenge_md || '—'] },
          { title: '做法', lines: [cs.approach_md || '—'] },
        ],
      },
    });
  }
  return {
    title: '对外门户（配置）',
    moduleCode: 'M10',
    headerIcon: 'globe',
    subtitle: '门户段落、对外课程与对外案例；仅展示「对外公开」的内容。前台门户见 /',
    tabs: [{ label: '门户内容', href: '/app/portal', active: true }, { label: '打开对外门户 ↗', href: '/', active: false }],
    primary: { label: '编辑门户' },
    columns: ['内容', '类型', '状态', '标识', '更新时间'],
    rows,
    empty: { title: '还没有门户内容', hint: '先写一段首页文案，再把要公开的课程和案例勾成对外公开。' },
  };
}

module.exports = { portalConfigPage };
