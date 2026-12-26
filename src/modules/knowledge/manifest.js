'use strict';

module.exports = {
  id: 'knowledge',
  code: 'M09',
  name: '知识库',
  version: '1.0.0',
  nav: { group: '沉淀', label: '知识库', icon: 'note', order: 100, href: '/app/knowledge' },
  permissions: [
    "knowledge.note.read",
    "knowledge.note.write",
    "knowledge.note.delete"
  ],
  dependsOn: ['system'],
  tables: ["notes","ai_runs"],
  resourceTypes: [],
  fieldPolicies: [],
  defaultState: 'enabled',
};
