'use strict';

module.exports = {
  id: 'feedback',
  code: 'M06',
  name: '反馈与效果',
  version: '1.0.0',
  nav: { group: '经营', label: '反馈与效果', icon: 'chart', order: 50, href: '/app/feedback', also: ['/app/deliveries'] },
  permissions: [
    "feedback.survey.read",
    "feedback.survey.import",
    "feedback.report.read",
    "feedback.highlight.publish"
  ],
  dependsOn: ['system'],
  tables: ["surveys","survey_questions","survey_responses","survey_scores","feedback_highlights"],
  resourceTypes: [],
  fieldPolicies: [],
  defaultState: 'enabled',
};
