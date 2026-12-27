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
    { type: 'contact', mask: [
      { field: 'phone', mode: 'phone', unlessRole: 'owner' },
      { field: 'email', mode: 'email', unlessRole: 'owner' },
      { field: 'wechat', mode: 'secret', unlessRole: 'owner' },
    ] },
    { type: 'lead', mask: [
      { field: 'expected_amount', mode: 'amount', unlessRole: 'owner' },
      { field: 'channel_commission_rate', mode: 'hidden', unlessRole: 'owner' },
      { field: 'contact_phone', mode: 'phone', unlessRole: 'owner' },
      { field: 'contact_email', mode: 'email', unlessRole: 'owner' },
    ] },
  ],
  defaultState: 'enabled',
};
