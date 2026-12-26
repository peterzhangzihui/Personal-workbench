'use strict';

module.exports = {
  id: 'crm',
  code: 'M02',
  name: '客户与商机',
  version: '1.0.0',
  nav: { group: '经营', label: '客户与商机', icon: 'users', order: 20, href: '/app/crm' },
  permissions: [
    "crm.client.read",
    "crm.client.write",
    "crm.client.delete",
    "crm.client.export",
    "crm.contact.read",
    "crm.contact.write",
    "crm.lead.read",
    "crm.lead.write",
    "crm.lead.convert",
    "crm.channel.manage"
  ],
  dependsOn: ['system'],
  tables: ["clients","contacts","leads","interactions","channels"],
  resourceTypes: ["client","lead"],
  fieldPolicies: [
    {
      "type": "contact",
      "mask": [
        {
          "field": "phone",
          "mode": "phone",
          "unlessPerm": "crm.contact.read"
        },
        {
          "field": "email",
          "mode": "email",
          "unlessPerm": "crm.contact.read"
        },
        {
          "field": "wechat",
          "mode": "hidden",
          "unlessPerm": "crm.contact.read"
        }
      ]
    },
    {
      "type": "lead",
      "mask": [
        {
          "field": "expected_amount",
          "mode": "hidden",
          "unlessRole": "owner"
        },
        {
          "field": "channel_commission_rate",
          "mode": "hidden",
          "unlessRole": "owner"
        }
      ]
    }
  ],
  defaultState: 'enabled',
};
