'use strict';
/**
 * AI 助手底层客户端（S4.4）。
 * 协议：OpenAI 兼容的 /chat/completions（DeepSeek、通义、智谱、OpenAI 等均可）。
 * 环境变量：AI_BASE_URL（如 https://api.deepseek.com/v1）、AI_API_KEY、AI_MODEL；可选 AI_TIMEOUT_MS（默认 30000）。
 * 未配置时 isConfigured() 为 false：知识库页签保留并标注「AI 助手（未配置）」，页面给出功能未完成与配置说明，不发起任何网络请求。
 */

function getConfig() {
  return {
    baseUrl: String(process.env.AI_BASE_URL || '').trim().replace(/\/+$/, ''),
    apiKey: String(process.env.AI_API_KEY || '').trim(),
    model: String(process.env.AI_MODEL || '').trim(),
  };
}

function isConfigured() {
  const c = getConfig();
  return !!(c.baseUrl && c.apiKey && c.model);
}

async function chat(messages, opts) {
  const c = getConfig();
  if (!c.baseUrl || !c.apiKey || !c.model) {
    const err = new Error('未配置 AI 助手：请在 .env 设置 AI_BASE_URL / AI_API_KEY / AI_MODEL 后重启服务');
    err.code = 'AI_NOT_CONFIGURED';
    throw err;
  }
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs || process.env.AI_TIMEOUT_MS || 30000) || 30000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(c.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
      body: JSON.stringify({
        model: c.model,
        messages: messages || [],
        temperature: o.temperature === undefined ? 0.2 : o.temperature,
      }),
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
      const e = new Error('AI 服务响应超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒），请稍后重试');
      e.code = 'AI_TIMEOUT';
      throw e;
    }
    const e = new Error('无法连接 AI 服务，请检查 AI_BASE_URL 是否正确以及网络是否可达');
    e.code = 'AI_NETWORK';
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const e = new Error('AI 服务调用失败（HTTP ' + res.status + '），请检查 AI_API_KEY / AI_MODEL 配置或稍后重试');
    e.code = 'AI_HTTP';
    throw e;
  }
  let data;
  try {
    data = await res.json();
  } catch (_e) {
    const e = new Error('AI 服务返回了无法解析的内容，请稍后重试');
    e.code = 'AI_PARSE';
    throw e;
  }
  const content =
    data && data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '').trim()
      : '';
  if (!content) {
    const e = new Error('AI 服务没有返回内容，请调整输入后重试');
    e.code = 'AI_EMPTY';
    throw e;
  }
  return { content, model: c.model };
}

module.exports = { getConfig, isConfigured, chat };
