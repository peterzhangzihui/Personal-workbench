'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('../src/core/env').loadEnv();
const { createApp } = require('../src/app');
const db = require('../src/db/connection');
const { listDemoAccounts } = require('../src/core/demo-accounts');
const assetsSvc = require('../src/modules/assets/service');

let server;
let baseUrl;
const createdAssetIds = [];
const createdCourseIds = [];
const uploadedFiles = [];

let publicAsset = null; // owner 上传的 pptx，测试结束时为 public
let linkAsset = null;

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
  async get(pathname) {
    const res = await fetch(baseUrl + pathname, { redirect: 'manual', headers: { cookie: this.cookieHeader() } });
    this.store(res);
    return res;
  }
  async post(pathname, form) {
    const res = await fetch(baseUrl + pathname, {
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
  async postForm(pathname, form) {
    return this.post(pathname, Object.assign({ _csrf: this.csrf() }, form || {}));
  }
  async upload(fields, file) {
    const fd = new FormData();
    fd.append('_csrf', this.csrf());
    for (const [k, v] of Object.entries(fields || {})) fd.append(k, v);
    if (file) {
      const bytes = typeof file.bytes === 'string' ? Buffer.from(file.bytes, 'utf8') : file.bytes;
      fd.append('file', new Blob([bytes], { type: file.type || 'application/octet-stream' }), file.filename);
    }
    const res = await fetch(baseUrl + '/app/assets/upload', {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: this.cookieHeader() },
      body: fd,
    });
    this.store(res);
    return res;
  }
}

function flashOf(res) {
  const sp = new URL(res.headers.get('location'), 'http://x');
  return { toast: sp.searchParams.get('toast') || '', err: sp.searchParams.get('err') || '' };
}

function trackAsset(row) {
  if (row && row.id && !createdAssetIds.includes(row.id)) createdAssetIds.push(row.id);
  if (row && row.storage_path && !uploadedFiles.includes(row.storage_path)) uploadedFiles.push(row.storage_path);
  return row;
}

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  try {
    for (const id of createdCourseIds) {
      db.run('DELETE FROM course_versions WHERE course_id = ?', id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'course' AND resource_id = ?", String(id));
      db.run('UPDATE courses SET cover_asset_id = NULL WHERE id = ?', id);
      db.run('DELETE FROM courses WHERE id = ?', id);
    }
    for (const id of createdAssetIds) {
      db.run('DELETE FROM asset_links WHERE asset_id = ?', id);
      db.run("DELETE FROM assignments WHERE resource_type = 'asset' AND resource_id = ?", id);
      db.run("DELETE FROM audit_logs WHERE resource_type = 'asset' AND resource_id = ?", String(id));
      db.run('UPDATE courses SET cover_asset_id = NULL WHERE cover_asset_id = ?', id);
      db.run('DELETE FROM assets WHERE id = ?', id);
    }
    for (const rel of uploadedFiles) {
      try {
        fs.rmSync(path.join(assetsSvc.UPLOAD_ROOT, rel), { force: true });
      } catch (_) {
        /* ignore */
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('owner：上传文件落盘到 storage/uploads/YYYY/MM/<uuid>.<ext>；类型/大小校验；外链；发布态切换驱动门户可见；下载与越权；删除进回收站并可恢复；关联课程', async () => {
  const owner = new Client();
  await owner.login('owner@example.com');
  const upPage = await owner.get('/app/assets/upload');
  assert.equal(upPage.status, 200);
  assert.ok((await upPage.text()).includes('上传资产'));

  // 1. 上传 pptx
  const stamp = Date.now();
  const assetName = 'AI办公提效-上传测试-' + stamp;
  const content = 'PK\u0003\u0004 fake-pptx-content-' + stamp;
  const r1 = await owner.upload({ mode: 'file', name: assetName, tags: '测试、课件' }, { bytes: content, filename: '测试课件.pptx' });
  assert.equal(r1.status, 303, '上传应 303 重定向');
  const f1 = flashOf(r1);
  assert.ok(f1.toast.includes('已上传资产') && f1.toast.includes('draft'), '应提示草稿上传：' + f1.toast + f1.err);
  const row = trackAsset(db.get('SELECT * FROM assets WHERE name = ?', assetName));
  assert.ok(row, '数据库应有资产记录');
  assert.equal(row.type, 'ppt');
  assert.equal(row.publish_state, 'draft');
  assert.equal(row.size_bytes, Buffer.byteLength(content));
  assert.match(row.storage_path, /^\d{4}\/\d{2}\/[0-9a-f-]{36}\.pptx$/, '存储路径格式应为 YYYY/MM/<uuid>.pptx，实际：' + row.storage_path);
  const abs = path.join(assetsSvc.UPLOAD_ROOT, row.storage_path);
  assert.ok(fs.existsSync(abs), '磁盘文件应存在：' + abs);
  assert.equal(fs.readFileSync(abs, 'utf8'), content, '落盘内容应与上传一致');
  publicAsset = row;

  // 列表可见
  const listHtml = await (await owner.get('/app/assets?q=' + encodeURIComponent(assetName))).text();
  assert.ok(listHtml.includes(assetName), '资产库列表应显示刚上传的资产');
  assert.ok(listHtml.includes('回收站'), 'owner 应看到回收站页签');

  // 2. 不支持类型 → 400 中文原因
  const bad = await owner.upload({ mode: 'file', name: '坏文件' }, { bytes: 'MZ', filename: '木马.exe' });
  assert.equal(bad.status, 400);
  assert.ok((await bad.text()).includes('不支持的文件类型'), '应提示不支持的文件类型');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM assets WHERE name = ?', '坏文件').n, 0, '被拒文件不应入库');

  // 3. 外链
  const badLink = await owner.upload({ mode: 'link', name: '坏外链', external_url: 'ftp://x' });
  assert.equal(badLink.status, 400);
  assert.ok((await badLink.text()).includes('外链地址必须以 http:// 或 https:// 开头'));
  const linkName = '公开资料外链-测试-' + stamp;
  const rl = await owner.upload({ mode: 'link', name: linkName, external_url: 'https://example.com/resource?stamp=' + stamp, tags: '外链' });
  assert.equal(rl.status, 303);
  linkAsset = trackAsset(db.get('SELECT * FROM assets WHERE name = ?', linkName));
  assert.ok(linkAsset && linkAsset.type === 'link' && linkAsset.storage_path === null);
  assert.equal(linkAsset.publish_state, 'draft');

  // 4. 门户可见性只认 public
  const portalDraft = await (await fetch(baseUrl + '/')).text();
  assert.ok(!portalDraft.includes(assetName), '草稿资产不应出现在门户首页');

  const p1 = await owner.postForm('/app/assets/' + publicAsset.id + '/publish', { state: 'internal' });
  assert.equal(p1.status, 303);
  assert.equal(db.get('SELECT publish_state FROM assets WHERE id = ?', publicAsset.id).publish_state, 'internal');
  assert.ok(!(await (await fetch(baseUrl + '/')).text()).includes(assetName), '内部资产不应出现在门户首页');

  const p2 = await owner.postForm('/app/assets/' + publicAsset.id + '/publish', { state: 'public' });
  assert.equal(p2.status, 303);
  assert.equal(flashOf(p2).err, '');
  assert.equal(db.get('SELECT publish_state FROM assets WHERE id = ?', publicAsset.id).publish_state, 'public');
  const portalPub = await (await fetch(baseUrl + '/')).text();
  assert.ok(portalPub.includes(assetName), '公开资产应出现在门户首页公开资料区');

  // public → draft 直接退回被拒，需先下线
  const pBad = await owner.postForm('/app/assets/' + publicAsset.id + '/publish', { state: 'draft' });
  assert.equal(pBad.status, 303);
  assert.ok(flashOf(pBad).err.includes('下线'), '应提示先下线');
  assert.equal(db.get('SELECT publish_state FROM assets WHERE id = ?', publicAsset.id).publish_state, 'public');

  // 审计
  for (const action of ['asset.upload', 'asset.publish']) {
    const n = db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND resource_type = 'asset' AND resource_id = ?", action, String(publicAsset.id)).n;
    assert.ok(n >= 1, 'audit_logs 应有 ' + action);
  }

  // 5. 下载鉴权与文件流
  const anon = await fetch(baseUrl + '/app/assets/' + publicAsset.id + '/download', { redirect: 'manual' });
  assert.equal(anon.status, 302, '未登录下载应跳登录');
  assert.ok((anon.headers.get('location') || '').startsWith('/login'));

  const dl = await owner.get('/app/assets/' + publicAsset.id + '/download');
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(await dl.arrayBuffer()).toString('utf8'), content, '下载内容应与上传一致');
  assert.match(dl.headers.get('content-disposition') || '', /attachment/i, '应按附件下载');

  // 外链下载跳转
  const dlLink = await owner.get('/app/assets/' + linkAsset.id + '/download');
  assert.equal(dlLink.status, 302);
  assert.equal(dlLink.headers.get('location'), 'https://example.com/resource?stamp=' + stamp);

  // 6. 关联到课程（owner 可见范围内任一课程）
  const anyCourse = db.get('SELECT id, title FROM courses WHERE deleted_at IS NULL ORDER BY id LIMIT 1');
  assert.ok(anyCourse, '演示数据应有课程');
  const lk = await owner.postForm('/app/assets/' + publicAsset.id + '/links', { resource: 'course:' + anyCourse.id });
  assert.equal(lk.status, 303);
  assert.equal(flashOf(lk).err, '');
  assert.ok(db.get('SELECT 1 AS ok FROM asset_links WHERE asset_id = ? AND resource_type = ? AND resource_id = ?', publicAsset.id, 'course', anyCourse.id));
  const dup = await owner.postForm('/app/assets/' + publicAsset.id + '/links', { resource: 'course:' + anyCourse.id });
  assert.ok(flashOf(dup).err.includes('已经关联过'), '重复关联应提示');
  const unl = await owner.postForm('/app/assets/' + publicAsset.id + '/links/delete', { resource: 'course:' + anyCourse.id });
  assert.equal(unl.status, 303);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM asset_links WHERE asset_id = ?', publicAsset.id).n, 0, '取消关联后应无关联');

  // 7. 删除进回收站 → 不可下载、门户不可见 → 回收站显示剩余天数 → 恢复
  const del = await owner.postForm('/app/assets/' + publicAsset.id + '/delete', {});
  assert.equal(del.status, 303);
  assert.ok(flashOf(del).toast.includes('回收站'));
  assert.ok(db.get('SELECT deleted_at FROM assets WHERE id = ?', publicAsset.id).deleted_at, '删除应写入 deleted_at');
  assert.ok(!(await (await fetch(baseUrl + '/')).text()).includes(assetName), '删除后门户首页不应出现');

  const dlDel = await owner.get('/app/assets/' + publicAsset.id + '/download');
  assert.equal(dlDel.status, 404, '已删除资产下载应 404');
  assert.ok((await dlDel.text()).includes('已删除'), '应提示资产已删除');

  const recycle = await owner.get('/app/assets/recycle');
  assert.equal(recycle.status, 200);
  const recycleHtml = await recycle.text();
  assert.ok(recycleHtml.includes(assetName), '回收站应列出已删资产');
  assert.ok(recycleHtml.includes('剩余'), '回收站应显示剩余天数');

  const restore = await owner.postForm('/app/assets/recycle/' + publicAsset.id + '/restore', {});
  assert.equal(restore.status, 303);
  assert.equal(db.get('SELECT deleted_at FROM assets WHERE id = ?', publicAsset.id).deleted_at, null, '恢复后 deleted_at 应为空');
  const dlAgain = await owner.get('/app/assets/' + publicAsset.id + '/download');
  assert.equal(dlAgain.status, 200, '恢复后应可再次下载');
});

test('权限与范围：ops 不能发布/删除；editor 只见被指派或自建资产且不能发布；client/student 只能下载 public 资产；课程封面可选资产且越权资产被拒', async () => {
  assert.ok(publicAsset && linkAsset, '依赖上一条测试创建的资产');

  // ops：能看资产库，但不能发布、不能删除
  const ops = new Client();
  await ops.login('ops@example.com');
  const opsPub = await ops.postForm('/app/assets/' + publicAsset.id + '/publish', { state: 'internal' });
  assert.equal(opsPub.status, 403, 'ops 无 publish 权限应 403');
  const opsDel = await ops.postForm('/app/assets/' + publicAsset.id + '/delete', {});
  assert.equal(opsDel.status, 403, 'ops 无 delete 权限应 403');
  assert.equal(db.get('SELECT publish_state FROM assets WHERE id = ?', publicAsset.id).publish_state, 'public', 'ops 越权操作不应改变发布态');
  assert.equal(db.get('SELECT deleted_at FROM assets WHERE id = ?', publicAsset.id).deleted_at, null);

  // editor：上传自建资产（自动写入 assignments），可见，可下载，不能发布
  const editor = new Client();
  await editor.login('editor@example.com');
  const editorList = await editor.get('/app/assets');
  assert.equal(editorList.status, 200);
  const editorListHtml = await editorList.text();
  assert.ok(!editorListHtml.includes(publicAsset.name), 'editor 不应看到未被指派、非自建的 owner 资产');

  const edName = '编辑器自建资产-测试-' + Date.now();
  const edContent = 'hello-editor-asset';
  const edRes = await editor.upload({ mode: 'file', name: edName, tags: '编辑器' }, { bytes: edContent, filename: '说明.txt' });
  assert.equal(edRes.status, 303, 'editor 有 write 权限应可上传');
  const edAsset = trackAsset(db.get('SELECT * FROM assets WHERE name = ?', edName));
  assert.ok(edAsset, 'editor 上传应入库');
  assert.equal(edAsset.type, 'doc');
  assert.equal(db.get('SELECT created_by FROM assets WHERE id = ?', edAsset.id).created_by, db.get("SELECT id FROM users WHERE email = 'editor@example.com'").id);
  assert.ok(
    db.get("SELECT 1 AS ok FROM assignments a JOIN users u ON u.id = a.user_id WHERE u.email = 'editor@example.com' AND a.resource_type = 'asset' AND a.resource_id = ?", edAsset.id),
    '非 owner 上传应写入 assignments'
  );
  const editorList2 = await (await editor.get('/app/assets?q=' + encodeURIComponent(edName))).text();
  assert.ok(editorList2.includes(edName), 'editor 应看到自己上传的资产');
  const edDl = await editor.get('/app/assets/' + edAsset.id + '/download');
  assert.equal(edDl.status, 200);
  assert.equal(await edDl.text(), edContent);
  const edPub = await editor.postForm('/app/assets/' + edAsset.id + '/publish', { state: 'public' });
  assert.equal(edPub.status, 403, 'editor 无 publish 权限应 403');

  // client：只能下载 public 资产；draft 资产 403
  const client = new Client();
  await client.login('client@example.com');
  const cPub = await client.get('/app/assets/' + publicAsset.id + '/download');
  assert.equal(cPub.status, 200, 'client 应能下载 public 资产');
  const cDraft = await client.get('/app/assets/' + edAsset.id + '/download');
  assert.equal(cDraft.status, 403, 'client 下载 draft 资产应 403');
  assert.ok((await cDraft.text()).includes('无权下载'));
  const clientList = await (await client.get('/app/assets')).text();
  assert.ok(clientList.includes(publicAsset.name), 'client 列表应包含 public 资产');
  assert.ok(!clientList.includes(edName), 'client 列表不应包含 draft 资产');

  // student：同样只能下载 public 资产
  const student = new Client();
  await student.login('student@example.com');
  const sDraft = await student.get('/app/assets/' + edAsset.id + '/download');
  assert.equal(sDraft.status, 403, 'student 下载 draft 资产应 403');
  const sPub = await student.get('/app/assets/' + publicAsset.id + '/download');
  assert.equal(sPub.status, 200, 'student 应能下载 public 资产');

  // 课程封面资产：owner 新建课程并选 publicAsset 为封面
  const owner = new Client();
  await owner.login('owner@example.com');
  const courseTitle = '封面资产测试课-' + Date.now();
  const cRes = await owner.postForm('/app/courses', {
    title: courseTitle,
    target_levels: ['frontline'],
    duration_min: '120',
    cover_asset_id: String(publicAsset.id),
  });
  assert.equal(cRes.status, 303);
  const course = db.get('SELECT * FROM courses WHERE title = ?', courseTitle);
  assert.ok(course, '应创建课程');
  createdCourseIds.push(course.id);
  assert.equal(course.cover_asset_id, publicAsset.id, '课程应保存封面资产');
  const coursesHtml = await (await owner.get('/app/courses?q=' + encodeURIComponent(courseTitle))).text();
  assert.ok(coursesHtml.includes('封面资产'), '课程详情应显示封面资产字段');
  assert.ok(coursesHtml.includes(publicAsset.name), '课程详情应显示所选封面资产名称');

  // 越权/不存在的封面资产被拒
  const badTitle = '越权封面测试课-' + Date.now();
  const badCourse = await owner.postForm('/app/courses', {
    title: badTitle,
    target_levels: ['frontline'],
    cover_asset_id: '99999999',
  });
  assert.equal(badCourse.status, 303);
  assert.ok(flashOf(badCourse).err.includes('封面资产不存在或无权使用'), '非法封面资产应被拒：' + flashOf(badCourse).err);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM courses WHERE title = ?', badTitle).n, 0, '被拒课程不应入库');

  // editor 不能用未指派（owner 的）资产做封面
  const edBad = await editor.postForm('/app/courses', {
    title: '编辑器越权封面课-' + Date.now(),
    target_levels: ['frontline'],
    cover_asset_id: String(publicAsset.id),
  });
  assert.equal(edBad.status, 303);
  assert.ok(flashOf(edBad).err.includes('封面资产'), 'editor 选范围外资产做封面应被拒：' + flashOf(edBad).err);
});
