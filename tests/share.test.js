'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');
const assetsSvc = require('../src/modules/assets/service');
const shareCore = require('../src/core/share');

let server;
let baseUrl;
const createdCourseIds = [];
const createdAssetIds = [];
const createdFiles = [];
const maxBefore = { share: 0, audit: 0, notification: 0, events: 0 };

class Client {
  constructor() {
    this.cookies = new Map();
  }
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => k + '=' + v).join('; ');
  }
  store(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (!v) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async get(p) {
    const res = await fetch(baseUrl + p, { redirect: 'manual', headers: { cookie: this.cookieHeader() } });
    this.store(res);
    return res;
  }
  async post(p, form) {
    const res = await fetch(baseUrl + p, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: this.cookieHeader(), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form || {}).toString(),
    });
    this.store(res);
    return res;
  }
  csrf() {
    return this.cookies.get('csrf') || '';
  }
  async login(email) {
    const a = listDemoAccounts().find((x) => x.email === email);
    assert.ok(a, '演示账号缺少 ' + email);
    await this.get('/login');
    const res = await this.post('/login', { _csrf: this.csrf(), email, password: a.password, next: '/app' });
    assert.equal(res.status, 302, '登录失败：' + email);
  }
  async postForm(p, form) {
    return this.post(p, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
}

function createdToken(res) {
  assert.equal(res.status, 303, '创建分享应 303 跳回列表');
  const loc = res.headers.get('location') || '';
  const sp = new URL(loc, 'http://x');
  assert.equal(sp.pathname, '/admin/shares');
  const token = sp.searchParams.get('new') || '';
  assert.ok(token, '跳转应带 new=<token>，实际：' + loc);
  return token;
}

function shareRowBlock(html, shareId) {
  const parts = html.split('<tr class="share-row">');
  return parts.find((p) => p.includes('share-url-' + shareId + '"')) || '';
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  maxBefore.share = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM share_links').m);
  maxBefore.audit = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs').m);
  maxBefore.notification = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM notifications').m);
  maxBefore.events = Number(db.get('SELECT COALESCE(MAX(id), 0) AS m FROM events').m);
});

