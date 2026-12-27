'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../../db/connection');
const { ROOT } = require('../../core/env');
const { scopeFilter } = require('../../core/scope');
const { audit } = require('../../core/audit');
const ui = require('../../core/ui');
const shareCore = require('../../core/share');
const { assignForm } = require('../../core/assign');

const PAGE_SIZE = 20;
const TYPES = ['ppt', 'doc', 'pdf', 'img', 'video', 'link'];
const PUBLISH_STATES = ['draft', 'internal', 'public'];
const PUBLISH_LABELS = { draft: '草稿', internal: '内部', public: '对外公开' };
const UPLOAD_ROOT = path.join(ROOT, 'storage', 'uploads');

const EXT_TYPE = {
  ppt: 'ppt', pptx: 'ppt',
  doc: 'doc', docx: 'doc', xls: 'doc', xlsx: 'doc', txt: 'doc', md: 'doc', csv: 'doc',
  pdf: 'pdf',
  png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', svg: 'img',
  mp4: 'video', mov: 'video', webm: 'video',
};
const ALLOWED_TEXT = 'ppt/pptx、doc/docx/xls/xlsx/txt/md、pdf、png/jpg/jpeg/gif/webp、mp4/mov/webm';

function maxMb() {
  const n = Number(process.env.UPLOAD_MAX_MB || 100);
  return Number.isFinite(n) && n > 0 ? n : 100;
}

function maxBytes() {
  return maxMb() * 1024 * 1024;
}

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function opt(value, label) {
  return { value: String(value), label };
}

