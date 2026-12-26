'use strict';
/**
 * 反馈问卷 CSV 解析（S2.2）。
 * 约定：首行是表头；评分类列的表头写成「题目[满分]」「题目（满分）」或「题目/满分」，如 整体满意度[5]、讲师授课[10]。
 * 可选保留列：external_id（或 答卷id / response_id）、提交时间（或 submitted_at）、评价 / 建议 / 意见 / 留言（自由文本）。
 * 10 分制 ÷2 折算为 5 分制；其它满分按 5/max 折算；每行一份答卷。
 */
const crypto = require('node:crypto');

const EXTERNAL_COLS = ['external_id', '答卷id', '提交答卷id', 'response_id'];
const TIME_COLS = ['提交时间', 'submitted_at', '提交答卷时间'];
const COMMENT_COLS = ['评价', '建议', '意见', '留言', '评语', '反馈', 'comment'];

function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => String(c || '').trim())).filter((r) => r.some((c) => c !== ''));
}

function parseScoreHeader(raw) {
  const h = String(raw || '').trim();
  let m = /^(.*?)\s*[\[［【(（]\s*(\d+(?:\.\d+)?)\s*分?\s*[\]］】)）]\s*$/.exec(h);
  if (!m) m = /^(.*?)\s*\/\s*(\d+(?:\.\d+)?)\s*分?\s*$/.exec(h);
  if (!m) return null;
  const title = m[1].trim();
  const max = Number(m[2]);
  if (!title || !Number.isFinite(max) || max < 2) return null;
  return { title, max };
}

function parseScoreValue(raw, max) {
  const s = String(raw == null ? '' : raw).trim().replace(/[分星\s]+$/g, '');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > max) return null;
  return n;
}

function round(n, digits) {
  const f = Math.pow(10, digits || 4);
  return Math.round(n * f) / f;
}

function normalizeScore(value, max) {
  if (max === 5) return round(value, 4);
  if (max === 10) return round(value / 2, 4);
  return round((value / max) * 5, 4);
}

function hashRow(cells) {
  return 'h:' + crypto.createHash('sha1').update(cells.join('\u0001')).digest('hex');
}

function parseImport(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { ok: false, error: '至少需要表头行和 1 行答卷数据' };
  const headers = rows[0];
  const questions = [];
  let externalCol = -1;
  let timeCol = -1;
  const commentCols = [];
  headers.forEach((h, idx) => {
    const low = h.toLowerCase();
    const q = parseScoreHeader(h);
    if (q) {
      questions.push({ qno: questions.length + 1, title: q.title, max: q.max, dimension: q.title, colIndex: idx, is_overall: 0 });
      return;
    }
    if (EXTERNAL_COLS.includes(low)) externalCol = idx;
    else if (TIME_COLS.includes(low)) timeCol = idx;
    else if (COMMENT_COLS.includes(low)) commentCols.push(idx);
  });
  if (!questions.length) {
    return {
      ok: false,
      error: '未识别到带分值的评分列：请把表头写成「整体满意度[5]」「讲师授课[5]」或「讲师/10」的形式',
    };
  }
  let overall = questions.find((q) => /整体满意|总体满意|满意度/.test(q.title));
  if (!overall) overall = questions.find((q) => /整体/.test(q.title));
  if (!overall) overall = questions[0];
  overall.is_overall = 1;

  const responses = [];
  const seen = new Set();
  let skipped = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const scores = {};
    const rawScores = {};
    for (const q of questions) {
      const v = parseScoreValue(row[q.colIndex], q.max);
      if (v === null) continue;
      scores[q.dimension] = normalizeScore(v, q.max);
      rawScores[q.dimension] = v;
    }
    if (!Object.keys(scores).length) {
      skipped += 1;
      continue;
    }
    const extRaw = externalCol >= 0 ? String(row[externalCol] || '').trim() : '';
    const key = (extRaw || hashRow(row)).slice(0, 120);
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    let comment = commentCols
      .map((i) => String(row[i] || '').trim())
      .filter(Boolean)
      .join('；');
    if (comment.length > 500) comment = comment.slice(0, 500);
    const submitted = timeCol >= 0 ? String(row[timeCol] || '').trim().slice(0, 40) || null : null;
    responses.push({ external_id: key, submitted_at: submitted, scores, raw_scores: rawScores, comment });
  }
  if (!responses.length) {
    return { ok: false, error: '没有解析到有效答卷（每行至少需要 1 个有效分值）' };
  }
  return {
    ok: true,
    questions: questions.map((q) => ({ qno: q.qno, title: q.title, max: q.max, dimension: q.dimension, is_overall: q.is_overall })),
    responses,
    converted: questions.some((q) => q.max !== 5),
    convertedTen: questions.some((q) => q.max === 10),
    skipped,
  };
}

module.exports = { parseCsv, parseScoreHeader, parseImport, normalizeScore, parseScoreValue };
