'use strict';
const db = require('../../db/connection');
const ui = require('../../core/ui');
const { audit } = require('../../core/audit');
const { scopeFilter } = require('../../core/scope');
const ai = require('../../core/ai');

const VISIBILITY = ['internal', 'public'];
const VISIBILITY_LABELS = { internal: '内部', public: '公开' };

function S(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 500);
}

function parseTags(raw) {
  const list = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[,，;；\s]+/);
  const out = [];
  for (const t of list) {
    const x = S(t, 20);
    if (x && !out.includes(x)) out.push(x);
    if (out.length >= 10) break;
  }
  return out;
}

function tagsOf(note) {
  const raw = note && note.tags_json;
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch (_e) {
    return parseTags(raw);
  }
}

/* -------------------- 权限判定 -------------------- */

function canWrite(ctx) {
  return !!(ctx && ctx.perms.has('knowledge.note.write'));
}
function canDelete(ctx) {
  return !!(ctx && ctx.perms.has('knowledge.note.delete'));
}
function isAssignedNote(ctx, noteId) {
  if (!ctx) return false;
  return !!db.get(
    "SELECT 1 AS x FROM assignments WHERE user_id = ? AND resource_type = 'note' AND resource_id = ?",
    ctx.user.id,
    String(noteId)
  );
}
function canView(ctx, n) {
  if (!ctx || !n) return false;
  if (ctx.isOwner) return true;
  if (n.visibility !== 'internal') return false;
  if (ctx.roles.includes('ops')) return true;
  if (ctx.roles.includes('editor')) return n.created_by === ctx.user.id || isAssignedNote(ctx, n.id);
  return false;
}
function canEdit(ctx, n) {
  if (!ctx || !n || !canWrite(ctx)) return false;
  if (ctx.isOwner) return true;
  if (ctx.roles.includes('editor')) return n.created_by === ctx.user.id || isAssignedNote(ctx, n.id);
  return false;
}

/* -------------------- 检索 -------------------- */

