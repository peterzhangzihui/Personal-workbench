'use strict';
/**
 * 字段权限（docs/03 §六、docs/07 S3.2）：按当前上下文打码或隐藏。
 * 策略声明在各模块 manifest.fieldPolicies：
 *   { type, mask: [{ field, mode: phone|email|hidden|amount|range, unlessRole?, unlessPerm? }] }
 * mode 含义：
 *   phone  → 138****5678
 *   email  → c***@example.com
 *   hidden → null（模板显示「—」）
 *   amount → null（金额类字段，模板显示「—」）
 *   range  → null（报价区间 min/max 字段）
 */
const modules = require('./modules');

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

function policyMap() {
  const map = new Map();
  for (const m of modules.load()) {
    for (const p of m.fieldPolicies || []) {
      if (!p || !p.type || !Array.isArray(p.mask)) continue;
      if (!map.has(p.type)) map.set(p.type, []);
      for (const rule of p.mask) map.get(p.type).push(rule);
    }
  }
  return map;
}

function ruleExempts(ctx, rule) {
  if (!ctx) return false;
  if (rule.unlessRole === 'owner' && ctx.isOwner) return true;
  if (rule.unlessRole && rule.unlessRole !== 'owner' && ctx.roles.includes(rule.unlessRole)) return true;
  if (rule.unlessPerm && ctx.perms && ctx.perms.has(rule.unlessPerm)) return true;
  return false;
}

function applyMask(ctx, mode, value) {
  switch (mode) {
    case 'phone':
      return maskPhone(value);
    case 'email':
      return maskEmail(value);
    case 'secret':
      return '****';
    case 'hidden':
    case 'amount':
    case 'range':
      return null;
    default:
      return value;
  }
}

/** 通用入口：type 与 docs/04 manifest 的 resourceTypes / fieldPolicies 对齐 */
function maskFields(ctx, type, row) {
  if (!row || typeof row !== 'object') return row;
  const rules = policyMap().get(type) || [];
  const copy = { ...row };
  for (const rule of rules) {
    if (!(rule.field in copy)) continue;
    if (ruleExempts(ctx, rule)) continue;
    copy[rule.field] = applyMask(ctx, rule.mode, copy[rule.field]);
  }
  return copy;
}

function maskContact(ctx, row) {
  return maskFields(ctx, 'contact', row);
}

function maskLead(ctx, row) {
  return maskFields(ctx, 'lead', row);
}

function maskMoneyText(ctx, valueText) {
  if (ctx && ctx.isOwner) return valueText;
  return '—';
}

module.exports = { maskFields, maskContact, maskLead, maskPhone, maskEmail, maskMoneyText };
