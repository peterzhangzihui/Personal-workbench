'use strict';

module.exports = {
  id: 'finance',
  code: 'M08',
  name: '经营财务',
  version: '1.0.0',
  nav: { group: '经营', label: '经营财务', icon: 'wallet', order: 60, href: '/app/finance' },
  permissions: [
    "finance.contract.read",
    "finance.contract.write",
    "finance.payment.write",
    "finance.cost.write",
    "finance.report.read"
  ],
  dependsOn: ['system'],
  tables: ["contracts","contract_deliveries","payments","costs"],
  resourceTypes: [],
  fieldPolicies: [
    { type: 'contract', mask: [
      { field: 'amount', mode: 'amount', unlessRole: 'owner' },
    ] },
    { type: 'payment', mask: [
      { field: 'amount', mode: 'amount', unlessRole: 'owner' },
    ] },
    { type: 'cost', mask: [
      { field: 'amount', mode: 'amount', unlessRole: 'owner' },
    ] },
  ],
  defaultState: 'enabled',
};