function tagsFromInput(v) {
  const list = S(v)
    .split(/[,，、;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return JSON.stringify([...new Set(list)].slice(0, 12));
}

function boolNum(v) {
  return v === '1' || v === 'on' || v === true || v === 1 ? 1 : 0;
}

function scopeAsset(ctx, id) {
  const sc = scopeFilter(ctx, 'asset', 'a');
  return db.get(`SELECT a.* FROM assets a WHERE a.id = ? AND ${sc.sql}`, id, ...sc.params) || null;
}

function findAsset(ctx, id) {
  const row = scopeAsset(ctx, id);
  return row && !row.deleted_at ? row : null;
}

function assetLinks(assetId) {
  return db.all(
    `SELECT al.resource_type, al.resource_id, COALESCE(k.title, d.title, ca.title, '') AS res_title
     FROM asset_links al
     LEFT JOIN courses k ON al.resource_type = 'course' AND k.id = al.resource_id
     LEFT JOIN deliveries d ON al.resource_type = 'delivery' AND d.id = al.resource_id
     LEFT JOIN cases ca ON al.resource_type = 'case' AND ca.id = al.resource_id
     WHERE al.asset_id = ?`,
    assetId
  );
}

function linkableOptions(ctx) {
  const opts = [];
  const ksc = scopeFilter(ctx, 'course', 'k');
  for (const k of db.all(`SELECT k.id, k.title FROM courses k WHERE k.deleted_at IS NULL AND ${ksc.sql} ORDER BY k.sort_order, k.id`, ...ksc.params)) {
    opts.push(opt('course:' + k.id, '课程 · ' + k.title));
  }
  const dsc = scopeFilter(ctx, 'delivery', 'd');
  for (const d of db.all(`SELECT d.id, d.title FROM deliveries d WHERE d.deleted_at IS NULL AND ${dsc.sql} ORDER BY d.id DESC`, ...dsc.params)) {
    opts.push(opt('delivery:' + d.id, '场次 · ' + d.title));
  }
  if (ctx.isOwner) {
    for (const c of db.all('SELECT id, title FROM cases WHERE deleted_at IS NULL ORDER BY sort_order, id')) {
      opts.push(opt('case:' + c.id, '案例 · ' + c.title));
    }
  }
  return opts.length ? opts : [opt('', '暂无可关联对象')];
}

function publishActions(ctx, a) {
  if (!ctx.perms.has('assets.asset.publish')) return [];
  const base = { action: '/app/assets/' + a.id + '/publish' };
  if (a.publish_state === 'draft') {
    return [
      Object.assign({ label: '设为内部', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '设为内部后内部成员可见，但不会出现在门户。' }, base),
      Object.assign({ label: '设为公开', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '设为公开后资产将出现在门户的「公开资料」区，确认公开？' }, base),
    ];
  }
  if (a.publish_state === 'internal') {
    return [
      Object.assign({ label: '设为公开', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '设为公开后资产将出现在门户的「公开资料」区，确认公开？' }, base),
      Object.assign({ label: '退回草稿', hidden: { state: 'draft' }, cls: 'btn-ghost', confirm: '退回草稿后只有主理人与创建人可见。' }, base),
    ];
  }
  if (a.publish_state === 'public') {
    return [Object.assign({ label: '下线为内部', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '下线后门户不再展示该资产，可随时重新公开。' }, base)];
  }
  return [];
}

function assetFields(ctx, a) {
  const fields = [
    { name: 'name', label: '资产名称', type: 'text', value: a.name || '', required: true },
    { name: 'tags', label: '标签', type: 'text', value: ui.parseJson(a.tags_json, []).join('、'), placeholder: '多个标签用顿号或逗号分隔' },
  ];
  if (a.type === 'link') {
    fields.push({ name: 'external_url', label: '外链地址', type: 'text', value: a.external_url || '', required: true, placeholder: 'https://…' });
  }
  return fields;
}

function assetsPage(ctx, opts) {
  const o = opts || {};
  const q = S(o.q, 80);
  const type = TYPES.includes(S(o.type)) ? S(o.type) : '';
  const publish = PUBLISH_STATES.includes(S(o.publish)) ? S(o.publish) : '';
  const tag = S(o.tag, 40);
  const page = Math.max(1, parseInt(o.page || '1', 10) || 1);
  const sc = scopeFilter(ctx, 'asset', 'a');
  const where = ['a.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(a.name LIKE ? ESCAPE '\\' OR a.tags_json LIKE ? ESCAPE '\\' OR a.storage_path LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp);
  }
  if (type) {
    where.push('a.type = ?');
    params.push(type);
  }
  if (publish) {
    where.push('a.publish_state = ?');
    params.push(publish);
  }
  if (tag) {
    where.push('a.tags_json LIKE ?');
    params.push('%"' + tag.replace(/"/g, '') + '"%');
  }
  const wsql = where.join(' AND ');
  const total = Number(db.get(`SELECT COUNT(*) AS n FROM assets a WHERE ${wsql}`, ...params).n);
  const offset = (page - 1) * PAGE_SIZE;
  const list = db.all(`SELECT a.* FROM assets a WHERE ${wsql} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offset);

  const canWrite = ctx.perms.has('assets.asset.write');
  const canPublish = ctx.perms.has('assets.asset.publish');
  const canDelete = ctx.perms.has('assets.asset.delete');

  const tagSet = new Set();
  for (const row of db.all(`SELECT a.tags_json FROM assets a WHERE a.deleted_at IS NULL AND ${sc.sql}`, ...sc.params)) {
    for (const t of ui.parseJson(row.tags_json, [])) tagSet.add(String(t));
  }

  const rows = list.map((a) => {
    const tags = ui.parseJson(a.tags_json, []);
    const links = assetLinks(a.id);
    const detail = {
      title: a.name,
      subtitle: `${ui.statusText(a.type)} · ${ui.statusText(a.publish_state)}`,
      fields: [
        ['类型', ui.statusText(a.type)],
        ['大小', a.type === 'link' ? '—' : ui.fmtBytes(a.size_bytes)],
        ['发布态', ui.statusText(a.publish_state)],
        ['标签', tags.join('、') || '—'],
        ['外链地址', a.external_url || '—'],
        ['存储路径', a.storage_path ? 'storage/uploads/' + a.storage_path : '（未落盘：演示数据或外链资产）'],
        ['上传时间', ui.fmtDateTime(a.created_at)],
      ],
      sections: [
        {
          title: `关联对象（${links.length}）`,
          lines: links.length
            ? links.map((x) => `${x.resource_type === 'course' ? '课程' : x.resource_type === 'delivery' ? '场次' : '案例'} · ${x.res_title || '#' + x.resource_id}`)
            : ['暂未关联'],
        },
      ],
    };
    const actions = publishActions(ctx, a);
    if (canDelete) {
      actions.push({
        label: '删除',
        action: '/app/assets/' + a.id + '/delete',
        hidden: {},
        cls: 'btn-ghost',
        confirm: '删除后进入回收站，30 天内可恢复。确认删除「' + a.name + '」？',
      });
    }
    if (actions.length) detail.actions = actions;
    const forms = [];
    if (canWrite) {
      forms.push({ title: '编辑资产信息', action: '/app/assets/' + a.id, submit: '保存资产', open: true, fields: assetFields(ctx, a) });
      forms.push({
        title: '关联到课程 / 场次 / 案例',
        action: '/app/assets/' + a.id + '/links',
        submit: '添加关联',
        fields: [{ name: 'resource', label: '选择关联对象', type: 'select', value: '', options: linkableOptions(ctx) }],
      });
      if (links.length) {
        forms.push({
          title: '取消关联',
          action: '/app/assets/' + a.id + '/links/delete',
          submit: '取消所选关联',
          confirm: '取消关联后不影响资产本身，确认取消？',
          fields: [
            {
              name: 'resource',
              label: '选择要取消的关联',
              type: 'select',
              value: '',
              options: links.map((x) =>
                opt(x.resource_type + ':' + x.resource_id, `${x.resource_type === 'course' ? '课程' : x.resource_type === 'delivery' ? '场次' : '案例'} · ${x.res_title || '#' + x.resource_id}`)
              ),
            },
          ],
        });
      }
    }
    if (ctx.perms.has('system.share.manage') && a.publish_state !== 'draft') forms.push(shareCore.shareForm('asset:' + a.id));
    const af = assignForm(ctx, 'asset', a.id, '/app/assets');
    if (af) forms.push(af);
    if (forms.length) detail.forms = forms;
    return {
      id: 'asset-' + a.id,
      cells: [
        a.name,
        ui.statusText(a.type),
        a.type === 'link' ? '链接' : ui.fmtBytes(a.size_bytes),
        ui.badge(a.publish_state),
        tags.join('、') || '—',
        ui.fmtDate(a.created_at),
      ],
      detail,
    };
  });

  const query = { q, type, publish, tag };
  return {
    title: '资产库',
    moduleCode: 'M04',
    headerIcon: 'folder',
    subtitle: '课件、课纲、图片、视频与链接；上传落盘到 storage/uploads，发布态决定对外可见',
    tabs: ctx.perms.has('assets.recycle.manage')
      ? [
          { label: '资产库', href: '/app/assets', active: true },
          { label: '回收站', href: '/app/assets/recycle', active: false },
        ]
      : null,
    primary: canWrite ? { label: '上传资产', href: '/app/assets/upload' } : null,
    filters: {
      action: '/app/assets',
      q,
      selects: [
        { name: 'type', label: '类型', value: type, options: [opt('', '全部类型')].concat(TYPES.map((t) => opt(t, ui.statusText(t)))) },
        { name: 'publish', label: '发布态', value: publish, options: [opt('', '全部发布态')].concat(PUBLISH_STATES.map((p) => opt(p, PUBLISH_LABELS[p]))) },
        { name: 'tag', label: '标签', value: tag, options: [opt('', '全部标签')].concat([...tagSet].sort().map((t) => opt(t, t))) },
      ],
      resetHref: '/app/assets',
    },
    columns: ['名称', '类型', '大小', '发布态', '标签', '上传时间'],
    rows,
    total,
    pager: ui.buildPager('/app/assets', query, page, total, PAGE_SIZE),
    empty: { title: '还没有资产', hint: '课件、课纲、现场照片都可以放进来，再关联到课程或场次。', filtered: !!(q || type || publish || tag) },
  };
}

function uploadPage(ctx) {
  return {
    title: '上传资产',
    moduleCode: 'M04',
    headerIcon: 'folder',
    subtitle: `文件保存为 storage/uploads/YYYY/MM/<uuid>.<扩展名>；单文件不超过 ${maxMb()}MB；外链只记录 URL 不抓取`,
    maxMb: maxMb(),
    allowedText: ALLOWED_TEXT,
  };
}

/* -------------------- 上传与写操作 -------------------- */

function saveUploadedAsset(ctx, body, file, ip) {
  const b = body || {};
  const mode = S(b.mode) === 'link' ? 'link' : 'file';
  const tags = tagsFromInput(b.tags);
  let rec;
  if (mode === 'link') {
    const name = S(b.name, 160);
    const url = S(b.external_url, 500);
    if (!name) return { ok: false, code: 400, msg: '请填写资产名称' };
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, code: 400, msg: '外链地址必须以 http:// 或 https:// 开头' };
    rec = { name, type: 'link', storage_path: null, external_url: url, size_bytes: null, mime: null, tags_json: tags };
  } else {
    if (!file || !file.buffer || !file.size) return { ok: false, code: 400, msg: '请选择要上传的文件' };
    const original = String(file.originalname || '').slice(0, 200);
    const ext = path.extname(original).toLowerCase();
    const extKey = ext.replace(/^\./, '');
    const type = EXT_TYPE[extKey];
    if (!type) {
      return {
        ok: false,
        code: 400,
        msg: `不支持的文件类型「${ext || '无扩展名'}」：仅支持 ${ALLOWED_TEXT}`,
      };
    }
    if (file.size > maxBytes()) {
      return { ok: false, code: 400, msg: `文件超过大小上限（${maxMb()}MB）` };
    }
    const name = S(b.name, 160) || original.slice(0, 160);
    const now = new Date();
    const rel = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}${ext}`;
    const abs = path.join(UPLOAD_ROOT, rel);
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, file.buffer);
    } catch (err) {
      return { ok: false, code: 400, msg: '文件保存失败：' + err.message };
    }
    rec = {
      name,
      type,
      storage_path: rel,
      external_url: null,
      size_bytes: file.size,
      mime: file.mimetype || null,
      tags_json: tags,
    };
  }
  const res = db.run(
    `INSERT INTO assets(name, type, storage_path, external_url, size_bytes, mime, tags_json, publish_state, owner_id, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    rec.name,
    rec.type,
    rec.storage_path,
    rec.external_url,
    rec.size_bytes,
    rec.mime,
    rec.tags_json,
    'draft',
    ctx.user.id,
    ctx.user.id
  );
  const id = Number(res.lastInsertRowid);
  if (!ctx.isOwner) {
    db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', ctx.user.id, 'asset', id, ctx.user.id);
  }
  audit(ctx, 'asset.upload', 'asset', id, null, { name: rec.name, type: rec.type, storage_path: rec.storage_path, publish_state: 'draft' }, ip);
  return { ok: true, id, msg: '已上传资产「' + rec.name + '」（草稿，发布态 draft' + (rec.storage_path ? '，存储于 ' + rec.storage_path : '，外链') + '）' };
}

function updateAsset(ctx, id, body, ip) {
  const before = findAsset(ctx, id);
  if (!before) return { ok: false, code: 403, msg: '资产不存在或无权修改' };
  const b = body || {};
  const name = S(b.name, 160);
  if (!name) return { ok: false, msg: '请填写资产名称' };
  let externalUrl = before.external_url;
  if (before.type === 'link') {
    externalUrl = S(b.external_url, 500);
    if (!/^https?:\/\/[^\s]+$/i.test(externalUrl)) return { ok: false, msg: '外链地址必须以 http:// 或 https:// 开头' };
  }
  const tags = tagsFromInput(b.tags);
  db.run(
    'UPDATE assets SET name = ?, external_url = ?, tags_json = ?, updated_at = ? WHERE id = ?',
    name,
    externalUrl,
    tags,
    new Date().toISOString(),
    id
  );
  audit(ctx, 'asset.update', 'asset', id, { name: before.name, tags_json: before.tags_json, external_url: before.external_url }, { name, tags_json: tags, external_url: externalUrl }, ip);
  return { ok: true, id, msg: '资产「' + name + '」已保存' };
}

function setAssetPublish(ctx, id, body, ip) {
  if (!ctx.perms.has('assets.asset.publish')) return { ok: false, code: 403, msg: '只有主理人可以切换资产发布态' };
  const a = findAsset(ctx, id);
  if (!a) return { ok: false, code: 403, msg: '资产不存在或无权操作' };
  const target = S(body && body.state);
  if (!PUBLISH_STATES.includes(target)) return { ok: false, code: 400, msg: '目标发布态不正确' };
  if (a.publish_state === target) return { ok: false, msg: '资产已经是「' + PUBLISH_LABELS[target] + '」状态' };
  if (a.publish_state === 'public' && target === 'draft') return { ok: false, msg: '对外公开的资产请先「下线为内部」，再退回草稿' };
  db.run('UPDATE assets SET publish_state = ?, updated_at = ? WHERE id = ?', target, new Date().toISOString(), id);
  audit(ctx, 'asset.publish', 'asset', id, { publish_state: a.publish_state }, { publish_state: target }, ip);
  return { ok: true, id, msg: '资产发布态已从「' + PUBLISH_LABELS[a.publish_state] + '」切为「' + PUBLISH_LABELS[target] + '」' };
}

function deleteAsset(ctx, id, ip) {
  if (!ctx.perms.has('assets.asset.delete')) return { ok: false, code: 403, msg: '当前账号没有删除资产的权限' };
  const a = findAsset(ctx, id);
  if (!a) return { ok: false, code: 403, msg: '资产不存在或无权删除' };
  const now = new Date().toISOString();
  db.run('UPDATE assets SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
  audit(ctx, 'asset.delete', 'asset', id, { name: a.name, publish_state: a.publish_state }, { deleted: true }, ip);
  return { ok: true, id, msg: '资产「' + a.name + '」已删除，进入回收站（30 天内可恢复）' };
}

function recycleDays() {
  const row = db.get("SELECT value FROM settings WHERE key = 'recycle_days'");
  const n = row ? Number(row.value) : 30;
  return Number.isFinite(n) && n > 0 ? n : 30;
}

function recyclePage(ctx) {
  const days = recycleDays();
  const sc = scopeFilter(ctx, 'asset', 'a');
  const list = db.all(
    `SELECT a.* FROM assets a WHERE a.deleted_at IS NOT NULL AND ${sc.sql} ORDER BY a.deleted_at DESC`,
    ...sc.params
  );
  const now = Date.now();
  const rows = list.map((a) => {
    const elapsed = Math.floor((now - new Date(a.deleted_at).getTime()) / 86400000);
    const left = Math.max(0, days - elapsed);
    return {
      id: a.id,
      name: a.name,
      typeText: ui.statusText(a.type),
      sizeText: a.type === 'link' ? '链接' : ui.fmtBytes(a.size_bytes),
      deletedText: ui.fmtDateTime(a.deleted_at),
      left,
    };
  });
  return {
    title: '资产回收站',
    moduleCode: 'M04',
    headerIcon: 'folder',
    subtitle: `已删除的资产保留 ${days} 天，可随时恢复到资产库`,
    tabs: [
      { label: '资产库', href: '/app/assets', active: false },
      { label: '回收站', href: '/app/assets/recycle', active: true },
    ],
    rows,
    days,
  };
}

function restoreAsset(ctx, id, ip) {
  if (!ctx.perms.has('assets.recycle.manage')) return { ok: false, code: 403, msg: '只有主理人可以管理回收站' };
  const row = db.get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NOT NULL', id);
  if (!row) return { ok: false, code: 400, msg: '回收站里没有这个资产' };
  const now = new Date().toISOString();
  db.run('UPDATE assets SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, id);
  audit(ctx, 'asset.restore', 'asset', id, { deleted_at: row.deleted_at }, { deleted_at: null }, ip);
  return { ok: true, id, msg: '资产「' + row.name + '」已恢复到资产库' };
}

function parseResource(raw) {
  const m = /^(course|delivery|case):(\d+)$/.exec(S(raw));
  if (!m) return null;
  return { type: m[1], id: Number(m[2]) };
}

function resourceVisible(ctx, type, id) {
  const map = {
    course: { table: 'courses', alias: 'k', scope: 'course' },
    delivery: { table: 'deliveries', alias: 'd', scope: 'delivery' },
    case: { table: 'cases', alias: 'c', scope: 'case' },
  };
  const cfg = map[type];
  if (!cfg) return null;
  const sc = scopeFilter(ctx, cfg.scope, cfg.alias);
  return (
    db.get(
      `SELECT ${cfg.alias}.id, ${cfg.alias}.title FROM ${cfg.table} ${cfg.alias} WHERE ${cfg.alias}.id = ? AND ${cfg.alias}.deleted_at IS NULL AND ${sc.sql}`,
      id,
      ...sc.params
    ) || null
  );
}

function resourceLabel(type) {
  return type === 'course' ? '课程' : type === 'delivery' ? '场次' : '案例';
}

function addAssetLink(ctx, assetId, body, ip) {
  const a = findAsset(ctx, assetId);
  if (!a) return { ok: false, code: 403, msg: '资产不存在或无权操作' };
  const res = parseResource(body && body.resource);
  if (!res) return { ok: false, msg: '请选择要关联的课程 / 场次 / 案例' };
  const target = resourceVisible(ctx, res.type, res.id);
  if (!target) return { ok: false, msg: '所选对象不存在或无权关联' };
  const exists = db.get('SELECT 1 AS ok FROM asset_links WHERE asset_id = ? AND resource_type = ? AND resource_id = ?', assetId, res.type, res.id);
  if (exists) return { ok: false, msg: '已经关联过' + resourceLabel(res.type) + '「' + target.title + '」' };
  db.run('INSERT INTO asset_links(asset_id, resource_type, resource_id) VALUES (?,?,?)', assetId, res.type, res.id);
  audit(ctx, 'asset.link.add', 'asset', assetId, null, { resource_type: res.type, resource_id: res.id }, ip);
  return { ok: true, msg: '已关联到' + resourceLabel(res.type) + '「' + target.title + '」' };
}

function removeAssetLink(ctx, assetId, body, ip) {
  const a = findAsset(ctx, assetId);
  if (!a) return { ok: false, code: 403, msg: '资产不存在或无权操作' };
  const res = parseResource(body && body.resource);
  if (!res) return { ok: false, msg: '请选择要取消的关联' };
  const before = db.get('SELECT 1 AS ok FROM asset_links WHERE asset_id = ? AND resource_type = ? AND resource_id = ?', assetId, res.type, res.id);
  if (!before) return { ok: false, msg: '该关联不存在' };
  db.run('DELETE FROM asset_links WHERE asset_id = ? AND resource_type = ? AND resource_id = ?', assetId, res.type, res.id);
  audit(ctx, 'asset.link.remove', 'asset', assetId, { resource_type: res.type, resource_id: res.id }, null, ip);
  return { ok: true, msg: '已取消关联' };
}

/* -------------------- 下载 -------------------- */

function downloadInfo(ctx, id) {
  const row = scopeAsset(ctx, id);
  if (!row) return { ok: false, code: 403, msg: '资产不存在或无权下载' };
  if (row.deleted_at) return { ok: false, code: 404, msg: '资产已删除，不能下载' };
  if (row.type === 'link') {
    if (!row.external_url || !/^https?:\/\//i.test(row.external_url)) {
      return { ok: false, code: 404, msg: '外链地址无效' };
    }
    return { ok: true, link: true, url: row.external_url };
  }
  if (!row.storage_path) return { ok: false, code: 404, msg: '文件尚未落盘（演示数据），无法下载' };
  const abs = path.join(UPLOAD_ROOT, String(row.storage_path));
  if (!abs.startsWith(UPLOAD_ROOT + path.sep)) return { ok: false, code: 403, msg: '非法的存储路径' };
  if (!fs.existsSync(abs)) return { ok: false, code: 404, msg: '文件不存在于存储目录' };
  const ext = path.extname(abs);
  const downloadName = ext && !row.name.toLowerCase().endsWith(ext.toLowerCase()) ? row.name + ext : row.name;
  return { ok: true, link: false, abs, name: downloadName, mime: row.mime || undefined };
}

/** 门户公开资产：只有 public 且未删除 */
function listPublicAssets() {
  return db.all(
    `SELECT id, name, type, size_bytes, tags_json, created_at, updated_at
     FROM assets WHERE deleted_at IS NULL AND publish_state = 'public'
     ORDER BY CASE WHEN type = 'img' THEN 0 ELSE 1 END, id`
  );
}

module.exports = {
  PAGE_SIZE,
  TYPES,
  PUBLISH_STATES,
  PUBLISH_LABELS,
  UPLOAD_ROOT,
  maxMb,
  maxBytes,
  assetsPage,
  uploadPage,
  saveUploadedAsset,
  updateAsset,
  setAssetPublish,
  deleteAsset,
  recyclePage,
  restoreAsset,
  addAssetLink,
  removeAssetLink,
  downloadInfo,
  listPublicAssets,
  findAsset,
};
