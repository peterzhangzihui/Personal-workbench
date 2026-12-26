'use strict';

module.exports = {
  id: 'dashboard',
  code: 'M01',
  name: '驾驶舱',
  version: '1.0.0',
  nav: { group: '总览', label: '驾驶舱', icon: 'dashboard', order: 10, href: '/app' },
  permissions: [
    "dashboard.view"
  ],
  dependsOn: [],
  tables: [],
  resourceTypes: [],
  fieldPolicies: [],
  defaultState: 'enabled',
};
