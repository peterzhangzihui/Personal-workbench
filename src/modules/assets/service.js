'use strict';
const db = require('../../db/connection');
const { scopeFilter } = require('../../core/scope');
const ui = require('../../core/ui');

function assetsPage(ctx, opts) {
  const sc = scopeFilter(ctx, 'asset', 'a');
  const q = opts && opts.q ? String(opts.q).trim().slice(0, 80) : '';
  const where = ['a.deleted_at IS NULL', sc.sql];
  const params = [...sc.params];
  if (q) {
    const lp = ui.likeParam(q);
    where.push("(a.name LIKE ? ESCAPE '\\' OR a.tags_json LIKE ? ESCAPE '\\')");
    params.push(lp, lp);
  }
  const assets = db.all(`SELECT a.* FROM assets a WHERE ${where.join(' AND ')} ORDER BY a.id DESC`, ...params);
  const rows = assets.map((a) => {
    const tags = ui.parseJson(a.tags_json, []);
    const links = db.all(
      `SELECT al.resource_type, al.resource_id,
              COALESCE(k.title, d.title, c.title, '') AS res_title
       FROM asset_links al
       LEFT JOIN courses k ON al.resource_type = 'course' AND k.id = al.resource_id
       LEFT JOIN deliveries d ON al.resource_type = 'delivery' AND d.id = al.resource_id
       LEFT JOIN cases c ON al.resource_type = 'case' AND c.id = al.resource_id
       WHERE al.asset_id = ?`,
      a.id
    );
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
      detail: {
        title: a.name,
        subtitle: `${ui.statusText(a.type)} · ${ui.statusText(a.publish_state)}`,
        fields: [
          ['类型', ui.statusText(a.type)],
          ['大小', a.type === 'link' ? '—' : ui.fmtBytes(a.size_bytes)],
          ['发布态', ui.statusText(a.publish_state)],
          ['标签', tags.join('、') || '—'],
          ['外链地址', a.external_url || '—'],
          ['存储路径', a.storage_path || '（演示数据：未落盘，B2 上传后写入 storage/uploads）'],
          ['上传时间', ui.fmtDate(a.created_at)],
        ],
        sections: [
          {
            title: '关联对象',
            lines: links.length ? links.map((x) => `${x.resource_type} · ${x.res_title || '#' + x.resource_id}`) : ['暂未关联'],
          },
        ],
      },
    };
  });
  return {
    title: '资产库',
    moduleCode: 'M04',
    headerIcon: 'folder',
    subtitle: '课件、课纲、图片、视频与链接；发布态决定对外可见',
    primary: { label: '上传资产' },
    columns: ['名称', '类型', '大小', '发布态', '标签', '上传时间'],
    rows,
    empty: { title: '还没有资产', hint: '课件、课纲、现场照片都可以放进来，再关联到课程或场次。' },
  };
}

module.exports = { assetsPage };
