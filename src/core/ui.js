'use strict';

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, '0');
  return `${fmtDate(value)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtMoney(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (Number.isNaN(n)) return String(value);
  return '¥' + n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function fmtBytes(value) {
  const n = Number(value);
  if (!n) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    const v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch (_e) {
    return fallback;
  }
}

const LEVEL_LABELS = { frontline: '一线员工', middle: '中层管理者', exec: '高层管理者' };

function levelLabel(code) {
  return LEVEL_LABELS[code] || code || '—';
}

function levelsText(json) {
  return parseJson(json, []).map(levelLabel).join(' / ') || '—';
}

const STATUS_LABELS = {
  draft: '草稿', internal: '内部', public: '对外公开',
  active: '在用', archived: '归档',
  planned: '计划', confirmed: '已确认', prep: '备课中', delivered: '已交付', reviewed: '已复盘', cancelled: '已取消',
  new: '新建', qualified: '已沟通', proposal: '方案', quoted: '已报价', won: '赢单', lost: '输单',
  pending: '待处理', done: '已完成', paid: '已回款', overdue: '逾期', settled: '已结清', signed: '已签',
  idea: '选题', scheduled: '待发', published: '已发',
  ppt: 'PPT', doc: '文档', pdf: 'PDF', img: '图片', video: '视频', link: '链接',
  frontline: '一线', middle: '中层', exec: '高层',
  direct: '直客', agency: '渠道机构', partner: '合作伙伴',
  referral: '转介绍', portal: '门户留资', event: '活动', social: '社媒', other: '其他',
  offline: '线下', online: '线上',
  pos: '正面', improve: '待改进',
};

function statusText(code) {
  return STATUS_LABELS[code] || code || '—';
}

function kindOf(code) {
  if (['public', 'won', 'reviewed', 'paid', 'settled', 'published', 'done', 'active'].includes(code)) return 'ok';
  if (['internal', 'confirmed', 'prep', 'signed', 'scheduled', 'proposal', 'quoted', 'qualified', 'delivered'].includes(code)) return 'info';
  if (['draft', 'idea', 'new', 'planned', 'pending'].includes(code)) return 'muted';
  if (['cancelled', 'lost', 'overdue', 'archived', 'improve'].includes(code)) return 'warn';
  return 'muted';
}

function tag(rawText, kind) {
  return { text: rawText, kind: kind || 'muted' };
}

function badge(code) {
  return { text: statusText(code), kind: kindOf(code) };
}

function sendError(res, code, message, backHref) {
  const map = {
    403: { title: '无权限访问', message: message || '当前账号没有访问这个页面的权限。' },
    404: { title: '页面不存在', message: message || '你访问的页面不存在，或所属模块已下线。' },
    500: { title: '服务出错', message: message || '服务器处理请求时出错，请稍后再试。' },
  };
  const info = map[code] || map[500];
  const status = map[code] ? code : 500;
  const tpl = map[code] ? 'errors/' + code : 'errors/500';
  return res.status(status).render(tpl, {
    title: info.title,
    message: message || info.message,
    backHref: backHref || (res.req && res.req.ctx ? '/app' : '/'),
  });
}

function computeMargin(contractAmount, costTotal) {
  return Number((Number(contractAmount || 0) - Number(costTotal || 0)).toFixed(2));
}

module.exports = {
  fmtDate, fmtDateTime, fmtMoney, fmtBytes, parseJson,
  levelLabel, levelsText, statusText, kindOf, tag, badge,
  sendError, computeMargin, LEVEL_LABELS, STATUS_LABELS,
};
