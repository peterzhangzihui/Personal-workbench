'use strict';

module.exports = {
  id: 'marketing',
  code: 'M07',
  name: '内容营销',
  version: '1.0.0',
  nav: { group: '内容', label: '内容营销', icon: 'megaphone', order: 80, href: '/app/marketing' },
  permissions: [
    "marketing.content.read",
    "marketing.content.write",
    "marketing.content.publish"
  ],
  dependsOn: ['system'],
  tables: ["content_items"],
  resourceTypes: [],
  fieldPolicies: [],
  defaultState: 'enabled',
};
