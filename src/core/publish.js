'use strict';
/** 发布前校验（docs/05 §4.3） */

function assertPublishable(type, row) {
  if (type === 'course') {
    if (!row || !row.title) return { ok: false, message: '课程缺少标题' };
    if (!row.summary) return { ok: false, message: '课程缺少简介（summary），不能发布' };
    if (!row.outline_md) return { ok: false, message: '课程缺少当前课纲版本（outline_md），不能发布' };
    return { ok: true };
  }
  if (type === 'case') {
    if (!row || !row.challenge_md || !row.approach_md) {
      return { ok: false, message: '案例缺少「挑战」或「做法」内容，不能发布' };
    }
    if (!row.result_metrics_json || row.result_metrics_json === '[]') {
      return { ok: false, message: '案例缺少量化成果，不能发布' };
    }
    return { ok: true };
  }
  return { ok: true };
}

module.exports = { assertPublishable };
