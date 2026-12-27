'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');
const ai = require('../../core/ai');
const { audit } = require('../../core/audit');
const { scopeFilter } = require('../../core/scope');

const KIND_LABELS = { outline_draft: '课纲初稿', report_summary: '复盘摘要', qa: '问答' };
const LEVELS = ['frontline', 'middle', 'exec'];
const SYSTEM_PROMPT =
  '你是 AI 培训讲师的写作助手。只能基于下方【素材片段】和任务信息作答；素材不足时请明确说明，不要编造未提供的数据、客户名称或任何个人信息。输出使用简体中文，结构清晰、可直接修改。';

function S(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 500);
}

/* -------------------- 检索（只来自白名单表：courses / course_versions / cases / feedback_highlights / notes） -------------------- */

function tokenize(q) {
  const s = String(q || '').trim();
  if (!s) return [];
  const terms = new Set();
  for (const part of s.split(/[\s,，。；;、？?！!（）()"'“”]+/)) {
    const t = part.trim().toLowerCase();
    if (t) terms.add(t);
  }
  if (!terms.size) terms.add(s.toLowerCase());
  return [...terms];
}

function scoreText(text, terms) {
  const low = String(text || '').toLowerCase();
  let score = 0;
  for (const t of terms) {
    let idx = low.indexOf(t);
    while (idx >= 0) {
      score += 1;
      idx = low.indexOf(t, idx + t.length);
    }
  }
  return score;
}

/** 白名单语料：只读 课程（含当前课纲）、案例、学员反馈摘选、笔记（按当前用户范围）。不触碰 users / contacts / clients / leads / inquiries 等表。 */
function buildCorpus(ctx) {
  const items = [];
  const courses = db.all('SELECT id, title, summary FROM courses WHERE deleted_at IS NULL ORDER BY id');
  for (const c of courses) {
    const v = db.get('SELECT outline_md FROM course_versions WHERE course_id = ? ORDER BY is_current DESC, id DESC LIMIT 1', c.id);
    const text = [c.title, c.summary || '', v && v.outline_md ? String(v.outline_md) : ''].filter(Boolean).join('\n').slice(0, 1800);
    items.push({ type: '课程', id: c.id, title: c.title, text });
  }
  const cases = db.all('SELECT id, title, industry, challenge_md, approach_md FROM cases WHERE deleted_at IS NULL ORDER BY id');
  for (const k of cases) {
    const text = [k.title, k.industry || '', k.challenge_md || '', k.approach_md || ''].filter(Boolean).join('\n').slice(0, 1800);
    items.push({ type: '案例', id: k.id, title: k.title, text });
  }
  const highlights = db.all('SELECT id, delivery_id, text, direction FROM feedback_highlights ORDER BY id');
  for (const h of highlights) {
    items.push({ type: '学员反馈', id: h.id, title: '场次 #' + h.delivery_id + ' 反馈摘选', text: String(h.text || '') });
  }
  let notes = [];
  if (ctx && ctx.isOwner) {
    notes = db.all('SELECT id, title, body_md FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC');
  } else if (ctx) {
    const sc = scopeFilter(ctx, 'note', 'n');
    notes = db.all(
      `SELECT n.id, n.title, n.body_md FROM notes n WHERE n.deleted_at IS NULL AND ${sc.sql} ORDER BY n.updated_at DESC, n.id DESC`,
      ...sc.params
    );
  }
  for (const n of notes) {
    items.push({ type: '笔记', id: n.id, title: n.title, text: [n.title, String(n.body_md || '')].join('\n').slice(0, 1800) });
  }
  return items;
}

/** 按关键词 + 词频取 top（默认 8）片段 */
function retrieve(ctx, query, limit) {
  const max = limit || 8;
  const terms = tokenize(query);
  const items = buildCorpus(ctx);
  if (!terms.length) return [];
  const scored = items
    .map((it) => ({ it, score: scoreText(it.title + '\n' + it.text, terms) }))
    .filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score || a.it.id - b.it.id);
  return scored.slice(0, max).map((x, i) => ({
    ref: i + 1,
    type: x.it.type,
    id: x.it.id,
    title: x.it.title,
    score: x.score,
    snippet: x.it.text.replace(/\s+/g, ' ').slice(0, 360),
  }));
}

function formatSnippets(snippets) {
  if (!snippets.length) return '（没有检索到相关素材片段）';
  return snippets.map((s) => `[片段${s.ref}]（${s.type}《${s.title}》）\n${s.snippet}`).join('\n\n');
}

function requireReady(ctx) {
  if (!ai.isConfigured()) {
    return { ok: false, code: 400, msg: '未配置 AI 助手：请在 .env 设置 AI_BASE_URL / AI_API_KEY / AI_MODEL 后重启服务' };
  }
  if (!ctx.perms.has('knowledge.note.write')) {
    return { ok: false, code: 403, msg: '当前账号没有使用 AI 助手的权限' };
  }
  return { ok: true };
}

/* -------------------- 三个动作 -------------------- */

function uniqueAiVersionNo(courseId) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const base = 'AI-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  let no = base;
  let n = 2;
  while (db.get('SELECT 1 AS x FROM course_versions WHERE course_id = ? AND version_no = ?', courseId, no)) {
    no = base + '-' + n;
    n += 1;
  }
  return no;
}

