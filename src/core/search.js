'use strict';
const db = require('../db/connection');
const modules = require('./modules');
const { scopeFilter } = require('./scope');
const ui = require('./ui');

function allowed(ctx, moduleId, perm) {
  const m = modules.byId(moduleId);
  return !!(m && modules.canAccess(m, ctx) && ctx.perms.has(perm));
}

/** 全局搜索：按模块可见性 + 权限点 + 数据范围裁剪后再匹配（docs/05 §七），每组最多 5 条 */
function search(ctx, keyword) {
  const kw = String(keyword || '').trim().slice(0, 60);
  if (!kw || !ctx) return [];
  const lp = ui.likeParam(kw);
  const enc = encodeURIComponent;
  const groups = [];
  const add = (key, type, viewAll, items) => {
    if (items.length) groups.push({ key, type, viewAll, items });
  };

  if (allowed(ctx, 'crm', 'crm.client.read')) {
    const sc = scopeFilter(ctx, 'client', 'c');
    const rows = db.all(
      `SELECT c.id, c.name, c.industry FROM clients c WHERE c.deleted_at IS NULL AND ${sc.sql}
       AND (c.name LIKE ? ESCAPE '\\' OR c.short_name LIKE ? ESCAPE '\\' OR c.industry LIKE ? ESCAPE '\\')
       ORDER BY c.id DESC LIMIT 5`,
      ...sc.params,
      lp,
      lp,
      lp
    );
    add('clients', '客户', '/app/crm?q=' + enc(kw), rows.map((r) => ({ title: r.name, sub: r.industry || '客户档案', href: '/app/crm?q=' + enc(r.name) })));
  }

  if (allowed(ctx, 'crm', 'crm.contact.read')) {
    const sc = scopeFilter(ctx, 'client', 'c');
    const own = ctx.isOwner;
    const rows = own
      ? db.all(
          `SELECT ct.id, ct.name, ct.title, c.name AS client_name FROM contacts ct JOIN clients c ON c.id = ct.client_id
           WHERE ct.deleted_at IS NULL AND c.deleted_at IS NULL AND ${sc.sql}
           AND (ct.name LIKE ? ESCAPE '\\' OR ct.title LIKE ? ESCAPE '\\' OR ct.phone LIKE ? ESCAPE '\\' OR ct.email LIKE ? ESCAPE '\\')
           ORDER BY ct.id DESC LIMIT 5`,
          ...sc.params,
          lp,
          lp,
          lp,
          lp
        )
      : db.all(
          `SELECT ct.id, ct.name, ct.title, c.name AS client_name FROM contacts ct JOIN clients c ON c.id = ct.client_id
           WHERE ct.deleted_at IS NULL AND c.deleted_at IS NULL AND ${sc.sql}
           AND (ct.name LIKE ? ESCAPE '\\' OR ct.title LIKE ? ESCAPE '\\')
           ORDER BY ct.id DESC LIMIT 5`,
          ...sc.params,
          lp,
          lp
        );
    add('contacts', '联系人', '/app/crm?q=' + enc(kw), rows.map((r) => ({
      title: r.name + (r.title ? ' · ' + r.title : ''),
      sub: r.client_name || '联系人',
      href: '/app/crm?q=' + enc(r.client_name || r.name),
    })));
  }

  if (allowed(ctx, 'crm', 'crm.lead.read')) {
    const sc = scopeFilter(ctx, 'lead', 'l');
    const rows = db.all(
      `SELECT l.id, l.title, l.code, l.stage FROM leads l WHERE l.deleted_at IS NULL AND ${sc.sql}
       AND (l.title LIKE ? ESCAPE '\\' OR l.code LIKE ? ESCAPE '\\') ORDER BY l.id DESC LIMIT 5`,
      ...sc.params,
      lp,
      lp
    );
    add('leads', '线索', '/app/crm/leads?q=' + enc(kw), rows.map((r) => ({
      title: r.title,
      sub: [r.code, ui.statusText(r.stage)].filter(Boolean).join(' · '),
      href: '/app/crm/leads?q=' + enc(r.title),
    })));
  }

  if (allowed(ctx, 'courses', 'courses.course.read')) {
    const sc = scopeFilter(ctx, 'course', 'k');
    const rows = db.all(
      `SELECT k.id, k.title, k.code, k.publish_state FROM courses k WHERE k.deleted_at IS NULL AND ${sc.sql}
       AND (k.title LIKE ? ESCAPE '\\' OR k.code LIKE ? ESCAPE '\\' OR k.subtitle LIKE ? ESCAPE '\\') ORDER BY k.sort_order, k.id LIMIT 5`,
      ...sc.params,
      lp,
      lp,
      lp
    );
    add('courses', '课程', '/app/courses?q=' + enc(kw), rows.map((r) => ({
      title: r.title,
      sub: [r.code, ui.statusText(r.publish_state)].filter(Boolean).join(' · '),
      href: '/app/courses?q=' + enc(r.title),
    })));
  }

  if (allowed(ctx, 'delivery', 'delivery.session.read')) {
    const sc = scopeFilter(ctx, 'delivery', 'd');
    const rows = db.all(
      `SELECT d.id, d.title, d.code, d.city, d.start_at FROM deliveries d WHERE d.deleted_at IS NULL AND ${sc.sql}
       AND (d.title LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\' OR d.city LIKE ? ESCAPE '\\') ORDER BY d.start_at DESC LIMIT 5`,
      ...sc.params,
      lp,
      lp,
      lp
    );
    add('deliveries', '场次', '/app/delivery?q=' + enc(kw), rows.map((r) => ({
      title: r.title,
      sub: [r.code, r.city, ui.fmtDate(r.start_at)].filter(Boolean).join(' · '),
      href: '/app/delivery?q=' + enc(r.title),
    })));
  }

  if (allowed(ctx, 'assets', 'assets.asset.read')) {
    const sc = scopeFilter(ctx, 'asset', 'a');
    const rows = db.all(
      `SELECT a.id, a.name, a.type, a.publish_state FROM assets a WHERE a.deleted_at IS NULL AND ${sc.sql}
       AND (a.name LIKE ? ESCAPE '\\' OR a.tags_json LIKE ? ESCAPE '\\') ORDER BY a.id DESC LIMIT 5`,
      ...sc.params,
      lp,
      lp
    );
    add('assets', '资产', '/app/assets?q=' + enc(kw), rows.map((r) => ({
      title: r.name,
      sub: [ui.statusText(r.type), ui.statusText(r.publish_state)].join(' · '),
      href: '/app/assets?q=' + enc(r.name),
    })));
  }

  if (allowed(ctx, 'knowledge', 'knowledge.note.read')) {
    const sc = scopeFilter(ctx, 'note', 'n');
    const rows = db.all(
      `SELECT n.id, n.title, n.category FROM notes n WHERE n.deleted_at IS NULL AND ${sc.sql}
       AND (n.title LIKE ? ESCAPE '\\' OR n.body_md LIKE ? ESCAPE '\\' OR n.category LIKE ? ESCAPE '\\') ORDER BY n.id DESC LIMIT 5`,
      ...sc.params,
      lp,
      lp,
      lp
    );
    add('notes', '笔记', '/app/knowledge?q=' + enc(kw), rows.map((r) => ({
      title: r.title,
      sub: r.category || '笔记',
      href: '/app/knowledge?q=' + enc(r.title),
    })));
  }

  return groups;
}

module.exports = { search };
