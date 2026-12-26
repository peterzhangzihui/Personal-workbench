'use strict';
/** 字段权限（docs/03 §六）：按当前上下文打码或隐藏。 */

function maskPhone(value) {
  if (!value) return '—';
  const s = String(value);
  if (s.length < 7) return '****';
  return s.slice(0, 3) + '****' + s.slice(-4);
}

function maskEmail(value) {
  if (!value) return '—';
  const s = String(value);
  const at = s.indexOf('@');
  if (at < 1) return '****';
  return s.slice(0, 1) + '***' + s.slice(at);
}

function maskContact(ctx, row) {
  if (!row) return row;
  const canReadContact = !!(ctx && ctx.perms && ctx.perms.has('crm.contact.read'));
  const copy = { ...row };
  if (!canReadContact) {
    copy.phone = maskPhone(copy.phone);
    copy.email = maskEmail(copy.email);
    copy.wechat = copy.wechat ? '****' : '—';
  }
  return copy;
}

function maskLead(ctx, row) {
  if (!row) return row;
  const copy = { ...row };
  if (!(ctx && ctx.isOwner)) {
    copy.expected_amount = null;
    copy.channel_commission_rate = null;
  }
  if (!(ctx && ctx.perms && ctx.perms.has('crm.contact.read'))) {
    copy.contact_phone = maskPhone(copy.contact_phone);
    copy.contact_email = maskEmail(copy.contact_email);
  }
  return copy;
}

function maskMoneyText(ctx, valueText) {
  if (ctx && ctx.isOwner) return valueText;
  return '—';
}

/** 通用入口：type 与 docs/04 manifest 的 resourceTypes 对齐 */
function maskFields(ctx, type, row) {
  switch (type) {
    case 'contact':
      return maskContact(ctx, row);
    case 'lead':
      return maskLead(ctx, row);
    default:
      return row;
  }
}

module.exports = { maskFields, maskContact, maskLead, maskPhone, maskEmail, maskMoneyText };