async function runOutline(ctx, body, ip) {
  const ready = requireReady(ctx);
  if (!ready.ok) return ready;
  const course = db.get('SELECT * FROM courses WHERE id = ? AND deleted_at IS NULL', Number(body.course_id) || 0);
  if (!course) return { ok: false, code: 400, msg: '请选择一门已有课程' };
  const topic = S(body.topic, 200);
  if (!topic) return { ok: false, code: 400, msg: '请填写课纲主题方向' };
  const level = LEVELS.includes(String(body.level || '')) ? String(body.level) : 'middle';
  const duration = Number(body.duration_min);
  if (!Number.isFinite(duration) || duration < 30 || duration > 10000) {
    return { ok: false, code: 400, msg: '课时需为 30–10000 分钟之间的数字' };
  }
  const levelText = ui.levelLabel(level);
  const snippets = retrieve(ctx, [course.title, topic, levelText].join(' '), 8);
  const userMsg = [
    '【素材片段】',
    formatSnippets(snippets),
    '',
    '【任务】',
    `为课程《${course.title}》撰写一份课纲初稿。`,
    `目标学员：${levelText}；课时：${duration} 分钟；主题方向：${topic}`,
    '要求：按「一、二、三」分模块并给要点；每个模块留 1 条互动 / 演练建议；只输出课纲正文（纯文本或简单 Markdown）。',
  ].join('\n');
  const inputSummary = `课纲初稿｜课程《${course.title}》｜${levelText}｜${duration} 分钟｜主题：${topic}`;
  let out;
  try {
    out = await ai.chat([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMsg },
    ]);
  } catch (err) {
    return { ok: false, code: 400, msg: err.message || 'AI 调用失败，请稍后重试' };
  }
  const now = new Date().toISOString();
  let versionId = 0;
  let runId = 0;
  let versionNo = '';
  db.tx(() => {
    versionNo = uniqueAiVersionNo(course.id);
    const vres = db.run(
      `INSERT INTO course_versions(course_id, version_no, outline_md, highlights, change_note, publish_state, is_current, created_by, created_at)
       VALUES (?,?,?,?,?, 'draft', 0, ?, ?)`,
      course.id,
      versionNo,
      String(out.content).slice(0, 20000),
      null,
      'AI 生成草稿，需人工确认',
      ctx.user.id,
      now
    );
    versionId = Number(vres.lastInsertRowid);
    const rres = db.run(
      'INSERT INTO ai_runs(kind, input_text, output_text, model, created_by, created_at) VALUES (?,?,?,?,?,?)',
      'outline_draft',
      inputSummary,
      String(out.content).slice(0, 20000),
      out.model,
      ctx.user.id,
      now
    );
    runId = Number(rres.lastInsertRowid);
  });
  audit(
    ctx, 'ai.outline_draft', 'ai_run', runId, null,
    { kind: 'outline_draft', model: out.model, course_id: course.id, version_id: versionId, version_no: versionNo, publish_state: 'draft' },
    ip
  );
  return {
    ok: true,
    runId,
    versionId,
    versionNo,
    msg: `已生成课纲初稿，并保存为课程《${course.title}》的草稿版本 ${versionNo}（AI 草稿，需人工确认后再发布）`,
  };
}

