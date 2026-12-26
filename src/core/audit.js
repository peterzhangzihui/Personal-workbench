'use strict';
const db = require('../db/connection');

/** 写审计：失败不影响业务流程（docs/07 S3.3 约定） */
function audit(ctx, action, resourceType, resourceId, before, after, ip) {
  try {
    db.run(
      'INSERT INTO audit_logs(user_id, action, resource_type, resource_id, before_json, after_json, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ctx && ctx.user ? ctx.user.id : null,
      String(action),
      resourceType || null,
      resourceId === undefined || resourceId === null ? null : String(resourceId),
      before === undefined ? null : JSON.stringify(before),
      after === undefined ? null : JSON.stringify(after),
      ip || null
    );
  } catch (err) {
    console.error('[audit] write failed:', err.message);
  }
}

module.exports = { audit };
