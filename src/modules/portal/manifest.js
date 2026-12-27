'use strict';

module.exports = {
  id: 'portal',
  code: 'M10',
  name: '对外门户',
  version: '1.0.0',
  nav: { group: '内容', label: '对外门户（配置）', icon: 'globe', order: 90, href: '/app/portal' },
  permissions: [
    "portal.page.read",
    "portal.page.write",
    "portal.page.publish",
    "portal.inquiry.read"
  ],
  dependsOn: ['system'],
  tables: ["portal_sections","inquiries"],
  resourceTypes: [],
  fieldPolicies: [
    { type: 'inquiry', mask: [
      { field: 'phone', mode: 'phone', unlessRole: 'owner' },
      { field: 'email', mode: 'email', unlessRole: 'owner' },
    ] },
  ],
  defaultState: 'enabled',
};
