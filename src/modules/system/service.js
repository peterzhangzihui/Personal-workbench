'use strict';
const db = require('../../db/connection');
const modules = require('../../core/modules');

const STATE_LABELS = { enabled: '启用', hidden: '隐藏', disabled: '下线' };

const STATE_NOTES = {
  enabled: '按角色权限全员可见',
  hidden: '仅主理人可见；其他角色导航不显示，直达 URL 返回 403',
  disabled: '全员不可访问（含主理人，直达 URL 返回 404）；数据保留，可随时恢复',
};

function modulesAdminPage(ctx, opts) {
  const list = modules
    .load()
    .slice()
    .sort((a, b) => String(a.code).localeCompare(String(b.code)))
    .map((m) => {
    const state = modules.stateOf(m.id, ctx);
    return {
      id: m.id,
      code: m.code,
      name: m.name,
      version: m.version,
      group: m.nav.group,
      label: m.nav.label,
      href: m.nav.href,
      state,
      stateNote: STATE_NOTES[state] || '',
      permCount: m.permissions.length,
      tableCount: m.tables.length,
      dependsOn: (m.dependsOn || []).join('、') || '无',
    };
  });
  const audits = db
    .all(
      `SELECT a.*, u.name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.action = 'module.state.change' ORDER BY a.id DESC LIMIT 8`
    )
    .map((a) => {
      let from = {};
      let to = {};
      try { from = JSON.parse(a.before_json || '{}'); } catch (_e) { from = {}; }
      try { to = JSON.parse(a.after_json || '{}'); } catch (_e) { to = {}; }
      return {
        id: a.id,
        time: a.created_at,
        userName: a.user_name || '系统',
        resourceId: a.resource_id,
        fromLabel: STATE_LABELS[from.state] || from.state || '—',
        toLabel: STATE_LABELS[to.state] || to.state || '—',
      };
    });
  return {
    title: '系统管理 · 模块开关',
    moduleCode: 'M11',
    headerIcon: 'settings',
    subtitle: '启用 / 隐藏 / 下线三态开关：立即生效、数据保留、每次切换写入审计日志',
    modules: list,
    audits,
    stateLabels: STATE_LABELS,
    toast: opts && opts.toast ? String(opts.toast) : '',
  };
}

module.exports = { modulesAdminPage, STATE_LABELS };
