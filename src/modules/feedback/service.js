'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

const SOURCE_LABELS = { tencent_survey: '腾讯问卷', import: '表格导入', custom: '自建问卷' };

function feedbackPage(ctx) {
  const sc = scopeFilter(ctx, 'survey', 's');
  const surveys = db.all(
    `SELECT s.*, d.title AS delivery_title, d.publish_report, c.name AS client_name
     FROM surveys s JOIN deliveries d ON d.id = s.delivery_id LEFT JOIN clients c ON c.id = d.client_id
     WHERE ${sc.sql} ORDER BY s.id DESC`,
    ...sc.params
  );
  const rows = surveys.map((s) => {
    const scores = db.all('SELECT * FROM survey_scores WHERE survey_id = ? ORDER BY id', s.id);
    const overall = scores.find((x) => x.dimension === '整体满意度') || scores[0] || null;
    const highlights = db.all('SELECT * FROM feedback_highlights WHERE survey_id = ? ORDER BY sort_order, id', s.id);
    const dist = overall ? ui.parseJson(overall.distribution_json, {}) : {};
    return {
      id: 'survey-' + s.id,
      cells: [
        s.title,
        s.delivery_title || '—',
        SOURCE_LABELS[s.source] || s.source || '—',
        String(s.submitted_count),
        overall ? Number(overall.avg_score).toFixed(2) + ' / 5' : '—',
        ui.fmtDate(s.imported_at),
      ],
      detail: {
        title: s.title,
        subtitle: `${s.delivery_title || '场次'} · 样本 ${s.submitted_count}`,
        fields: [
          ['所属场次', s.delivery_title || '—'],
          ['客户', s.client_name || '—'],
          ['来源', SOURCE_LABELS[s.source] || s.source || '—'],
          ['样本数', String(s.submitted_count)],
          ['题数', String(s.question_count || 0)],
          ['整体满意度', overall ? Number(overall.avg_score).toFixed(2) + ' / 5' : '—'],
          ['报告已发布', s.publish_report ? '是' : '否'],
          ['导入时间', ui.fmtDateTime(s.imported_at)],
        ],
        sections: [
          {
            title: '各维度得分（5 分制）',
            lines: scores.map((x) => `${x.dimension}：${Number(x.avg_score).toFixed(2)}（样本 ${x.sample_n}）`),
          },
          {
            title: '整体满意度分布',
            lines: ['5', '4', '3', '2', '1'].map((k) => `${k} 分：${dist[k] || 0} 人`),
          },
          {
            title: '评价摘选',
            lines: highlights.length
              ? highlights.map((h) => `${h.is_public ? '已公开' : '未公开'} · ${ui.statusText(h.direction)} · ${h.text}`)
              : ['暂无评价摘选'],
          },
        ],
      },
    };
  });
  return {
    title: '反馈与效果',
    moduleCode: 'M06',
    headerIcon: 'chart',
    subtitle: '按场次沉淀问卷结果、维度得分与评价摘选（演示数据：1 份问卷 / 46 份样本）',
    primary: { label: '导入问卷' },
    columns: ['问卷', '场次', '来源', '样本数', '整体满意度', '导入时间'],
    rows,
    empty: { title: '还没有问卷', hint: '场次结束后导入问卷结果，自动算出整体满意度与各维度得分。' },
  };
}

module.exports = { feedbackPage };
