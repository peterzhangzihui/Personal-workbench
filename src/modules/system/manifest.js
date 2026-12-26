'use strict';

module.exports = {
  id: 'system',
  code: 'M11',
  name: '系统管理',
  version: '1.0.0',
  nav: { group: '系统', label: '系统管理', icon: 'settings', order: 110, href: '/admin/modules', also: ['/admin'] },
  permissions: [
    "system.user.manage",
    "system.role.manage",
    "system.module.manage",
    "system.share.manage",
    "system.audit.read",
    "system.backup.manage"
  ],
  dependsOn: ['system'],
  tables: ["module_states","audit_logs","users","roles","permissions","role_permissions","settings"],
  resourceTypes: [],
  fieldPolicies: [],
  defaultState: 'enabled',
};
