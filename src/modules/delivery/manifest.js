'use strict';

module.exports = {
  id: 'delivery',
  code: 'M05',
  name: '交付与排期',
  version: '1.0.0',
  nav: { group: '经营', label: '交付与排期', icon: 'calendar', order: 40, href: '/app/delivery' },
  permissions: [
    "delivery.session.read",
    "delivery.session.write",
    "delivery.session.delete",
    "delivery.session.status",
    "delivery.task.write"
  ],
  dependsOn: ['system'],
  tables: ["deliveries","delivery_tasks","delivery_students","delivery_staff"],
  resourceTypes: ["delivery"],
  fieldPolicies: [
    { type: 'delivery', mask: [
      { field: 'fee_amount', mode: 'amount', unlessRole: 'owner' },
      { field: 'notes', mode: 'hidden', unlessRole: 'owner' },
      { field: 'review_summary_md', mode: 'hidden', unlessRole: 'owner' },
      { field: 'review_improve_md', mode: 'hidden', unlessRole: 'owner' },
    ] },
  ],
  defaultState: 'enabled',
};