async function runSummary(ctx, body, ip) {
  const ready = requireReady(ctx);
  if (!ready.ok) return ready;
  const deliveryId = Number(body.delivery_id) || 0;
  const sc = scopeFilter(ctx, 'delivery', 'd');
  const delivery = db.get(
    `SELECT d.*, c.title AS course_title FROM deliveries d LEFT JOIN courses c ON c.id = d.course_id
     WHERE d.id = ? AND d.deleted_at IS NULL AND ${sc.sql}`,
    ...(ctx.isOwner ? [deliveryId] : [deliveryId, ...sc.params])
  );
  if (!delivery) return { ok: false, code: 400, msg: '请选择一场可见的交付场次' };
  const extra = S(body.notes, 1000);
  const snippets = retrieve(ctx, [delivery.title, delivery.course_title || '', extra].join(' '), 8);
  const userMsg = [
    '【素材片段】',
    formatSnippets(snippets),
    '',
    '【任务】',
    `为场次「${delivery.title}」（课程：${delivery.course_title || '—'}，日期：${ui.fmtDate(delivery.start_at)}，城市：${delivery.city || '—'}，学员层级：${ui.levelLabel(delivery.audience_level)}，人数：${delivery.headcount || '—'}）撰写一份复盘摘要草稿。`,
    extra ? `补充要点：${extra}` : '补充要点：（无）',
    '要求：分「交付概况 / 学员反馈亮点 / 待改进项 / 复购与下一步建议」四段，每段 2–4 条，客观克制、不编造数据。',
  ].join('\n');
  const inputSummary = `复盘摘要｜场次「${delivery.title}」${extra ? '｜补充：' + extra : ''}`;
  let out;
  try {
    out = await ai.chat([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMsg },
    ]);
  } catch (err) {
    return { ok: false, code: 400, msg: err.message || 'AI 调用失败，请稍后重试' };
  }
  const now = new Date().toISOString();
  const rres = db.run(
    'INSERT INTO ai_runs(kind, input_text, output_text, model, created_by, created_at) VALUES (?,?,?,?,?,?)',
    'report_summary',
    inputSummary,
    String(out.content).slice(0, 20000),
    out.model,
    ctx.user.id,
    now
  );
  const runId = Number(rres.lastInsertRowid);
  audit(ctx, 'ai.report_summary', 'ai_run', runId, null, { kind: 'report_summary', model: out.model, delivery_id: delivery.id }, ip);
  return { ok: true, runId, msg: '已生成复盘摘要草稿（结果见下方最近生成，不自动写入场次复盘字段）' };
}

