'use strict';

module.exports = {
  id: 'assets',
  code: 'M04',
  name: '资产库',
  version: '1.0.0',
  nav: { group: '内容', label: '资产库', icon: 'folder', order: 70, href: '/app/assets' },
  permissions: [
    "assets.asset.read",
    "assets.asset.write",
    "assets.asset.delete",
    "assets.asset.publish",
    "assets.asset.download",
    "assets.recycle.manage"
  ],
  dependsOn: ['system'],
  tables: ["assets","asset_links"],
  resourceTypes: ["asset"],
  fieldPolicies: [],
  defaultState: 'enabled',
};
