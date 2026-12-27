'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const { audit } = require('../../core/audit');
const { assertPublishable } = require('../../core/publish');
const ui = require('../../core/ui');
const fp = require('../../core/field-policy');
const { assignForm } = require('../../core/assign');
const shareCore = require('../../core/share');

const PAGE_SIZE = 20;
const LEVEL_CODES = ['frontline', 'middle', 'exec'];
const PUBLISH_STATES = ['draft', 'internal', 'public'];
const PUBLISH_LABELS = { draft: '草稿', internal: '内部', public: '对外公开' };

function S(v, max) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return max ? s.slice(0, max) : s;
}

function intOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function boolNum(v) {
  return v === '1' || v === 'on' || v === true || v === 1 ? 1 : 0;
}

function levelsFromInput(v) {
  const arr = Array.isArray(v) ? v : v ? [v] : [];
  const picked = LEVEL_CODES.filter((c) => arr.includes(c));
  return JSON.stringify(picked);
}

function tagsFromInput(v) {
  const list = S(v)
    .split(/[,，、;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return JSON.stringify([...new Set(list)].slice(0, 12));
}

function opt(value, label) {
  return { value: String(value), label };
}

function findCourse(ctx, id) {
  const sc = scopeFilter(ctx, 'course', 'k');
  return (
    db.get(`SELECT k.* FROM courses k WHERE k.id = ? AND k.deleted_at IS NULL AND ${sc.sql}`, id, ...sc.params) || null
  );
}

function priceText(ctx, c) {
  if (!ctx.isOwner) return '—';
  if (!c.show_price) return '按需咨询（未公开）';
  if (c.price_min === null && c.price_max === null) return '—';
  return `${ui.fmtMoney(c.price_min)} – ${ui.fmtMoney(c.price_max)}`;
}

function levelsChecks(valueJson) {
  const picked = ui.parseJson(valueJson, []);
  return LEVEL_CODES.map((c) => ({ value: c, label: ui.levelLabel(c), checked: picked.includes(c) }));
}

function assetCoverOptions(ctx, selectedId) {
  const sc = scopeFilter(ctx, 'asset', 'a');
  const list = db.all(
    `SELECT a.id, a.name, a.type FROM assets a WHERE a.deleted_at IS NULL AND ${sc.sql} ORDER BY a.id DESC`,
    ...sc.params
  );
  const opts = [opt('', '不设置封面')].concat(list.map((a) => opt(a.id, a.name + '（' + ui.statusText(a.type) + '）')));
  if (selectedId && !list.some((a) => a.id === selectedId)) {
    const row = db.get('SELECT id, name, type FROM assets WHERE id = ? AND deleted_at IS NULL', selectedId);
    if (row) opts.push(opt(row.id, row.name + '（' + ui.statusText(row.type) + '）'));
  }
  return opts;
}

function courseFields(ctx, k) {
  const x = k || {};
  const fields = [
    { name: 'title', label: '课程标题', type: 'text', value: x.title || '', required: true },
    { name: 'code', label: '课程编号', type: 'text', value: x.code || '', placeholder: '如 C-OFF-01' },
    { name: 'subtitle', label: '一句话副标题', type: 'text', value: x.subtitle || '' },
    { name: 'summary', label: '课程简介', type: 'textarea', value: x.summary || '', placeholder: '对外公开前必填' },
    { name: 'target_levels', label: '适用学员', type: 'checks', options: levelsChecks(x.target_levels_json) },
    { name: 'duration_min', label: '时长（分钟）', type: 'number', value: x.duration_min === null || x.duration_min === undefined ? '' : String(x.duration_min), min: 0 },
    { name: 'deliverables', label: '交付物', type: 'text', value: x.deliverables || '' },
    { name: 'tags', label: '标签', type: 'text', value: ui.parseJson(x.tags_json, []).join('、'), placeholder: '多个标签用顿号或逗号分隔' },
    { name: 'cover_asset_id', label: '课程封面资产', type: 'select', value: x.cover_asset_id ? String(x.cover_asset_id) : '', options: assetCoverOptions(ctx, x.cover_asset_id), hint: '从资产库选一个资产做封面（可选）' },
  ];
  if (ctx.isOwner) {
    fields.push(
      { name: 'price_min', label: '报价下限（元）', type: 'number', value: x.price_min === null || x.price_min === undefined ? '' : String(x.price_min), min: 0, step: '0.01' },
      { name: 'price_max', label: '报价上限（元）', type: 'number', value: x.price_max === null || x.price_max === undefined ? '' : String(x.price_max), min: 0, step: '0.01' },
      { name: 'show_price', label: '在门户公开报价区间', type: 'checkbox', value: x.show_price === 1, single: true }
    );
  }
  return fields;
}

function nextVersionNo(versions) {
  let major = 1;
  let minor = 0;
  for (const v of versions) {
    const m = /^v?(\d+)\.(\d+)$/i.exec(String(v.version_no || '').trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > major || (a === major && b > minor)) {
      major = a;
      minor = b;
    }
  }
  return 'v' + major + '.' + (minor + 1);
}

function versionForm(k, versions) {
  return {
    title: '新建课纲版本（旧版本保留）',
    action: '/app/courses/' + k.id + '/versions',
    submit: '保存为新版本并设为当前',
    open: false,
    fields: [
      { name: 'version_no', label: '版本号', type: 'text', value: '', placeholder: '如 ' + nextVersionNo(versions) + '（留空自动生成）' },
      { name: 'outline_md', label: '课纲内容', type: 'textarea', value: '', required: true, placeholder: '每行一个要点', rows: 8 },
      { name: 'highlights', label: '课程亮点', type: 'text', value: '' },
      { name: 'change_note', label: '变更说明', type: 'text', value: '', placeholder: '如：补充实操案例' },
    ],
  };
}

function publishActions(ctx, k) {
  if (!ctx.perms.has('courses.course.publish')) return [];
  const id = k.id;
  const base = { action: '/app/courses/' + id + '/publish' };
  if (k.publish_state === 'draft') {
    return [
      Object.assign({ label: '设为内部', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '设为「内部」后内部成员可见，但不会出现在门户。' }, base),
      Object.assign({ label: '发布到门户', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '发布后课程将出现在门户 /courses/' + k.slug + '，确认发布？' }, base),
    ];
  }
  if (k.publish_state === 'internal') {
    return [
      Object.assign({ label: '发布到门户', hidden: { state: 'public' }, cls: 'btn-primary', confirm: '发布后课程将出现在门户 /courses/' + k.slug + '，确认发布？' }, base),
      Object.assign({ label: '退回草稿', hidden: { state: 'draft' }, cls: 'btn-ghost', confirm: '退回草稿后不会对外展示。' }, base),
    ];
  }
  if (k.publish_state === 'public') {
    return [Object.assign({ label: '从门户下线', hidden: { state: 'internal' }, cls: 'btn-ghost', confirm: '下线后门户不再展示该课程，可随时重新发布。' }, base)];
  }
  return [];
}

function coursesPage(ctx, opts) {
  const q = S(opts && opts.q, 80);
  const level = LEVEL_CODES.includes(S(opts && opts.level)) ? S(opts.level) : '';
  const publish = PUBLISH_STATES.includes(S(opts && opts.publish)) ? S(opts.publish) : '';
  const page = Math.max(1, parseInt((opts && opts.page) || '1', 10) || 1);
  const sc = scopeFilter(ctx, 'course', 'k');
  const where = ['k.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(k.title LIKE ? ESCAPE '\\' OR k.code LIKE ? ESCAPE '\\' OR k.subtitle LIKE ? ESCAPE '\\' OR k.summary LIKE ? ESCAPE '\\')");
    params.push(lp, lp, lp, lp);
  }
  if (level) {
    where.push('k.target_levels_json LIKE ?');
    params.push('%"' + level + '"%');
  }
  if (publish) {
    where.push('k.publish_state = ?');
    params.push(publish);
  }
  const wsql = where.join(' AND ');
  const total = db.get(`SELECT COUNT(*) AS n FROM courses k WHERE ${wsql}`, ...params).n;
  const offset = (page - 1) * PAGE_SIZE;
  const courses = db.all(`SELECT k.* FROM courses k WHERE ${wsql} ORDER BY k.sort_order, k.id LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, offset);
  const canWrite = ctx.perms.has('courses.course.write');
  const canVersion = ctx.perms.has('courses.version.write');

  const rows = courses.map((rawCourse) => {
    const k = fp.maskFields(ctx, 'course', rawCourse);
    const versions = db.all('SELECT * FROM course_versions WHERE course_id = ? ORDER BY id DESC', k.id);
    const current = versions.find((v) => v.is_current === 1) || versions[0] || null;
    const tags = ui.parseJson(k.tags_json, []);
    const cover = k.cover_asset_id ? db.get('SELECT name FROM assets WHERE id = ?', k.cover_asset_id) : null;
    const hasPublic = versions.some((v) => v.publish_state === 'public');
    const detail = {
      title: k.title,
      subtitle: [k.code, k.subtitle].filter(Boolean).join(' · ') || '课程卡片',
      fields: [
        ['课程编号', k.code || '—'],
        ['链接标识 slug', k.slug],
        ['适用学员', ui.levelsText(k.target_levels_json)],
        ['时长', k.duration_min ? k.duration_min + ' 分钟' : '—'],
        ['交付物', k.deliverables || '—'],
        ['报价区间', priceText(ctx, k)],
        ['发布态', ui.statusText(k.publish_state)],
        ['课纲版本数', String(versions.length)],
        ['有对外公开的课纲', hasPublic ? '是' : '否'],
        ['标签', tags.join('、') || '—'],
        ['封面资产', cover ? cover.name : '—'],
      ],
      sections: [
        { title: '课程简介', lines: [k.summary || '暂无简介（发布到门户前必填）'] },
        {
          title: '当前课纲' + (current ? '（' + current.version_no + ' · ' + ui.statusText(current.publish_state) + '）' : ''),
          lines: current && current.outline_md ? String(current.outline_md).split('\n') : ['暂无课纲版本'],
        },
        {
          title: '版本历史',
          lines: versions.length
            ? versions.map((v) => `${v.version_no}${v.is_current ? '（当前）' : ''} · ${ui.statusText(v.publish_state)} · ${v.change_note || '无变更说明'} · ${ui.fmtDate(v.created_at)}`)
            : ['暂无版本'],
        },
      ],
    };
    const actions = publishActions(ctx, k);
    if (actions.length) detail.actions = actions;
    const forms = [];
    if (canWrite) {
      forms.push({
        title: '编辑课程卡片',
        action: '/app/courses/' + k.id,
        submit: '保存课程',
        open: true,
        fields: courseFields(ctx, k),
      });
    }
    if (canVersion) forms.push(versionForm(k, versions));
    if (ctx.perms.has('system.share.manage') && k.publish_state !== 'draft') forms.push(shareCore.shareForm('course:' + k.id));
    const af = assignForm(ctx, 'course', k.id, '/app/courses');
    if (af) forms.push(af);
    if (forms.length) detail.forms = forms;
    return {
      id: 'course-' + k.id,
      cells: [
        k.title,
        ui.levelsText(k.target_levels_json),
        k.duration_min ? k.duration_min + ' 分钟' : '—',
        ui.badge(k.publish_state),
        priceText(ctx, k),
        current ? `${current.version_no}${current.is_current ? '（当前）' : ''}` : '—',
        ui.fmtDate(k.updated_at || k.created_at),
      ],
      detail,
    };
  });

  const createData = canWrite
    ? {
        title: '新建课程',
        forms: [
          {
            title: '',
            action: '/app/courses',
            submit: '创建课程',
            open: true,
            fields: [
              { name: 'title', label: '课程标题', type: 'text', value: '', required: true },
              { name: 'slug', label: '链接标识 slug（可选）', type: 'text', value: '', placeholder: '小写字母/数字/短横线，留空自动生成' },
              { name: 'code', label: '课程编号', type: 'text', value: '' },
              { name: 'subtitle', label: '一句话副标题', type: 'text', value: '' },
              { name: 'summary', label: '课程简介', type: 'textarea', value: '' },
              { name: 'target_levels', label: '适用学员', type: 'checks', options: levelsChecks('[]') },
              { name: 'duration_min', label: '时长（分钟）', type: 'number', value: '', min: 0 },
              { name: 'deliverables', label: '交付物', type: 'text', value: '' },
              { name: 'tags', label: '标签', type: 'text', value: '' },
              { name: 'cover_asset_id', label: '课程封面资产', type: 'select', value: '', options: assetCoverOptions(ctx, null), hint: '从资产库选一个资产做封面（可选）' },
            ].concat(
              ctx.isOwner
                ? [
                    { name: 'price_min', label: '报价下限（元）', type: 'number', value: '', min: 0, step: '0.01' },
                    { name: 'price_max', label: '报价上限（元）', type: 'number', value: '', min: 0, step: '0.01' },
                    { name: 'show_price', label: '在门户公开报价区间', type: 'checkbox', value: false, single: true },
                  ]
                : []
            ),
          },
        ],
      }
    : null;

  const query = { q, level, publish };
  return {
    title: '课程产品库',
    moduleCode: 'M03',
    headerIcon: 'book',
    subtitle: '课程卡片、适用层级、课纲版本与发布态（发布前自动校验必填项）',
    primary: canWrite ? { label: '新建课程', create: createData } : null,
    filters: {
      action: '/app/courses',
      q,
      selects: [
        { name: 'level', label: '适用学员', value: level, options: [opt('', '全部层级')].concat(LEVEL_CODES.map((c) => opt(c, ui.levelLabel(c)))) },
        { name: 'publish', label: '发布态', value: publish, options: [opt('', '全部发布态')].concat(PUBLISH_STATES.map((c) => opt(c, PUBLISH_LABELS[c]))) },
      ],
      resetHref: '/app/courses',
    },
    columns: ['课程', '适用层级', '时长', '发布态', '报价区间', '当前版本', '更新时间'],
    rows,
    total,
    pager: ui.buildPager('/app/courses', query, page, total, PAGE_SIZE),
    empty: { title: '还没有课程', hint: '把主讲的课程建进来，打上适用层级标签，后续排期与门户都从这里取。', filtered: !!(q || level || publish) },
  };
}

/* -------------------- 写操作 -------------------- */

function pickCourse(row) {
  return {
    code: row.code,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    target_levels_json: row.target_levels_json,
    duration_min: row.duration_min,
    deliverables: row.deliverables,
    price_min: row.price_min,
    price_max: row.price_max,
    show_price: row.show_price,
    tags_json: row.tags_json,
    cover_asset_id: row.cover_asset_id,
    publish_state: row.publish_state,
  };
}

function uniqueSlug(title, requested) {
  let base = S(requested, 60)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!base) {
    const fromTitle = S(title, 60)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    base = fromTitle.length >= 3 ? fromTitle.slice(0, 40) : 'course-' + Date.now().toString(36);
  }
  let slug = base;
  let i = 2;
  while (db.get('SELECT id FROM courses WHERE slug = ?', slug)) {
    slug = base + '-' + i;
    i += 1;
  }
  return slug;
}

function applyCourseInput(ctx, body, existing) {
  const x = existing || {};
  const next = {
    code: S(body.code, 40) || null,
    title: S(body.title, 160),
    subtitle: S(body.subtitle, 200) || null,
    summary: S(body.summary, 2000) || null,
    target_levels_json: levelsFromInput(body.target_levels),
    duration_min: intOrNull(body.duration_min),
    deliverables: S(body.deliverables, 500) || null,
    tags_json: tagsFromInput(body.tags),
  };
  let coverAssetId = existing ? existing.cover_asset_id : null;
  if (body.cover_asset_id !== undefined) {
    const raw = S(body.cover_asset_id);
    if (!raw) {
      coverAssetId = null;
    } else {
      const aid = Number(raw);
      const asc = scopeFilter(ctx, 'asset', 'a');
      const asset =
        /^\d+$/.test(raw) &&
        db.get(`SELECT a.id FROM assets a WHERE a.id = ? AND a.deleted_at IS NULL AND ${asc.sql}`, aid, ...asc.params);
      if (!asset) return { ok: false, msg: '所选封面资产不存在或无权使用' };
      coverAssetId = aid;
    }
  }
  next.cover_asset_id = coverAssetId;
  if (ctx.isOwner) {
    next.price_min = numOrNull(body.price_min);
    next.price_max = numOrNull(body.price_max);
    next.show_price = boolNum(body.show_price);
  } else if (existing) {
    next.price_min = existing.price_min;
    next.price_max = existing.price_max;
    next.show_price = existing.show_price;
  } else {
    next.price_min = null;
    next.price_max = null;
    next.show_price = 0;
  }
  return { ok: true, data: next };
}

function createCourse(ctx, body, ip) {
  const applied = applyCourseInput(ctx, body || {}, null);
  if (!applied.ok) return applied;
  const next = applied.data;
  if (!next.title) return { ok: false, msg: '请填写课程标题' };
  const slug = uniqueSlug(next.title, body && body.slug);
  const now = new Date().toISOString();
  const res = db.run(
    `INSERT INTO courses(code, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, price_min, price_max, show_price, cover_asset_id, tags_json, status, publish_state, created_by, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    next.code,
    slug,
    next.title,
    next.subtitle,
    next.summary,
    next.target_levels_json,
    next.duration_min,
    next.deliverables,
    next.price_min,
    next.price_max,
    next.show_price,
    next.cover_asset_id,
    next.tags_json,
    'active',
    'draft',
    ctx.user.id,
    now
  );
  const id = Number(res.lastInsertRowid);
  const row = db.get('SELECT * FROM courses WHERE id = ?', id);
  audit(ctx, 'course.create', 'course', id, null, pickCourse(row), ip);
  return { ok: true, id, msg: '课程「' + next.title + '」已创建（草稿，slug: ' + slug + '）' };
}

function updateCourse(ctx, id, body, ip) {
  const before = findCourse(ctx, id);
  if (!before) return { ok: false, code: 403, msg: '课程不存在或无权修改' };
  const applied = applyCourseInput(ctx, body || {}, before);
  if (!applied.ok) return applied;
  const next = applied.data;
  if (!next.title) return { ok: false, msg: '请填写课程标题' };
  db.run(
    `UPDATE courses SET code=?, title=?, subtitle=?, summary=?, target_levels_json=?, duration_min=?, deliverables=?, price_min=?, price_max=?, show_price=?, cover_asset_id=?, tags_json=?, updated_at=? WHERE id=?`,
    next.code,
    next.title,
    next.subtitle,
    next.summary,
    next.target_levels_json,
    next.duration_min,
    next.deliverables,
    next.price_min,
    next.price_max,
    next.show_price,
    next.cover_asset_id,
    next.tags_json,
    new Date().toISOString(),
    id
  );
  const after = db.get('SELECT * FROM courses WHERE id = ?', id);
  audit(ctx, 'course.update', 'course', id, pickCourse(before), pickCourse(after), ip);
  return { ok: true, id, msg: '课程「' + next.title + '」已保存' };
}

function createVersion(ctx, courseId, body, ip) {
  const course = findCourse(ctx, courseId);
  if (!course) return { ok: false, code: 403, msg: '课程不存在或无权操作' };
  if (!ctx.perms.has('courses.version.write')) return { ok: false, code: 403, msg: '当前账号没有维护课纲版本的权限' };
  const outline = S(body.outline_md, 20000);
  if (!outline) return { ok: false, msg: '课纲内容不能为空' };
  const versions = db.all('SELECT * FROM course_versions WHERE course_id = ? ORDER BY id DESC', courseId);
  const versionNo = S(body.version_no, 20) || nextVersionNo(versions);
  if (versions.some((v) => v.version_no === versionNo)) {
    return { ok: false, msg: '版本号 ' + versionNo + ' 已存在，请换一个' };
  }
  let id;
  db.tx(() => {
    db.run('UPDATE course_versions SET is_current = 0 WHERE course_id = ?', courseId);
    const res = db.run(
      `INSERT INTO course_versions(course_id, version_no, outline_md, highlights, change_note, publish_state, is_current, created_by)
       VALUES (?,?,?,?,?,?,1,?)`,
      courseId,
      versionNo,
      outline,
      S(body.highlights, 500) || null,
      S(body.change_note, 300) || null,
      'draft',
      ctx.user.id
    );
    id = Number(res.lastInsertRowid);
    db.run('UPDATE courses SET updated_at = ? WHERE id = ?', new Date().toISOString(), courseId);
  });
  const row = db.get('SELECT * FROM course_versions WHERE id = ?', id);
  audit(ctx, 'course.version.create', 'course_version', id, null, { course_id: courseId, version_no: versionNo, is_current: 1, publish_state: 'draft' }, ip);
  return { ok: true, id, msg: '已新建课纲版本 ' + versionNo + ' 并设为当前（旧版本保留）' };
}

function setPublish(ctx, courseId, body, ip) {
  if (!ctx.perms.has('courses.course.publish')) {
    return { ok: false, code: 403, msg: '只有持有发布权限的账号（主理人）可以切换发布态' };
  }
  const course = findCourse(ctx, courseId);
  if (!course) return { ok: false, code: 403, msg: '课程不存在或无权操作' };
  const target = S(body.state);
  if (!PUBLISH_STATES.includes(target)) return { ok: false, code: 400, msg: '目标发布态不正确' };
  const from = course.publish_state;
  if (from === target) return { ok: false, msg: '课程已经是「' + PUBLISH_LABELS[target] + '」状态' };
  if (from === 'public' && target === 'draft') {
    return { ok: false, msg: '对外公开的课程请先「下线」为内部，再退回草稿' };
  }
  const current = db.get('SELECT * FROM course_versions WHERE course_id = ? ORDER BY is_current DESC, id DESC LIMIT 1', courseId);
  if (target === 'public') {
    const check = assertPublishable('course', {
      title: course.title,
      summary: course.summary,
      outline_md: current ? current.outline_md : '',
    });
    if (!check.ok) return { ok: false, msg: '发布被拒：' + check.message };
  }
  const now = new Date().toISOString();
  db.tx(() => {
    db.run('UPDATE courses SET publish_state = ?, updated_at = ? WHERE id = ?', target, now, courseId);
    if (current) {
      if (target === 'public') db.run("UPDATE course_versions SET publish_state = 'public' WHERE id = ?", current.id);
      else if (from === 'public' && target === 'internal') {
        db.run("UPDATE course_versions SET publish_state = 'internal' WHERE id = ? AND publish_state = 'public'", current.id);
      }
    }
  });
  audit(ctx, 'course.publish', 'course', courseId, { publish_state: from }, { publish_state: target, version_id: current ? current.id : null }, ip);
  return { ok: true, id: courseId, msg: '课程发布态已从「' + PUBLISH_LABELS[from] + '」切为「' + PUBLISH_LABELS[target] + '」' };
}

module.exports = {
  PAGE_SIZE,
  PUBLISH_STATES,
  PUBLISH_LABELS,
  coursesPage,
  createCourse,
  updateCourse,
  createVersion,
  setPublish,
  findCourse,
};
