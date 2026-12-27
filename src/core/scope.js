'use strict';
/**
 * 数据范围过滤（docs/03 §五）。
 * 返回 { sql, params }，调用方拼进 WHERE：AND ${sql}。
 * 默认拒绝：未覆盖的角色 / 类型一律 1 = 0。
 */
function scopeFilter(ctx, type, alias = 't') {
  if (!ctx) return { sql: '1 = 0', params: [] };
  if (ctx.isOwner) return { sql: '1 = 1', params: [] };
  const uid = ctx.user.id;
  const has = (role) => ctx.roles.includes(role);
  const t = alias;

  const assigned = (resourceType) => ({
    sql: `EXISTS (SELECT 1 FROM assignments asg WHERE asg.user_id = ? AND asg.resource_type = ? AND asg.resource_id = ${t}.id)`,
    params: [uid, resourceType],
  });
  const boundClients = `(SELECT client_id FROM client_bindings WHERE user_id = ?)`;
  const assignedClients = `(SELECT resource_id FROM assignments WHERE user_id = ? AND resource_type = 'client')`;
  const myDeliveries = `(SELECT delivery_id FROM delivery_students WHERE user_id = ?)`;

  switch (type) {
    case 'client': {
      if (has('ops') || has('editor')) return assigned('client');
      if (has('client')) return { sql: `${t}.id IN ${boundClients}`, params: [uid] };
      return { sql: '1 = 0', params: [] };
    }
    case 'lead': {
      if (has('ops')) return { sql: `${t}.client_id IN ${assignedClients}`, params: [uid] };
      return { sql: '1 = 0', params: [] };
    }
    case 'interaction': {
      if (has('ops')) {
        return {
          sql: `((${t}.target_type = 'client' AND ${t}.target_id IN ${assignedClients}) OR (${t}.target_type = 'lead' AND ${t}.target_id IN (SELECT id FROM leads WHERE client_id IN ${assignedClients})))`,
          params: [uid, uid, uid],
        };
      }
      return { sql: '1 = 0', params: [] };
    }
    case 'course': {
      if (has('ops')) return { sql: `${t}.publish_state IN ('internal', 'public')`, params: [] };
      if (has('editor')) {
        return {
          sql: `(EXISTS (SELECT 1 FROM assignments asg WHERE asg.user_id = ? AND asg.resource_type = 'course' AND asg.resource_id = ${t}.id) OR ${t}.created_by = ?)`,
          params: [uid, uid],
        };
      }
      if (has('client') || has('student')) return { sql: `${t}.publish_state = 'public'`, params: [] };
      return { sql: '1 = 0', params: [] };
    }
    case 'asset': {
      if (has('ops')) return assigned('asset');
      if (has('editor')) {
        return {
          sql: `(EXISTS (SELECT 1 FROM assignments asg WHERE asg.user_id = ? AND asg.resource_type = 'asset' AND asg.resource_id = ${t}.id) OR ${t}.created_by = ?)`,
          params: [uid, uid],
        };
      }
      if (has('client') || has('student')) return { sql: `${t}.publish_state = 'public'`, params: [] };
      return { sql: '1 = 0', params: [] };
    }
    case 'delivery': {
      if (has('ops')) return assigned('delivery');
      if (has('client')) return { sql: `${t}.client_id IN ${boundClients}`, params: [uid] };
      if (has('student')) return { sql: `${t}.id IN ${myDeliveries}`, params: [uid] };
      return { sql: '1 = 0', params: [] };
    }
    case 'survey': {
      if (has('ops')) {
        return {
          sql: `${t}.delivery_id IN (SELECT resource_id FROM assignments WHERE user_id = ? AND resource_type = 'delivery')`,
          params: [uid],
        };
      }
      if (has('client')) {
        return {
          sql: `${t}.delivery_id IN (SELECT d.id FROM deliveries d WHERE d.publish_report = 1 AND d.client_id IN ${boundClients})`,
          params: [uid],
        };
      }
      if (has('student')) return { sql: `${t}.delivery_id IN ${myDeliveries}`, params: [uid] };
      return { sql: '1 = 0', params: [] };
    }
    case 'highlight': {
      return { sql: `${t}.is_public = 1`, params: [] };
    }
    case 'content': {
      if (has('editor')) return { sql: '1 = 1', params: [] };
      return { sql: '1 = 0', params: [] };
    }
    case 'note': {
      if (has('ops')) return { sql: `${t}.visibility = 'internal'`, params: [] };
      if (has('editor')) {
        return {
          sql: `${t}.visibility = 'internal' AND (${t}.created_by = ? OR EXISTS (SELECT 1 FROM assignments asg WHERE asg.user_id = ? AND asg.resource_type = 'note' AND asg.resource_id = ${t}.id))`,
          params: [uid, uid],
        };
      }
      return { sql: '1 = 0', params: [] };
    }
    case 'contract':
    case 'payment':
    case 'cost':
    case 'inquiry':
    case 'share':
    default:
      return { sql: '1 = 0', params: [] };
  }
}

module.exports = { scopeFilter };
