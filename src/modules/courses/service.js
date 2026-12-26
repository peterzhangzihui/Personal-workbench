'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

function priceText(ctx, c) {
  if (!ctx.isOwner) return '—';
  if (!c.show_price) return '按需咨询（未公开）';
  if (c.price_min === null && c.price_max === null) return '—';
  return `${ui.fmtMoney(c.price_min)} – ${ui.fmtMoney(c.price_max)}`;
}

function coursesPage(ctx) {
  const sc = scopeFilter(ctx, 'course', 'k');
  const courses = db.all(
    `SELECT k.* FROM courses k WHERE k.deleted_at IS NULL AND ${sc.sql} ORDER BY k.sort_order, k.id`,
    ...sc.params
  );
  const rows = courses.map((k) => {
    const versions = db.all('SELECT * FROM course_versions WHERE course_id = ? ORDER BY id DESC', k.id);
    const current = versions.find((v) => v.is_current === 1) || versions[0] || null;
    const tags = ui.parseJson(k.tags_json, []);
    const hasPublic = versions.some((v) => v.publish_state === 'public');
    return {
      id: 'course-' + k.id,
      cells: [
        k.title,
        ui.levelsText(k.target_levels_json),
        k.duration_min ? k.duration_min + ' 分钟' : '—',
        ui.badge(k.publish_state),
        priceText(ctx, k),
        current ? `${current.version_no}${current.is_current ? '（当前）' : ''}` : '—',
        ui.fmtDate(k.updated_at || k.created_at),
      ],
      detail: {
        title: k.title,
        subtitle: [k.code, k.subtitle].filter(Boolean).join(' · ') || '课程卡片',
        fields: [
          ['课程编号', k.code || '—'],
          ['链接标识 slug', k.slug],
          ['适用学员', ui.levelsText(k.target_levels_json)],
          ['时长', k.duration_min ? k.duration_min + ' 分钟' : '—'],
          ['交付物', k.deliverables || '—'],
          ['报价区间', priceText(ctx, k)],
          ['发布态', ui.statusText(k.publish_state)],
          ['课纲版本数', String(versions.length)],
          ['有对外公开的课纲', hasPublic ? '是' : '否'],
          ['标签', tags.join('、') || '—'],
        ],
        sections: [
          { title: '课程简介', lines: [k.summary || '暂无简介'] },
          {
            title: '当前课纲',
            lines: current && current.outline_md ? String(current.outline_md).split('\n') : ['暂无课纲版本'],
          },
        ],
      },
    };
  });
  return {
    title: '课程产品库',
    moduleCode: 'M03',
    headerIcon: 'book',
    subtitle: '课程卡片、适用层级、课纲版本与发布态',
    primary: { label: '新建课程' },
    columns: ['课程', '适用层级', '时长', '发布态', '报价区间', '当前版本', '更新时间'],
    rows,
    empty: { title: '还没有课程', hint: '把主讲的课程建进来，打上适用层级标签，后续排期与门户都从这里取。' },
  };
}

module.exports = { coursesPage };
