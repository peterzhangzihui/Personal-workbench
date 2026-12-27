'use strict';
const db = require('../db/connection');

/** 对象详情抽屉里的「指派给协作者」快捷表单（仅 owner 可见） */
function assignForm(ctx, resourceType, resourceId, backPath) {
  if (!ctx || !ctx.perms || !ctx.perms.has('system.user.manage')) return null;
  const users = db.all(
    `SELECT DISTINCT u.id, u.name, r.name AS role_name FROM users u
     JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
     WHERE u.deleted_at IS NULL AND u.status = 'active' AND u.is_owner = 0
     ORDER BY u.id`
  );
  if (!users.length) return null;
  return {
    title: '指派给协作者',
    action: '/admin/assign',
    submit: '添加指派',
    hidden: { resource_type: resourceType, resource_id: String(resourceId), return: backPath || '/app' },
    fields: [
      {
        name: 'user_id',
        label: '选择协作者',
        type: 'select',
        value: '',
        required: true,
        options: [{ value: '', label: '请选择协作者' }].concat(
          users.map((u) => ({ value: String(u.id), label: u.name + '（' + u.role_name + '）' }))
        ),
      },
    ],
  };
}

module.exports = { assignForm };