function ftsIds(q) {
  try {
    const rows = db.all('SELECT rowid FROM notes_fts WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts) LIMIT 200', '"' + q.replace(/"/g, '""') + '"');
    return rows.map((r) => Number(r.rowid));
  } catch (_err) {
    return null;
  }
}

function excerpt(text, q, radius) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const r = radius || 56;
  if (!s) return '';
  if (!q) return s.length > r * 2 ? s.slice(0, r * 2) + '…' : s;
  const idx = s.toLowerCase().indexOf(String(q).toLowerCase());
  if (idx < 0) return s.length > r * 2 ? s.slice(0, r * 2) + '…' : s;
  const start = Math.max(0, idx - r);
  const end = Math.min(s.length, idx + String(q).length + r);
  return (start > 0 ? '…' : '') + s.slice(start, end) + (end < s.length ? '…' : '');
}

/* -------------------- 列表页 -------------------- */

function knowledgePage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const category = S(o.category, 40);
  const visibility = VISIBILITY.includes(String(o.visibility || '')) ? String(o.visibility) : '';
  const tag = S(o.tag, 20);
  const sc = scopeFilter(ctx, 'note', 'n');

  const scopeRows = db.all(
    `SELECT n.id, n.category, n.tags_json FROM notes n WHERE n.deleted_at IS NULL AND ${sc.sql}`,
    ...sc.params
  );
  const categories = [...new Set(scopeRows.map((r) => r.category).filter(Boolean))].sort();
  const tagSet = new Set();
  for (const r of scopeRows) for (const t of tagsOf(r)) tagSet.add(t);
  const tags = [...tagSet].sort();

  const where = ['n.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (category) {
    where.push('n.category = ?');
    params.push(category);
  }
  if (visibility) {
    where.push('n.visibility = ?');
    params.push(visibility);
  }

  let usedFts = false;
  let notes = [];
  if (q) {
    const like = () => {
      const lp = ui.likeParam(q);
      return db.all(
        `SELECT n.* FROM notes n WHERE ${where.join(' AND ')} AND (n.title LIKE ? ESCAPE '\\' OR n.body_md LIKE ? ESCAPE '\\' OR n.category LIKE ? ESCAPE '\\' OR n.tags_json LIKE ? ESCAPE '\\') ORDER BY n.updated_at DESC, n.id DESC`,
        ...params,
        lp, lp, lp, lp
      );
    };
    if ([...q].length >= 3) {
      const ids = ftsIds(q);
      if (ids && ids.length) {
        usedFts = true;
        const ph = ids.map(() => '?').join(',');
        const rows = db.all(`SELECT n.* FROM notes n WHERE n.id IN (${ph}) AND ${where.join(' AND ')}`, ...ids, ...params);
        const order = new Map(ids.map((id, i) => [id, i]));
        notes = rows.sort((a, b) => order.get(a.id) - order.get(b.id));
      } else {
        notes = like();
      }
    } else {
      notes = like();
    }
  } else {
    notes = db.all(
      `SELECT n.* FROM notes n WHERE ${where.join(' AND ')} ORDER BY n.updated_at DESC, n.id DESC`,
      ...params
    );
  }
  if (tag) notes = notes.filter((n) => tagsOf(n).includes(tag));

  const rows = notes.map((n) => {
    const tagsArr = tagsOf(n);
    const body = String(n.body_md || '');
    const editable = canEdit(ctx, n);
    const detail = {
      title: n.title,
      subtitle: [n.category || '笔记', VISIBILITY_LABELS[n.visibility] || n.visibility].join(' · '),
      fields: [
        ['分类', n.category || '—'],
        ['可见性', VISIBILITY_LABELS[n.visibility] || n.visibility],
        ['标签', tagsArr.join('、') || '—'],
        ['更新时间', ui.fmtDate(n.updated_at || n.created_at)],
      ],
      sections: [],
    };
    if (q) detail.sections.push({ title: '命中摘要', lines: [excerpt(body || n.title, q) || '（无摘要）'] });
    detail.sections.push({ title: '正文预览', lines: body ? body.split('\n').slice(0, 60) : ['（空）'] });
    return {
      id: 'note-' + n.id,
      href: '/app/knowledge/notes/' + n.id,
      editable,
      cells: [
        n.title,
        n.category || '—',
        { text: VISIBILITY_LABELS[n.visibility] || n.visibility, kind: n.visibility === 'public' ? 'ok' : 'muted' },
        tagsArr.join('、') || '—',
        ui.fmtDate(n.updated_at || n.created_at),
        editable ? '编辑' : '查看',
      ],
      detail,
    };
  });

  const tabs = [{ label: '笔记', href: '/app/knowledge', active: true }];
  const aiVisible = ctx.isOwner || canWrite(ctx);
  const aiConfigured = ai.isConfigured();
  if (aiVisible) {
    tabs.push({ label: aiConfigured ? 'AI 助手' : 'AI 助手（未配置）', href: '/app/knowledge/ai', active: false });
  }
  const filtered = !!(q || category || visibility || tag);
  return {
    title: '知识库',
    moduleCode: 'M09',
    headerIcon: 'note',
    subtitle: '方法论、模板、复盘与常见问答；支持全文检索（FTS5 trigram：≥3 字走索引按相关度排序，1–2 字回退模糊匹配）',
    tabs,
    aiUnconfigured: aiVisible && !aiConfigured,
    canWrite: canWrite(ctx),
    search: {
      action: '/app/knowledge',
      q,
      category,
      visibility,
      tag,
      categories,
      tags,
      visibilityOptions: VISIBILITY.map((v) => ({ value: v, label: VISIBILITY_LABELS[v] })),
      resetHref: '/app/knowledge',
      modeText: q ? (usedFts ? '全文索引（相关度排序）' : '模糊匹配（短词 / 分类 / 标签回退）') : '',
    },
    columns: ['标题', '分类', '可见性', '标签', '更新时间', '操作'],
    rows,
    total: rows.length,
    empty: {
      title: filtered ? '没有符合条件的笔记' : '还没有笔记',
      hint: filtered ? '换个关键词，或清空筛选再试。' : '把复盘、模板和学员常问的问题先记下来，后续可以全文检索，也能作为 AI 助手的素材。',
      filtered,
    },
  };
}

/* -------------------- 单篇笔记页（查看 / 编辑 / 新建） -------------------- */

function findNote(id) {
  return db.get('SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL', id);
}

function listAssigneesOf(noteId) {
  return db
    .all(
      `SELECT a.id, a.user_id, u.name FROM assignments a JOIN users u ON u.id = a.user_id
       WHERE a.resource_type = 'note' AND a.resource_id = ? ORDER BY a.id`,
      String(noteId)
    )
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name }));
}

function assignableUsers(noteId) {
  const assigned = new Set(listAssigneesOf(noteId).map((a) => a.userId));
  return db
    .all("SELECT id, name, email FROM users WHERE deleted_at IS NULL AND is_owner = 0 AND status = 'active' ORDER BY id")
    .filter((u) => !assigned.has(u.id))
    .map((u) => ({ value: String(u.id), label: u.name + '（' + u.email + '）' }));
}

