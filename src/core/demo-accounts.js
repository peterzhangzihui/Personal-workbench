'use strict';
/**
 * 登录页「演示账号」面板数据。
 * 仅非生产环境返回；生产环境（NODE_ENV=production）一律返回空数组，不暴露任何口令。
 * 可通过 SHOW_DEMO_ACCOUNTS=0 手动关闭。
 * 返回的 purpose 来自 B0 实测的各角色导航与数据范围。
 */
const db = require('../db/connection');

const DEMO_DEFS = [
  {
    email: 'ops@example.com',
    roleLabel: '运营协作者 · 仅被指派对象',
    tag: '权限对比',
    purpose: '7 个菜单：客户与商机 / 课程产品库 / 交付与排期 / 反馈与效果 / 资产库 / 知识库 + 驾驶舱。只看被指派的客户（某头部券商）与 2 场次；线索预计金额显示「—」；没有经营财务、内容营销、对外门户配置、系统管理。',
  },
  {
    email: 'editor@example.com',
    roleLabel: '内容协作者 · 仅被指派 / 本人创建',
    tag: '内容视角',
    purpose: '5 个菜单：课程产品库 / 资产库 / 内容营销 / 知识库 + 驾驶舱。只看到被指派的 2 门课程与 2 个资产；看不到客户与商机、交付、财务、门户配置与系统管理。',
  },
  {
    email: 'client@example.com',
    roleLabel: '客户方对接人 · 仅所属项目',
    tag: '客户视角',
    purpose: '5 个菜单：课程产品库 / 交付与排期 / 反馈与效果 / 资产库 + 驾驶舱。只看绑定客户「某头部券商」的 1 场已复盘场次与已发布反馈；课程、资产只看「对外公开」内容。',
  },
  {
    email: 'student@example.com',
    roleLabel: '学员 · 仅本人场次',
    tag: '学员视角',
    purpose: '4 个菜单：交付与排期 / 反馈与效果 / 资产库 + 驾驶舱。只看本人参加的「某头部券商 · 中层管理 AI 赋能工作坊」一场，以及公开资料。',
  },
];

function findActiveUser(email) {
  try {
    return db.get(
      "SELECT email, name FROM users WHERE lower(email) = ? AND status = 'active' AND deleted_at IS NULL",
      String(email).toLowerCase()
    );
  } catch (_e) {
    return null;
  }
}

function listDemoAccounts(env) {
  const e = env || process.env;
  if (e.NODE_ENV === 'production' || e.SHOW_DEMO_ACCOUNTS === '0') return [];
  const out = [];
  const push = (email, password, def) => {
    if (!email || !password) return;
    const user = findActiveUser(email);
    if (!user) return;
    out.push({
      email: user.email,
      name: user.name,
      password: String(password),
      roleLabel: def.roleLabel,
      tag: def.tag || '',
      purpose: def.purpose || '',
    });
  };
  const ownerEmail = (e.OWNER_EMAIL || 'owner@example.com').toLowerCase();
  const ownerPwd = e.OWNER_INIT_PASSWORD || 'Workbench@2026';
  push(ownerEmail, ownerPwd, {
    roleLabel: '主理人 · 全部数据',
    tag: '全量视角',
    purpose: '11 个模块 + 系统管理全开；全部数据范围；可进「系统管理」切换模块的启用 / 隐藏 / 下线三态。',
  });
  const demoPwd = e.DEMO_PASSWORD || 'Demo@1234';
  for (const d of DEMO_DEFS) push(d.email, demoPwd, d);
  return out;
}

module.exports = { listDemoAccounts, DEMO_DEFS };