after(async () => {
  try {
    db.run('DELETE FROM share_views WHERE share_id > ?', maxBefore.share);
    db.run('DELETE FROM share_links WHERE id > ?', maxBefore.share);
    for (const id of createdAssetIds) {
      db.run("DELETE FROM audit_logs WHERE resource_type = 'asset' AND resource_id = ?", String(id));
      db.run('DELETE FROM assets WHERE id = ?', id);
    }
    for (const rel of createdFiles) fs.rmSync(path.join(assetsSvc.UPLOAD_ROOT, rel), { force: true });
    for (const id of createdCourseIds) {
      db.run("DELETE FROM audit_logs WHERE resource_type = 'course' AND resource_id = ?", String(id));
      db.run('DELETE FROM courses WHERE id = ?', id);
    }
    db.run("DELETE FROM notifications WHERE id > ? AND type = 'share_view'", maxBefore.notification);
    db.run('DELETE FROM audit_logs WHERE id > ?', maxBefore.audit);
    db.run('DELETE FROM events WHERE id > ?', maxBefore.events);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('S2.5 分享链接：密码/过期/水印/访问统计/首次访问通知；课程/案例/报告/资产四类只读页；草稿不可分享', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');

  // 列表页 + 新建表单（草稿对象不进候选）
  const pageRes = await owner.get('/admin/shares');
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.ok(pageHtml.includes('新建分享链接'), '应有新建分享表单');
  assert.ok(pageHtml.includes('/admin/shares"'), '应有系统管理页签');
  assert.ok(pageHtml.includes('<option value="course:1">'), '课程 1 应可作为分享对象');
  assert.ok(pageHtml.includes('<option value="report:1">'), '已有问卷的场次应可作为分享对象');
  assert.ok(!pageHtml.includes('<option value="asset:4">'), '草稿资产不能出现在分享候选里');

  // 1) 课程分享：设密码 + 7 天有效期 + 自定义水印
  const cRes = await owner.postForm('/admin/shares', {
    resource: 'course:1',
    expires: '7',
    password: '123456',
    watermark_text: '测试水印-仅限受邀查阅',
  });
  const token = createdToken(cRes);
  const share = db.get('SELECT * FROM share_links WHERE token = ?', token);
  assert.ok(share, '数据库应写入 share_links');
  assert.equal(share.resource_type, 'course');
  assert.equal(share.resource_id, 1);
  assert.ok(share.password_hash && share.password_hash.includes('$'), '密码应加盐哈希存储');
  assert.ok(share.expires_at, '7 天有效期应有 expires_at');
  assert.equal(share.watermark_text, '测试水印-仅限受邀查阅');
  assert.equal(Number(share.view_count), 0);
  const auditRow = db.get("SELECT * FROM audit_logs WHERE action = 'share.create' AND resource_type = 'share_link' AND resource_id = ?", String(share.id));
  assert.ok(auditRow, '生成分享应写审计日志');
  assert.ok(!JSON.stringify(auditRow).includes('123456'), '审计日志不得记录明文密码');

  const listWithNew = await owner.get('/admin/shares?new=' + encodeURIComponent(token));
  const listHtml = await listWithNew.text();
  assert.ok(listHtml.includes('/s/' + token), '列表页应展示新链接 /s/:token');
  assert.ok(listHtml.includes('新生成的分享链接'), '应突出显示新生成的链接');
  assert.ok(listHtml.includes('已设访问密码'), '应标明已设访问密码');

  // 无痕访客：先要密码，错密码 3 次均有提示且不泄漏内容
  const anon = new Client();
  for (let i = 0; i < 3; i += 1) {
    const pwPage = await anon.get('/s/' + token);
    assert.equal(pwPage.status, 200);
    const pwHtml = await pwPage.text();
    assert.ok(pwHtml.includes('请输入访问密码'), '有密码的链接应先显示密码页');
    assert.ok(pwHtml.includes('name="password"'), '密码页应有密码输入框');
    assert.ok(!pwHtml.includes('AI 办公提效实战'), '密码页不得泄漏课程内容');

    const wrong = await anon.post('/s/' + token, { _csrf: anon.csrf(), password: '000000' });
    assert.equal(wrong.status, 401, '错密码应被拒');
    const wrongHtml = await wrong.text();
    assert.ok(wrongHtml.includes('访问密码错误'), '错密码应给明确提示');
    assert.ok(!wrongHtml.includes('AI 办公提效实战'), '错密码响应不得包含课程内容');
  }
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 0, '错密码不应计入访问次数');

  // 正确密码 → 进入只读页，只看到该课程，带水印
  const okPost = await anon.post('/s/' + token, { _csrf: anon.csrf(), password: '123456' });
  assert.equal(okPost.status, 303, '正确密码应放行跳转');
  assert.equal(okPost.headers.get('location'), '/s/' + token);
  const contentRes = await anon.get('/s/' + token);
  assert.equal(contentRes.status, 200);
  const contentHtml = await contentRes.text();
  assert.ok(contentHtml.includes('AI 办公提效实战'), '应展示该课程标题');
  assert.ok(contentHtml.includes('课程大纲'), '应展示课程大纲');
  assert.ok(contentHtml.includes('测试水印-仅限受邀查阅'), '应包含水印文字');
  assert.ok(contentHtml.includes('class="sh-wm"'), '应渲染平铺水印层');
  assert.ok(!contentHtml.includes('AI 赋能团队管理'), '不应出现其他课程内容');
  assert.ok(!contentHtml.includes('头部券商：中层管理者 AI 赋能工作坊'), '不应出现案例内容');
  for (const key of ['fee_amount', 'price_min', 'price_max', 'password_hash', 'owner_id', 'internal_note']) {
    assert.ok(!contentHtml.includes(key), '分享页不应泄漏内部字段：' + key);
  }
  assert.ok(!contentHtml.includes('123456'), '分享页不得回显明文密码');

  // 访问统计 + 首次访问通知
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 1);
  const views1 = db.all('SELECT * FROM share_views WHERE share_id = ?', share.id);
  assert.equal(views1.length, 1);
  assert.ok(views1[0].ip_hash && !/127\.0\.0\.1/.test(views1[0].ip_hash), '访问记录只能存 IP 哈希，不存明文 IP');
  const notes1 = db.all("SELECT * FROM notifications WHERE user_id = 1 AND type = 'share_view'");
  assert.equal(notes1.length, 1, '首次访问应给主理人 1 条通知');
  assert.equal(notes1[0].link, '/admin/shares');
  assert.ok(notes1[0].body.includes('#' + share.id));

  const contentRes2 = await anon.get('/s/' + token);
  assert.equal(contentRes2.status, 200);
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 2, '再次访问 view_count+1');
  assert.equal(db.all('SELECT id FROM share_views WHERE share_id = ?', share.id).length, 2);
  assert.equal(db.all("SELECT id FROM notifications WHERE user_id = 1 AND type = 'share_view'").length, 1, '只首次访问通知一次');

  const adminHtml = await (await owner.get('/admin/shares')).text();
  const block = shareRowBlock(adminHtml, share.id);
  assert.ok(block.includes('class="share-num">2<'), '列表应显示浏览次数 2');
  assert.ok(!block.includes('尚未访问'), '列表应显示最近访问时间');
  assert.ok(block.includes('测试水印-仅限受邀查阅'), '列表应显示水印文字');

  // 2) 案例分享（无密码、永久）
  const caseRes = await owner.postForm('/admin/shares', { resource: 'case:1', expires: '0', watermark_text: '案例仅供内部评估' });
  const caseToken = createdToken(caseRes);
  const caseRow = db.get('SELECT * FROM share_links WHERE token = ?', caseToken);
  assert.equal(caseRow.resource_type, 'case');
  assert.equal(caseRow.expires_at, null, '永久有效 expires_at 应为空');
  const caseView = await new Client().get('/s/' + caseToken);
  assert.equal(caseView.status, 200);
  const caseHtml = await caseView.text();
  assert.ok(caseHtml.includes('头部券商：中层管理者 AI 赋能工作坊'), '应展示该案例');
  assert.ok(caseHtml.includes('面临的挑战') && caseHtml.includes('做法'));
  assert.ok(caseHtml.includes('案例仅供内部评估'), '应带自定义水印');
  assert.ok(!caseHtml.includes('AI 办公提效实战'), '案例分享页不应出现别的对象');

  // 3) 场次报告分享
  const repRes = await owner.postForm('/admin/shares', { resource: 'report:1', expires: '7', watermark_text: '报告仅限客户阅读' });
  const repToken = createdToken(repRes);
  assert.equal(db.get('SELECT resource_type FROM share_links WHERE token = ?', repToken).resource_type, 'report');
  const repView = await new Client().get('/s/' + repToken);
  assert.equal(repView.status, 200);
  const repHtml = await repView.text();
  assert.ok(repHtml.includes('场次报告摘要'), '应展示场次报告摘要');
  assert.ok(repHtml.includes('4.80'), '应展示整体满意度均分');
  assert.ok(repHtml.includes('内容实用'), '应展示维度均分');
  assert.ok(repHtml.includes('报告仅限客户阅读'), '应带水印');
  assert.ok(!repHtml.includes('fee_amount'));

  // 4) 资产分享：不开启下载 / 开启下载（临时落盘文件验证可直接下载）
  const stamp = Date.now();
  const rel = '2026/12/share-test-' + stamp + '.txt';
  const abs = path.join(assetsSvc.UPLOAD_ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, '分享附件内容-' + stamp, 'utf8');
  createdFiles.push(rel);
  const aIns = db.run(
    "INSERT INTO assets(name, type, storage_path, size_bytes, mime, tags_json, publish_state) VALUES (?, 'doc', ?, ?, 'text/plain', '[\"分享测试\"]', 'public')",
    '分享测试附件-' + stamp + '.txt',
    rel,
    Buffer.byteLength('分享附件内容-' + stamp)
  );
  const assetId = Number(aIns.lastInsertRowid);
  createdAssetIds.push(assetId);

  const assetNoDl = await owner.postForm('/admin/shares', { resource: 'asset:' + assetId, expires: '1', watermark_text: '资产仅限查阅' });
  const noDlToken = createdToken(assetNoDl);
  const noDlView = await new Client().get('/s/' + noDlToken);
  assert.equal(noDlView.status, 200);
  const noDlHtml = await noDlView.text();
  assert.ok(noDlHtml.includes('分享测试附件-' + stamp + '.txt'));
  assert.ok(noDlHtml.includes('未开启附件下载'));
  const noDlDownload = await new Client().get('/s/' + noDlToken + '/download');
  assert.equal(noDlDownload.status, 403, '未开启下载时 download 应 403');

  const assetDl = await owner.postForm('/admin/shares', { resource: 'asset:' + assetId, expires: '1', allow_download: '1', watermark_text: '资产可下载' });
  const dlToken = createdToken(assetDl);
  const dlView = await new Client().get('/s/' + dlToken);
  assert.equal(dlView.status, 200);
  const dlHtml = await dlView.text();
  assert.ok(dlHtml.includes('/s/' + dlToken + '/download'), '开启下载后应出现下载按钮');
  const dlRes = await new Client().get('/s/' + dlToken + '/download');
  assert.equal(dlRes.status, 200, '开启下载的资产分享应可匿名下载');
  assert.ok((await dlRes.text()).includes('分享附件内容-' + stamp), '下载内容应与上传文件一致');

  // 5) 草稿 / 不存在对象不可分享
  const draftCourse = db.run(
    "INSERT INTO courses(slug, title, summary, publish_state, status) VALUES (?, ?, '草稿', 'draft', 'active')",
    'share-draft-' + stamp,
    '草稿课程-不可分享-' + stamp
  );
  const draftCourseId = Number(draftCourse.lastInsertRowid);
  createdCourseIds.push(draftCourseId);
  const beforeCount = Number(db.get('SELECT COUNT(*) AS n FROM share_links').n);
  const draftCourseRes = await owner.postForm('/admin/shares', { resource: 'course:' + draftCourseId, expires: '7' });
  assert.equal(draftCourseRes.status, 400);
  assert.ok((await draftCourseRes.text()).includes('草稿状态的课程不能分享'));
  const draftAssetRes = await owner.postForm('/admin/shares', { resource: 'asset:4', expires: '7' });
  assert.equal(draftAssetRes.status, 400);
  assert.ok((await draftAssetRes.text()).includes('草稿状态的资产不能分享'));
  const missingRes = await owner.postForm('/admin/shares', { resource: 'course:999999', expires: '7' });
  assert.equal(missingRes.status, 400);
  assert.ok((await missingRes.text()).includes('分享对象不存在'));
  const badExpire = await owner.postForm('/admin/shares', { resource: 'course:1', expires: '99' });
  assert.equal(badExpire.status, 400);
  assert.ok((await badExpire.text()).includes('有效期'));
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM share_links').n), beforeCount, '被拒的创建请求不得写入 share_links');

  // 内部态可分享；生成后对象被改回草稿 → 原分享页立即不可用
  db.run("UPDATE courses SET publish_state = 'internal' WHERE id = ?", draftCourseId);
  const internalRes = await owner.postForm('/admin/shares', { resource: 'course:' + draftCourseId, expires: '7', watermark_text: '下线测试水印' });
  const internalToken = createdToken(internalRes);
  const okInternal = await new Client().get('/s/' + internalToken);
  assert.equal(okInternal.status, 200, '内部态课程可经分享链接只读查看');
  assert.ok((await okInternal.text()).includes('草稿课程-不可分享-' + stamp));
  db.run("UPDATE courses SET publish_state = 'draft' WHERE id = ?", draftCourseId);
  const offline = await new Client().get('/s/' + internalToken);
  assert.equal(offline.status, 404, '对象改回草稿后分享页应不可用');
  assert.ok((await offline.text()).includes('内容已不可用'));
});

