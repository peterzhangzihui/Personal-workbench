'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const { audit } = require('../../core/audit');
const ui = require('../../core/ui');
const parser = require('./parser');

const SOURCE_LABELS = { tencent_survey: '腾讯问卷', import: '表格导入', custom: '自建问卷' };

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function boolNum(v) {
  return v === '1' || v === 'on' || v === 1 || v === true ? 1 : 0;
}

function opt(value, label) {
  return { value: String(value), label };
}

function distKey(v) {
  return String(Number(Number(v).toFixed(2)));
}

function findDeliveryScoped(ctx, id) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  return (
    db.get(
      `SELECT d.*, c.name AS client_name, k.title AS course_title
       FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id LEFT JOIN courses k ON k.id = d.course_id
       WHERE d.id = ? AND d.deleted_at IS NULL AND ${sc.sql}`,
      id,
      ...sc.params
    ) || null
  );
}

function findSurveysForDelivery(ctx, deliveryId) {
  const sc = scopeFilter(ctx, 'survey', 's');
  return db.all(
    `SELECT s.* FROM surveys s WHERE s.delivery_id = ? AND ${sc.sql} ORDER BY s.id DESC`,
    deliveryId,
    ...sc.params
  );
}

function overallDimension(surveyId) {
  const q = db.get('SELECT dimension FROM survey_questions WHERE survey_id = ? AND is_overall = 1 ORDER BY qno, id LIMIT 1', surveyId);
  if (q) return q.dimension;
  const first = db.get('SELECT dimension FROM survey_questions WHERE survey_id = ? ORDER BY qno, id LIMIT 1', surveyId);
  if (first) return first.dimension;
  return '整体满意度';
}

function feedbackPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const sc = scopeFilter(ctx, 'survey', 's');
  const where = [sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(s.title LIKE ? ESCAPE '\\' OR d.title LIKE ? ESCAPE '\\')");
    params.push(lp, lp);
  }
  const surveys = db.all(
    `SELECT s.*, d.title AS delivery_title, d.publish_report, c.name AS client_name
     FROM surveys s JOIN deliveries d ON d.id = s.delivery_id LEFT JOIN clients c ON c.id = d.client_id
     WHERE ${where.join(' AND ')} ORDER BY s.id DESC`,
    ...params
  );
  const rows = surveys.map((s) => {
    const scores = db.all('SELECT * FROM survey_scores WHERE survey_id = ? ORDER BY id', s.id);
    const deps = overallDimension(s.id);
    const overall = scores.find((x) => x.dimension === deps) || scores[0] || null;
    const highlights = db.all('SELECT * FROM feedback_highlights WHERE delivery_id = ? ORDER BY sort_order, id', s.delivery_id);
    const questions = db.all('SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY qno, id', s.id);
    const converted = questions.some((x) => Number(x.max_score) !== 5);
    const dist = overall ? ui.parseJson(overall.distribution_json, {}) : {};
    const reportBase = '/app/deliveries/' + s.delivery_id + '/report?survey=' + s.id;
    return {
      id: 'survey-' + s.id,
      reportHref: reportBase,
      screenHref: reportBase + '&screen=1',
      cells: [
        s.title,
        s.delivery_title || '—',
        SOURCE_LABELS[s.source] || s.source || '—',
        String(s.submitted_count),
        overall && overall.avg_score !== null ? Number(overall.avg_score).toFixed(2) + ' / 5' : '—',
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
          ['整体满意度', overall && overall.avg_score !== null ? Number(overall.avg_score).toFixed(2) + ' / 5' : '—'],
          ['是否含折算', converted ? '是（10 分制 ÷2 折算）' : '否（5 分制）'],
          ['报告已发布', s.publish_report ? '是' : '否'],
          ['导入时间', ui.fmtDateTime(s.imported_at)],
        ],
        sections: [
          {
            title: '各维度得分（5 分制）',
            lines: scores.length
              ? scores.map((x) =>
                  `${x.dimension}：${x.avg_score === null ? '—' : Number(x.avg_score).toFixed(2)}（样本 ${x.sample_n}）`
                )
              : ['暂无得分'],
          },
          {
            title: '整体满意度分布',
            lines: Object.entries(dist)
              .sort((a, b) => Number(b[0]) - Number(a[0]))
              .map(([k, v]) => `${k} 分：${v} 人`),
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

  const canImport = ctx.perms.has('feedback.survey.import');
  return {
    title: '反馈与效果',
    moduleCode: 'M06',
    headerIcon: 'chart',
    subtitle: '按场次导入问卷（粘贴或上传 CSV），自动算出整体满意度、各维度均分与 1–5 分布',
    primary: canImport ? { label: '导入问卷', href: '/app/feedback/import' } : null,
    filters: { action: '/app/feedback', q, selects: [], resetHref: '/app/feedback' },
    columns: ['问卷', '场次', '来源', '样本数', '整体满意度', '导入时间'],
    rows,
    total: rows.length,
    empty: { title: '还没有问卷', hint: '场次结束后导入问卷结果，自动算出整体满意度与各维度得分。', filtered: !!q },
    canReport: ctx.perms.has('feedback.report.read'),
  };
}

function importPage(ctx) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const list = db.all(
    `SELECT d.id, d.title, d.start_at, c.name AS client_name
     FROM deliveries d LEFT JOIN clients c ON c.id = d.client_id
     WHERE d.deleted_at IS NULL AND ${sc.sql} ORDER BY d.start_at DESC, d.id DESC`,
    ...sc.params
  );
  return {
    title: '导入反馈问卷',
    moduleCode: 'M06',
    headerIcon: 'chart',
    subtitle: '把问卷结果按 CSV 粘贴或上传，系统自动计分并去重（同一场次同名问卷重复导入不会重复计数）',
    deliveries: [opt('', '请选择场次')].concat(
      list.map((d) => opt(d.id, d.title + (d.client_name ? ' · ' + d.client_name : '') + (d.start_at ? ' · ' + ui.fmtDate(d.start_at) : '')))
    ),
    sampleCsv:
      'external_id,提交时间,整体满意度[5],课程内容实用性[5],讲师授课[5],会务组织[5],评价\n' +
      'r-001,2026-12-20 10:00,5,5,5,4,实操演练很有帮助，回去就能用\n' +
      'r-002,2026-12-20 10:05,4,4,5,4,希望多留一点分组练习时间',
  };
}

/* -------------------- 计分 -------------------- */

function recalcScores(surveyId) {
  const questions = db.all('SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY qno, id', surveyId);
  const responses = db
    .all('SELECT raw_json FROM survey_responses WHERE survey_id = ?', surveyId)
    .map((r) => ui.parseJson(r.raw_json, {}));
  db.run('DELETE FROM survey_scores WHERE survey_id = ?', surveyId);
  const now = new Date().toISOString();
  for (const q of questions) {
    const vals = [];
    for (const r of responses) {
      const v = r && r.scores ? r.scores[q.dimension] : undefined;
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    const n = vals.length;
    let avg = null;
    const dist = {};
    if (n) {
      const sum = vals.reduce((a, b) => a + b, 0);
      avg = Math.round((sum / n) * 100) / 100;
      for (const v of vals) {
        const k = distKey(v);
        dist[k] = (dist[k] || 0) + 1;
      }
    }
    db.run(
      'INSERT INTO survey_scores(survey_id, dimension, avg_score, sample_n, distribution_json, updated_at) VALUES (?,?,?,?,?,?)',
      surveyId,
      q.dimension,
      avg,
      n,
      JSON.stringify(dist),
      now
    );
  }
}

/* -------------------- 导入 -------------------- */

function importSurvey(ctx, body, file, ip) {
  if (!ctx.perms.has('feedback.survey.import')) return { ok: false, code: 403, msg: '当前账号没有导入问卷的权限' };
  const b = body || {};
  const deliveryId = /^\d+$/.test(S(b.delivery_id)) ? Number(S(b.delivery_id)) : 0;
  if (!deliveryId) return { ok: false, code: 400, msg: '请选择要导入到哪个场次' };
  const delivery = findDeliveryScoped(ctx, deliveryId);
  if (!delivery) return { ok: false, code: 403, msg: '场次不存在或无权导入' };
  let text = '';
  if (file && file.buffer && file.buffer.length) text = file.buffer.toString('utf8');
  else text = String(b.csv_text || '');
  if (!text.trim()) return { ok: false, code: 400, msg: '请粘贴 CSV 内容，或上传一个 CSV 文件' };
  const parsed = parser.parseImport(text);
  if (!parsed.ok) return { ok: false, code: 400, msg: 'CSV 解析失败：' + parsed.error };

  const title = S(b.title, 120) || delivery.title + ' · 课后反馈';
  const now = new Date().toISOString();
  const existingSurvey = db.get('SELECT * FROM surveys WHERE delivery_id = ? AND title = ?', deliveryId, title);
  let surveyId = existingSurvey ? existingSurvey.id : null;
  let added = 0;
  let skipped = parsed.skipped || 0;
  let total = 0;
  const converted = parsed.converted;
  db.tx(() => {
    if (!surveyId) {
      const res = db.run(
        `INSERT INTO surveys(delivery_id, title, source, external_id, question_count, submitted_count, imported_at, created_by)
         VALUES (?,?,?,?,?,?,?,?)`,
        deliveryId,
        title,
        'import',
        null,
        0,
        0,
        now,
        ctx.user.id
      );
      surveyId = Number(res.lastInsertRowid);
    }
    db.run('DELETE FROM survey_questions WHERE survey_id = ?', surveyId);
    parsed.questions.forEach((q) => {
      db.run(
        'INSERT INTO survey_questions(survey_id, qno, title, type, max_score, is_overall, dimension) VALUES (?,?,?,?,?,?,?)',
        surveyId,
        q.qno,
        q.title,
        'score',
        q.max,
        q.is_overall,
        q.dimension
      );
    });
    const seen = new Set(db.all('SELECT external_id FROM survey_responses WHERE survey_id = ?', surveyId).map((r) => r.external_id));
    for (const r of parsed.responses) {
      if (seen.has(r.external_id)) {
        skipped += 1;
        continue;
      }
      db.run(
        'INSERT INTO survey_responses(survey_id, external_id, submitted_at, raw_json) VALUES (?,?,?,?)',
        surveyId,
        r.external_id,
        r.submitted_at,
        JSON.stringify({ scores: r.scores, raw_scores: r.raw_scores, comment: r.comment })
      );
      seen.add(r.external_id);
      added += 1;
    }
    total = Number(db.get('SELECT COUNT(*) AS n FROM survey_responses WHERE survey_id = ?', surveyId).n);
    db.run(
      'UPDATE surveys SET question_count = ?, submitted_count = ?, source = ?, imported_at = ? WHERE id = ?',
      parsed.questions.length,
      total,
      existingSurvey && existingSurvey.source === 'tencent_survey' ? 'tencent_survey' : 'import',
      now,
      surveyId
    );
    recalcScores(surveyId);
  });
  audit(
    ctx,
    'feedback.survey.import',
    'survey',
    surveyId,
    null,
    { delivery_id: deliveryId, title, added, skipped, submitted_count: total, converted },
    ip
  );
  return {
    ok: true,
    surveyId,
    deliveryId,
    added,
    skipped,
    total,
    converted,
    msg:
      '已导入问卷「' + title + '」：新增 ' + added + ' 份答卷，跳过重复 ' + skipped + ' 份，累计样本 ' + total + ' 份' +
      (converted ? '（含 10 分制，已 ÷2 折算为 5 分制）' : ''),
  };
}

/* -------------------- 报告 -------------------- */

function buildReport(ctx, deliveryId, opts) {
  const o = opts || {};
  const delivery = findDeliveryScoped(ctx, deliveryId);
  if (!delivery) return null;
  const surveys = findSurveysForDelivery(ctx, deliveryId);
  let survey = null;
  if (o.survey && /^\d+$/.test(String(o.survey))) {
    survey = surveys.find((s) => s.id === Number(o.survey)) || null;
  }
  if (!survey) survey = surveys[0] || null;

  const highlights = db.all(
    'SELECT * FROM feedback_highlights WHERE delivery_id = ? ORDER BY sort_order, id',
    deliveryId
  );
  if (!survey) {
    return {
      delivery,
      surveys,
      survey: null,
      overall: null,
      dims: [],
      distribution: [],
      comments: [],
      highlights,
      converted: false,
      convertedTen: false,
      canPublic: ctx.perms.has('feedback.highlight.publish'),
      canImport: ctx.perms.has('feedback.survey.import'),
    };
  }
  const questions = db.all('SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY qno, id', survey.id);
  const scores = db.all('SELECT * FROM survey_scores WHERE survey_id = ? ORDER BY id', survey.id);
  const deps = overallDimension(survey.id);
  const overallScore = scores.find((s) => s.dimension === deps) || scores[0] || null;
  const distribution = overallScore
    ? Object.entries(ui.parseJson(overallScore.distribution_json, {}))
        .map(([key, count]) => ({ key, count: Number(count) }))
        .sort((a, b) => Number(b.key) - Number(a.key))
    : [];
  const maxCount = distribution.reduce((m, x) => Math.max(m, x.count), 0) || 1;
  const dims = scores.map((s) => ({
    dimension: s.dimension,
    avg: s.avg_score === null ? null : Number(s.avg_score),
    sample_n: s.sample_n,
    pct: s.avg_score === null ? 0 : Math.max(0, Math.min(100, (Number(s.avg_score) / 5) * 100)),
  }));
  const comments = [];
  const seenComments = new Set();
  for (const r of db.all('SELECT raw_json FROM survey_responses WHERE survey_id = ? ORDER BY id', survey.id)) {
    const raw = ui.parseJson(r.raw_json, {});
    const c = raw && raw.comment ? String(raw.comment).trim() : '';
    if (c && !seenComments.has(c)) {
      seenComments.add(c);
      comments.push(c);
    }
    if (comments.length >= 12) break;
  }
  const converted = questions.some((q) => Number(q.max_score) !== 5);
  const convertedTen = questions.some((q) => Number(q.max_score) === 10);
  return {
    delivery,
    surveys,
    survey,
    questions,
    overall: overallScore
      ? {
          dimension: overallScore.dimension,
          avg: overallScore.avg_score === null ? null : Number(overallScore.avg_score),
          sample_n: overallScore.sample_n,
        }
      : null,
    dims,
    distribution: distribution.map((x) => ({ key: x.key, count: x.count, pct: Math.round((x.count / maxCount) * 100) })),
    comments,
    highlights,
    converted,
    convertedTen,
    canPublic: ctx.perms.has('feedback.highlight.publish'),
    canImport: ctx.perms.has('feedback.survey.import'),
  };
}

function reportView(ctx, deliveryId, opts) {
  const r = buildReport(ctx, deliveryId, opts);
  if (!r) return null;
  const base = '/app/deliveries/' + deliveryId + '/report';
  const surveyQuery = r.survey ? '?survey=' + r.survey.id : '';
  return Object.assign(
    {
      title: '场次效果报告 · ' + r.delivery.title,
      breadcrumb: [{ label: '反馈与效果', href: '/app/feedback' }, { label: '场次效果报告' }],
      moduleCode: 'M06',
      headerIcon: 'chart',
      subtitle: '整体满意度、各维度均分、1–5 分布与评价摘选；大屏模式用于现场投屏',
      reportBase: base + surveyQuery,
      screenHref: base + surveyQuery + (surveyQuery ? '&' : '?') + 'screen=1',
      backHref: '/app/feedback',
      sourceLabels: SOURCE_LABELS,
      startText: ui.fmtDateTime(r.delivery.start_at),
      importedText: ui.fmtDateTime(r.survey ? r.survey.imported_at : null),
    },
    r
  );
}

function screenView(ctx, deliveryId, opts) {
  const r = buildReport(ctx, deliveryId, opts);
  if (!r) return null;
  return Object.assign({ title: r.delivery.title + ' · 现场反馈' }, r, {
    screenHighlights: r.highlights,
    startText: ui.fmtDate(r.delivery.start_at),
  });
}

/* -------------------- 评价摘选与报告发布 -------------------- */

function fullDelivery(ctx, id) {
  const sc = scopeFilter(ctx, 'delivery', 'd');
  return db.get(`SELECT d.* FROM deliveries d WHERE d.id = ? AND d.deleted_at IS NULL AND ${sc.sql}`, id, ...sc.params) || null;
}

function createHighlight(ctx, deliveryId, body, ip) {
  if (!ctx.perms.has('feedback.highlight.publish')) return { ok: false, code: 403, msg: '当前账号没有管理评价摘选的权限' };
  const d = fullDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const b = body || {};
  const text = S(b.text, 500);
  if (!text) return { ok: false, code: 400, msg: '请填写评价摘选内容' };
  const direction = ['pos', 'improve'].includes(S(b.direction)) ? S(b.direction) : 'pos';
  const isPublic = boolNum(b.is_public);
  const survey = db.get('SELECT id FROM surveys WHERE delivery_id = ? ORDER BY id DESC LIMIT 1', deliveryId);
  const maxSort = db.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM feedback_highlights WHERE delivery_id = ?', deliveryId).n;
  const res = db.run(
    'INSERT INTO feedback_highlights(delivery_id, survey_id, text, direction, is_public, sort_order, created_by) VALUES (?,?,?,?,?,?,?)',
    deliveryId,
    survey ? survey.id : null,
    text,
    direction,
    isPublic,
    Number(maxSort) + 1,
    ctx.user.id
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'feedback.highlight.create', 'feedback_highlight', id, null, { delivery_id: deliveryId, text, direction, is_public: isPublic }, ip);
  return { ok: true, id, msg: isPublic ? '已添加评价摘选并设为公开' : '已添加评价摘选（未公开）' };
}

function setHighlightPublic(ctx, deliveryId, hid, body, ip) {
  if (!ctx.perms.has('feedback.highlight.publish')) return { ok: false, code: 403, msg: '当前账号没有管理评价摘选的权限' };
  const d = fullDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const h = db.get('SELECT * FROM feedback_highlights WHERE id = ? AND delivery_id = ?', hid, deliveryId);
  if (!h) return { ok: false, code: 400, msg: '评价摘选不存在' };
  const next = boolNum(body && body.is_public);
  db.run('UPDATE feedback_highlights SET is_public = ? WHERE id = ?', next, hid);
  audit(ctx, 'feedback.highlight.publish', 'feedback_highlight', hid, { is_public: h.is_public }, { is_public: next }, ip);
  return { ok: true, id: hid, msg: next ? '评价摘选已设为公开（门户只展示正面且场次已发布报告的评价）' : '评价摘选已取消公开' };
}

function setReportPublish(ctx, deliveryId, body, ip) {
  if (!ctx.perms.has('feedback.highlight.publish')) return { ok: false, code: 403, msg: '当前账号没有发布场次报告的权限' };
  const d = fullDelivery(ctx, deliveryId);
  if (!d) return { ok: false, code: 403, msg: '场次不存在或无权操作' };
  const next = boolNum(body && body.publish);
  db.run('UPDATE deliveries SET publish_report = ?, updated_at = ? WHERE id = ?', next, new Date().toISOString(), deliveryId);
  audit(ctx, 'delivery.report.publish', 'delivery', deliveryId, { publish_report: d.publish_report }, { publish_report: next }, ip);
  return { ok: true, id: deliveryId, msg: next ? '已发布场次报告：已勾选公开的正面评价可出现在门户' : '已取消发布场次报告：门户不再展示该场次的评价' };
}

/** 任何公开查询都走这里：is_public=1 且正面 且 所属场次已发布报告、未删除 */
function listPublicHighlights() {
  return db.all(
    `SELECT h.id, h.text, h.direction, h.delivery_id, d.title AS delivery_title, d.start_at
     FROM feedback_highlights h
     JOIN surveys s ON s.id = h.survey_id
     JOIN deliveries d ON d.id = h.delivery_id
     WHERE h.is_public = 1 AND h.direction = 'pos' AND d.publish_report = 1 AND d.deleted_at IS NULL
     ORDER BY h.sort_order, h.id`
  );
}

module.exports = {
  feedbackPage,
  importPage,
  importSurvey,
  reportView,
  screenView,
  createHighlight,
  setHighlightPublic,
  setReportPublish,
  listPublicHighlights,
  recalcScores,
  SOURCE_LABELS,
};