async function runQa(ctx, body, ip) {
  const ready = requireReady(ctx);
  if (!ready.ok) return ready;
  const question = S(body.question, 500);
  if (!question) return { ok: false, code: 400, msg: '请填写要问的问题' };
  const snippets = retrieve(ctx, question, 8);
  const userMsg = [
    '【素材片段】',
    formatSnippets(snippets),
    '',
    '【问题】',
    question,
    '',
    '要求：只根据以上素材回答；如果素材不足以回答，请直接说明「现有资料里没有找到相关内容」，不要编造；回答末尾列出引用的片段编号。',
  ].join('\n');
  let out;
  try {
    out = await ai.chat([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMsg },
    ]);
  } catch (err) {
    return { ok: false, code: 400, msg: err.message || 'AI 调用失败，请稍后重试' };
  }
  const citeText = snippets.length
    ? snippets.map((s) => `[${s.ref}] ${s.type}《${s.title}》`).join('\n')
    : '（没有检索到匹配素材，回答仅供参考）';
  const finalOutput = String(out.content).slice(0, 19000) + '\n\n—— 参考来源 ——\n' + citeText;
  const now = new Date().toISOString();
  const rres = db.run(
    'INSERT INTO ai_runs(kind, input_text, output_text, model, created_by, created_at) VALUES (?,?,?,?,?,?)',
    'qa',
    question,
    finalOutput.slice(0, 20000),
    out.model,
    ctx.user.id,
    now
  );
  const runId = Number(rres.lastInsertRowid);
  audit(ctx, 'ai.qa', 'ai_run', runId, null, { kind: 'qa', model: out.model, snippet_count: snippets.length }, ip);
  return { ok: true, runId, msg: '已回答（引用 ' + snippets.length + ' 条素材，结果见下方最近生成）' };
}

/* -------------------- 页面 -------------------- */

function aiPage(ctx, opts) {
  const configured = ai.isConfigured();
  const tabs = [
    { label: '笔记', href: '/app/knowledge', active: false },
    { label: configured ? 'AI 助手' : 'AI 助手（未配置）', href: '/app/knowledge/ai', active: true },
  ];
  const base = {
    title: 'AI 助手',
    moduleCode: 'M09',
    headerIcon: 'note',
    subtitle: '基于自有资产（课程 / 案例 / 学员反馈摘选 / 笔记）检索并起草；每次调用写入 ai_runs，产出只进草稿，需人工确认',
    tabs,
    configured,
    canUse: ctx.perms.has('knowledge.note.write'),
    runs: [],
    courses: [],
    deliveries: [],
    levels: LEVELS.map((v) => ({ value: v, label: ui.levelLabel(v) })),
  };
  if (!configured) return base;

  const courseScope = scopeFilter(ctx, 'course', 'k');
  const courses = db.all(
    `SELECT k.id, k.title FROM courses k WHERE k.deleted_at IS NULL AND ${courseScope.sql} ORDER BY k.id`,
    ...courseScope.params
  );
  const deliveryScope = scopeFilter(ctx, 'delivery', 'd');
  const deliveries = db.all(
    `SELECT d.id, d.title, d.start_at FROM deliveries d WHERE d.deleted_at IS NULL AND ${deliveryScope.sql} ORDER BY d.start_at DESC, d.id DESC`,
    ...deliveryScope.params
  );
  const runRows = ctx.isOwner
    ? db.all(
        `SELECT a.*, u.name AS user_name FROM ai_runs a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.id DESC LIMIT 10`
      )
    : db.all(
        `SELECT a.*, u.name AS user_name FROM ai_runs a LEFT JOIN users u ON u.id = a.created_by WHERE a.created_by = ? ORDER BY a.id DESC LIMIT 10`,
        ctx.user.id
      );
  base.courses = courses.map((c) => ({ value: String(c.id), label: c.title }));
  base.deliveries = deliveries.map((d) => ({ value: String(d.id), label: d.title + '（' + ui.fmtDate(d.start_at) + '）' }));
  base.runs = runRows.map((r) => ({
    id: r.id,
    kindLabel: KIND_LABELS[r.kind] || r.kind,
    kind: r.kind,
    model: r.model || '—',
    userName: r.user_name || '—',
    createdText: ui.fmtDateTime(r.created_at),
    inputText: r.input_text || '',
    outputText: r.output_text || '',
  }));
  return base;
}

module.exports = { aiPage, runOutline, runSummary, runQa, retrieve, buildCorpus, formatSnippets, KIND_LABELS };
