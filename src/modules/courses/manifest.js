'use strict';

module.exports = {
  id: 'courses',
  code: 'M03',
  name: '课程产品库',
  version: '1.0.0',
  nav: { group: '经营', label: '课程产品库', icon: 'book', order: 30, href: '/app/courses' },
  permissions: [
    "courses.course.read",
    "courses.course.write",
    "courses.course.delete",
    "courses.course.publish",
    "courses.version.write"
  ],
  dependsOn: ['system'],
  tables: ["courses","course_versions","cases"],
  resourceTypes: ["course"],
  fieldPolicies: [
    { type: 'course', mask: [
      { field: 'price_min', mode: 'range', unlessRole: 'owner' },
      { field: 'price_max', mode: 'range', unlessRole: 'owner' },
    ] },
  ],
  defaultState: 'enabled',
};