function noteEditorModel(ctx, id) {
  if (!id) {
    return {
      id: null,
      isNew: true,
      title: '新建笔记',
      pageTitle: '新建笔记',
      pageSubtitle: '支持纯文本与简单分行；保存后立即可以全文检索，也能作为 AI 助手的检索素材',
      titleText: '',
      category: '',
      tagsText: '',
      visibility: 'internal',
      body_md: '',
      creatorName: '',
      updatedText: '',
      editable: true,
      canDelete: false,
      assignees: [],
      canAssign: false,
      assignableUsers: [],
    };
  }
  const n = findNote(id);
  if (!n) return null;
  const creator = n.created_by ? db.get('SELECT name FROM users WHERE id = ?', n.created_by) : null;
  const editable = canEdit(ctx, n);
  return {
    id: n.id,
    isNew: false,
    title: n.title,
    pageTitle: n.title,
    pageSubtitle: [n.category || '笔记', VISIBILITY_LABELS[n.visibility] || n.visibility, '更新于 ' + ui.fmtDate(n.updated_at || n.created_at)].join(' · '),
    titleText: n.title,
    category: n.category || '',
    tagsText: tagsOf(n).join('、'),
    visibility: n.visibility,
    body_md: n.body_md || '',
    creatorName: creator ? creator.name : '—',
    updatedText: ui.fmtDate(n.updated_at || n.created_at),
    editable,
    canDelete: canDelete(ctx),
    assignees: listAssigneesOf(n.id),
    canAssign: !!ctx.isOwner,
    assignableUsers: ctx.isOwner ? assignableUsers(n.id) : [],
  };
}

/* -------------------- 写操作 -------------------- */

function normalizeNoteInput(body) {
  const title = S(body.title, 160);
  if (!title) return { ok: false, msg: '笔记标题不能为空' };
  const visibility = VISIBILITY.includes(String(body.visibility || '')) ? String(body.visibility) : 'internal';
  return {
    ok: true,
    title,
    category: S(body.category, 40) || null,
    tags: parseTags(body.tags || body.tags_text),
    visibility,
    body_md: S(body.body_md, 20000),
  };
}

function createNote(ctx, body, ip) {
  if (!canWrite(ctx)) return { ok: false, code: 403, msg: '当前账号没有新建笔记的权限' };
  const v = normalizeNoteInput(body);
  if (!v.ok) return { ok: false, code: 400, msg: v.msg };
  const now = new Date().toISOString();
  const res = db.run(
    'INSERT INTO notes(title, body_md, category, tags_json, visibility, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    v.title, v.body_md, v.category, JSON.stringify(v.tags), v.visibility, ctx.user.id, now, now
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'note.create', 'note', id, null, { title: v.title, category: v.category, visibility: v.visibility, tags: v.tags }, ip);
  return { ok: true, id, msg: '已新建笔记「' + v.title + '」' };
}

function updateNote(ctx, id, body, ip) {
  if (!canWrite(ctx)) return { ok: false, code: 403, msg: '当前账号只能查看笔记，不能编辑' };
  const n = findNote(id);
  if (!n) return { ok: false, code: 404, msg: '笔记不存在或已删除' };
  if (!canEdit(ctx, n)) return { ok: false, code: 403, msg: '只能修改自己创建或被指派的笔记' };
  const v = normalizeNoteInput(body);
  if (!v.ok) return { ok: false, code: 400, msg: v.msg };
  db.run(
    'UPDATE notes SET title = ?, body_md = ?, category = ?, tags_json = ?, visibility = ?, updated_at = ? WHERE id = ?',
    v.title, v.body_md, v.category, JSON.stringify(v.tags), v.visibility, new Date().toISOString(), id
  );
  audit(
    ctx, 'note.update', 'note', id,
    { title: n.title, category: n.category, visibility: n.visibility, tags: tagsOf(n) },
    { title: v.title, category: v.category, visibility: v.visibility, tags: v.tags },
    ip
  );
  return { ok: true, id, msg: '笔记「' + v.title + '」已保存' };
}

function deleteNote(ctx, id, ip) {
  if (!canDelete(ctx)) return { ok: false, code: 403, msg: '当前账号没有删除笔记的权限' };
  const n = findNote(id);
  if (!n) return { ok: false, code: 404, msg: '笔记不存在或已删除' };
  const now = new Date().toISOString();
  db.run('UPDATE notes SET deleted_at = ? WHERE id = ?', now, id);
  audit(ctx, 'note.delete', 'note', id, { title: n.title, visibility: n.visibility }, { deleted_at: now }, ip);
  return { ok: true, msg: '笔记「' + n.title + '」已删除' };
}

module.exports = {
  knowledgePage,
  noteEditorModel,
  findNote,
  canView,
  canEdit,
  canWrite,
  canDelete,
  createNote,
  updateNote,
  deleteNote,
  tagsOf,
  excerpt,
  VISIBILITY_LABELS,
};
