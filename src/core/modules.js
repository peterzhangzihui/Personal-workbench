'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, loadEnv } = require('./env');

loadEnv();

const REQUIRED = ['id', 'code', 'name', 'version', 'nav', 'permissions', 'dependsOn', 'tables', 'resourceTypes', 'fieldPolicies', 'defaultState'];
const VALID_STATES = new Set(['enabled', 'hidden', 'disabled']);
const GROUP_ORDER = ['总览', '经营', '内容', '沉淀', '系统'];

let registry = null;

function validate(manifest, dirName) {
  for (const key of REQUIRED) {
    if (manifest[key] === undefined) {
      throw new Error(`模块 manifest 缺少字段 "${key}"：src/modules/${dirName}/manifest.js`);
    }
  }
  if (manifest.id !== dirName) {
    throw new Error(`模块目录名与 manifest.id 不一致：src/modules/${dirName}（id=${manifest.id}）`);
  }
  if (!manifest.nav || !manifest.nav.href || !manifest.nav.label || !manifest.nav.group) {
    throw new Error(`模块 nav 需要 href / label / group：src/modules/${dirName}/manifest.js`);
  }
  if (!VALID_STATES.has(manifest.defaultState)) {
    throw new Error(`模块 defaultState 非法：src/modules/${dirName}/manifest.js`);
  }
}

function load() {
  if (registry) return registry;
  const dir = path.join(ROOT, 'src', 'modules');
  const list = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name, 'manifest.js');
    if (!fs.existsSync(file)) continue;
    delete require.cache[require.resolve(file)];
    const manifest = require(file);
    validate(manifest, name);
    manifest._dir = path.join(dir, name);
    list.push(manifest);
  }
  list.sort((a, b) => (a.nav.order || 999) - (b.nav.order || 999));
  registry = list;
  return list;
}

function byId(id) {
  return load().find((m) => m.id === id) || null;
}

function stateOf(moduleId, ctx) {
  const fromDb = ctx && ctx.moduleStates ? ctx.moduleStates[moduleId] : null;
  if (fromDb) return fromDb;
  const m = byId(moduleId);
  return m ? m.defaultState : 'enabled';
}

function isVisible(moduleId, ctx) {
  if (!ctx) return false;
  const state = stateOf(moduleId, ctx);
  if (state === 'disabled') return false;
  if (state === 'hidden' && !ctx.isOwner) return false;
  return true;
}

function hasModulePerm(manifest, ctx) {
  if (!ctx) return false;
  return manifest.permissions.some((code) => ctx.perms.has(code));
}

function canAccess(manifest, ctx) {
  return isVisible(manifest.id, ctx) && hasModulePerm(manifest, ctx);
}

function gate(moduleId) {
  return (req, res, next) => {
    const manifest = byId(moduleId);
    if (!manifest) {
      return res.status(404).render('errors/404', { title: '页面不存在', message: '模块不存在。', backHref: '/app' });
    }
    const state = stateOf(moduleId, req.ctx);
    if (state === 'disabled') {
      return res.status(404).render('errors/404', {
        title: '模块已下线',
        message: '这个模块当前已下线，数据保留，主理人可在系统管理中重新启用。',
        backHref: '/app',
      });
    }
    if (state === 'hidden' && !(req.ctx && req.ctx.isOwner)) {
      return res.status(403).render('errors/403', {
        title: '无权限访问',
        message: '这个模块当前仅主理人可见。',
        backHref: '/app',
      });
    }
    next();
  };
}

function pathMatches(m, pathname) {
  const href = m.nav && m.nav.href;
  if (!href) return false;
  if (href === '/app' || href === '/admin') return pathname === href;
  // nav.also：模块拥有、但不在导航 href 前缀下的附加路由（如 /admin/data 归系统管理，/app/deliveries/:id/report 归反馈与效果）
  const prefixes = [href].concat(Array.isArray(m.nav.also) ? m.nav.also : []);
  return prefixes.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

/** 当前路径所属模块（用于页面头部「模块编号 + 模块名」徽标，与左侧导航高亮同一套匹配规则） */
function activeModule(ctx, currentPath) {
  if (!ctx) return null;
  const pathname = String(currentPath || '').split('?')[0];
  const list = load();
  const match = list.find((m) => pathMatches(m, pathname));
  if (!match || !canAccess(match, ctx)) return null;
  return { id: match.id, code: match.code, name: match.name, icon: match.nav.icon, href: match.nav.href };
}

function getNav(ctx, currentPath) {
  if (!ctx) return [];
  const pathname = String(currentPath || '').split('?')[0];
  const groups = new Map();
  for (const name of GROUP_ORDER) groups.set(name, []);
  for (const m of load()) {
    if (!m.nav || !m.nav.href) continue;
    if (!canAccess(m, ctx)) continue;
    const href = m.nav.href;
    const active = pathMatches(m, pathname);
    const group = groups.has(m.nav.group) ? m.nav.group : '其他';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({
      id: m.id,
      code: m.code,
      label: m.nav.label,
      href,
      icon: m.nav.icon,
      active,
    });
  }
  const result = [];
  for (const [name, items] of groups) {
    if (items.length) result.push({ name, items });
  }
  return result;
}

module.exports = { load, byId, stateOf, isVisible, canAccess, gate, getNav, activeModule, GROUP_ORDER, VALID_STATES };