test('S2.5 分享链接：过期 / 回收 / 不存在提示；回收二次确认；ops 访问与创建被拒', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');

  // 不存在
  const notFound = await new Client().get('/s/NoSuchToken1234567890ab');
  assert.equal(notFound.status, 404);
  assert.ok((await notFound.text()).includes('链接不存在'));

  // 生成一条无密码分享，访问一次
  const mk = await owner.postForm('/admin/shares', { resource: 'course:1', expires: '7', watermark_text: '过期测试水印' });
  const token = createdToken(mk);
  const share = db.get('SELECT * FROM share_links WHERE token = ?', token);
  const anon = new Client();
  assert.equal((await anon.get('/s/' + token)).status, 200);
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 1);

  // ops：列表 403、创建 403（不新增）、回收 403（不改状态）
  const ops = new Client();
  await ops.login('ops@example.com');
  const opsPage = await ops.get('/admin/shares');
  assert.equal(opsPage.status, 403, 'ops 访问 /admin/shares 应 403');
  const totalBefore = Number(db.get('SELECT COUNT(*) AS n FROM share_links').n);
  const opsCreate = await ops.postForm('/admin/shares', { resource: 'course:1', expires: '7' });
  assert.equal(opsCreate.status, 403, '非 owner 创建分享应 403');
  assert.equal(Number(db.get('SELECT COUNT(*) AS n FROM share_links').n), totalBefore, '被拒的创建不得落库');
  const opsRevoke = await ops.postForm('/admin/shares/' + share.id + '/revoke', {});
  assert.equal(opsRevoke.status, 403, '非 owner 回收应 403');
  assert.equal(db.get('SELECT revoked_at FROM share_links WHERE id = ?', share.id).revoked_at, null, '被拒的回收不得修改数据');

  // 匿名访问管理页 → 跳登录
  const anonAdmin = await new Client().get('/admin/shares');
  assert.equal(anonAdmin.status, 302);
  assert.ok((anonAdmin.headers.get('location') || '').startsWith('/login'));

  // 过期：直接改库把有效期设为过去
  db.run('UPDATE share_links SET expires_at = ? WHERE id = ?', new Date(Date.now() - 60 * 1000).toISOString(), share.id);
  const exp = await new Client().get('/s/' + token);
  assert.equal(exp.status, 410);
  const expHtml = await exp.text();
  assert.ok(expHtml.includes('链接已过期'), '过期应提示已过期');
  assert.ok(!expHtml.includes('AI 办公提效实战'), '过期页不得泄漏内容');
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 1, '过期访问不计数');
  const adminExp = await (await owner.get('/admin/shares')).text();
  assert.ok(shareRowBlock(adminExp, share.id).includes('已过期'), '列表状态应显示已过期');

  // 回收：二次确认 + 立即失效 + 不可重复回收
  const listHtml = await (await owner.get('/admin/shares')).text();
  assert.ok(listHtml.includes("confirm('回收后该链接立即失效且不可恢复"), '回收按钮应有二次确认');
  const rv = await owner.postForm('/admin/shares/' + share.id + '/revoke', {});
  assert.equal(rv.status, 303);
  const rvUrl = new URL(rv.headers.get('location'), 'http://x');
  assert.equal(rvUrl.pathname, '/admin/shares');
  assert.ok((rvUrl.searchParams.get('toast') || '').includes('已回收'));
  const revoked = db.get('SELECT * FROM share_links WHERE id = ?', share.id);
  assert.ok(revoked.revoked_at, '回收应写 revoked_at');
  const rvAudit = db.get("SELECT * FROM audit_logs WHERE action = 'share.revoke' AND resource_type = 'share_link' AND resource_id = ?", String(share.id));
  assert.ok(rvAudit, '回收应写审计日志');

  const gone = await new Client().get('/s/' + token);
  assert.equal(gone.status, 410);
  const goneHtml = await gone.text();
  assert.ok(goneHtml.includes('链接已失效'), '回收后应提示链接已失效');
  assert.ok(!goneHtml.includes('AI 办公提效实战'), '失效页不得泄漏内容');
  assert.equal(Number(db.get('SELECT view_count FROM share_links WHERE id = ?', share.id).view_count), 1, '失效访问不计数');
  const adminGone = await (await owner.get('/admin/shares')).text();
  const goneBlock = shareRowBlock(adminGone, share.id);
  assert.ok(goneBlock.includes('已回收'), '列表状态应显示已回收');
  assert.ok(!goneBlock.includes('/revoke'), '已回收的链接不再提供回收按钮');

  const again = await owner.postForm('/admin/shares/' + share.id + '/revoke', {});
  assert.equal(again.status, 400);
  assert.ok((await again.text()).includes('已经回收过'));

  // 未过期直接回收也立即失效
  const mk2 = await owner.postForm('/admin/shares', { resource: 'case:1', expires: '0' });
  const token2 = createdToken(mk2);
  const s2 = db.get('SELECT * FROM share_links WHERE token = ?', token2);
  assert.equal((await new Client().get('/s/' + token2)).status, 200);
  const rv2 = await owner.postForm('/admin/shares/' + s2.id + '/revoke', {});
  assert.equal(rv2.status, 303);
  const gone2 = await new Client().get('/s/' + token2);
  assert.equal(gone2.status, 410);
  assert.ok((await gone2.text()).includes('链接已失效'));

  // 场次报告：没有问卷的场次不能生成报告分享
  const noSurvey = await owner.postForm('/admin/shares', { resource: 'report:2', expires: '7' });
  assert.equal(noSurvey.status, 400);
  assert.ok((await noSurvey.text()).includes('还没有反馈问卷'));
});

test('S2.5 core：shareForm 字段带有效期/密码/水印/附件下载开关；密码哈希校验', () => {
  const f = shareCore.shareForm('course:1');
  assert.equal(f.action, '/admin/shares');
  assert.deepEqual(f.hidden, { resource: 'course:1' });
  const names = f.fields.map((x) => x.name);
  assert.deepEqual(names, ['expires', 'password', 'watermark_text', 'allow_download']);
  const hash = shareCore.hashPassword('abc123');
  assert.ok(shareCore.verifyPassword('abc123', hash));
  assert.ok(!shareCore.verifyPassword('abc124', hash));
  assert.ok(shareCore.verifyPassword('anything', null), '无密码时任意输入均视为通过（由调用方判断是否有密码）');
});
