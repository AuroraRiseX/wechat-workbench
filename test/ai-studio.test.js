'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: wait } = require('node:timers/promises');
const { createAiStudio } = require('../ai-studio');

const draftResult = {
  title: '开源工具入门', summary: '概要', outline: ['先试一个问题'],
  markdown: '这是可以编辑的正文。', checks: ['核对项目的许可证。'],
};
const mockKey = 'test-provider-secret';

function complete(content) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] });
}

async function fixture(t, fetchImpl, env = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ring0-ai-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const studio = createAiStudio({ dataDir, fetchImpl, env });
  return { dataDir, ask: studio.handle };
}

async function configure(ask, body = {}) {
  const response = await ask('/api/ai/settings', 'PATCH', { model: 'test-model', apiKey: mockKey, ...body });
  assert.equal(response.status, 200);
  assert.equal(response.body.configured, true);
  assert.equal(response.body.apiKey, undefined);
  return response.body;
}

async function finish(ask, jobId) {
  for (let i = 0; i < 100; i++) {
    const { body } = await ask('/api/ai/jobs/' + jobId, 'GET');
    if (['completed', 'failed', 'cancelled'].includes(body.job.status)) return body.job;
    await wait(10);
  }
  assert.fail('AI job did not finish');
}

test('draft generation uses saved voice, supplied facts and fixed-host public GitHub research', async t => {
  const requests = [];
  const { ask, dataDir } = await fixture(t, async (url, options) => {
    requests.push({ url, options });
    if (url === 'https://api.github.com/repos/ring0/example') {
      return Response.json({ description: '本地可用', pushed_at: '2026-01-05T09:30Z' });
    }
    if (url.endsWith('/readme')) {
      return Response.json({ encoding: 'base64', content: Buffer.from('README: 命令需要 Node.js').toString('base64') });
    }
    if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
    if (url.endsWith('/chat/completions')) return complete(draftResult);
    assert.fail('Unexpected fetch to ' + url);
  });
  await configure(ask, { maxOutputTokens: 1337 });
  assert.equal((await fs.stat(path.join(dataDir, 'ai-settings.json'))).mode & 0o777, 0o600);
  const style = await ask('/api/ai/style', 'PUT', { rules: '说清楚实际操作', samples: [{ title: '旧稿', text: '我遇到了一个具体问题。' }] });
  assert.equal(style.status, 200);
  const response = await ask('/api/ai/jobs', 'POST', {
    kind: 'draft', topic: '介绍一个工具', viewpoint: '指出限制',
    sources: [
      { url: 'https://github.com/ring0/example', title: '官方仓库' },
      { url: 'https://docs.example.com/example', title: '另一条链接' },
    ],
  });
  assert.equal(response.status, 202);
  const result = await finish(ask, response.body.job.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.result.markdown, draftResult.markdown);
  assert.match(result.result.checks.join(' '), /没有返回最新 Release/);
  assert.match(result.result.checks.join(' '), /仅提供了链接/);
  assert.ok(result.result.sources.some(source => source.excerpt.includes('命令需要 Node.js')));
  assert.ok(!requests.some(request => request.url === 'https://docs.example.com/example'));
  const provider = requests.find(request => request.url.endsWith('/chat/completions'));
  const payload = JSON.parse(provider.options.body);
  assert.equal(payload.max_completion_tokens, 1337);
  assert.equal(provider.options.redirect, 'error');
  assert.match(payload.messages[1].content, /说清楚实际操作/);
  assert.match(payload.messages[1].content, /我遇到了一个具体问题/);
  assert.match(payload.messages[1].content, /指出限制/);
  assert.ok(!provider.options.body.includes(mockKey));
});

test('cancellation does not apply a late result and the rolling budget is enforced before network calls', async t => {
  let resolveFetch;
  let pendingSignal;
  const held = new Promise(resolve => { resolveFetch = resolve; });
  const { ask, dataDir } = await fixture(t, async (_, options) => {
    pendingSignal = options.signal;
    return held;
  });
  await configure(ask, { maxJobsPerDay: 1 });
  const { body } = await ask('/api/ai/jobs', 'POST', { kind: 'rewrite', selectedText: '原段落' });
  for (let attempts = 0; attempts < 100 && !pendingSignal; attempts++) await wait(5);
  assert.ok(pendingSignal);
  const cancelled = await ask('/api/ai/jobs/' + body.job.id, 'DELETE');
  assert.equal(cancelled.body.job.status, 'cancelled');
  assert.ok(pendingSignal.aborted);
  resolveFetch(complete({ replacement: '迟到的候选', checks: [] }));
  await wait(30);
  const result = await finish(ask, body.job.id);
  assert.equal(result.result, undefined);
  const restarted = createAiStudio({ dataDir, fetchImpl: () => assert.fail('Budget should reject before fetch'), env: {} });
  assert.equal((await restarted.handle('/api/ai/jobs', 'POST', { kind: 'draft', topic: '次要主题' })).status, 429);
});

test('provider switches require a fresh key and private source addresses are rejected', async t => {
  const { ask, dataDir } = await fixture(t, async () => assert.fail('These settings requests should not call a model'));
  await configure(ask);
  const changed = await ask('/api/ai/settings', 'PATCH', { baseUrl: 'https://api.deepseek.com/v1', apiKey: '' });
  assert.equal(changed.status, 400);
  const privateProvider = await ask('/api/ai/settings', 'PATCH', { baseUrl: 'http://127.0.0.1/v1', apiKey: 'new-key' });
  assert.equal(privateProvider.status, 400);
  const privateSource = await ask('/api/ai/jobs', 'POST', { kind: 'draft', topic: '测试', sources: [{ url: 'http://169.254.169.254/' }] });
  assert.equal(privateSource.status, 400);
  const enabledCustom = createAiStudio({ dataDir, env: { RING0_AI_BASE_URL: 'http://127.0.0.1:1234/v1' } });
  assert.equal((await enabledCustom.handle('/api/ai/settings', 'GET')).body.configured, false);
});

test('provider errors are sanitized, and style proposals need author samples', async t => {
  const { ask } = await fixture(t, async () => new Response(mockKey, { status: 401 }));
  await configure(ask);
  assert.equal((await ask('/api/ai/jobs', 'POST', { kind: 'style' })).status, 400);
  const connection = await ask('/api/ai/settings/test', 'POST');
  assert.equal(connection.status, 202);
  const testJob = await finish(ask, connection.body.job.id);
  assert.equal(testJob.status, 'failed');
  assert.match(testJob.error, /API Key 无效/);
  assert.ok(!JSON.stringify(testJob).includes(mockKey));
});

test('connection test and rewrite return candidates without mutating author data', async t => {
  const { ask, dataDir } = await fixture(t, async (_, options) => {
    const { messages } = JSON.parse(options.body);
    if (messages[0].role === 'user') return complete('OK');
    return complete({ replacement: '重写后的段落', checks: [] });
  });
  await configure(ask);
  const testing = await ask('/api/ai/settings/test', 'POST');
  assert.deepEqual((await finish(ask, testing.body.job.id)).result, { connected: true });
  const rewriting = await ask('/api/ai/jobs', 'POST', { kind: 'rewrite', selectedText: '旧段落', instructions: '用白话描述' });
  assert.deepEqual((await finish(ask, rewriting.body.job.id)).result, {
    replacement: '重写后的段落', checks: [], sources: [],
  });
  assert.ok(!(await fs.readdir(dataDir)).includes('state.json'));
});

test('the local Codex provider runs with its existing CLI login and keeps the API config separate', async t => {
  const { dataDir } = await fixture(t);
  const requests = [];
  const studio = createAiStudio({
    dataDir, env: {}, allowCodex: true, resolveCodex: async () => '/test/codex',
    fetchImpl: () => assert.fail('Codex writer must not use the model HTTP adapter'),
    invokeCodex: async call => {
      requests.push(call);
      return call.kind === 'test' ? 'RING0_CODEX_OK' : JSON.stringify({ replacement: '改好的段落' });
    },
  });
  await configure(studio.handle);
  const selected = await studio.handle('/api/ai/settings', 'PATCH', { provider:'codex', apiKey:'unexpected-value' });
  assert.equal(selected.status,200);
  assert.equal(selected.body.provider,'codex');
  assert.equal(selected.body.codexAvailable,true);
  assert.equal(selected.body.configured,true);
  assert.equal(selected.body.codexBinary,undefined);
  const testJob = await studio.handle('/api/ai/settings/test','POST',{});
  assert.equal((await finish(studio.handle,testJob.body.job.id)).result.connected,true);
  const rewrite = await studio.handle('/api/ai/jobs','POST',{kind:'rewrite',selectedText:'原始句子'});
  assert.equal((await finish(studio.handle,rewrite.body.job.id)).result.replacement,'改好的段落');
  assert.equal(requests[1].model,'gpt-6.1-sol');
  assert.match(requests[1].messages[1].content,/原始句子/);
  const stored = JSON.parse(await fs.readFile(path.join(dataDir,'ai-settings.json'),'utf8'));
  assert.equal(stored.apiKey,mockKey);
  const cloud = createAiStudio({dataDir,env:{}});
  assert.equal((await cloud.handle('/api/ai/settings','GET')).body.provider,'api');
  assert.equal((await cloud.handle('/api/ai/settings','PATCH',{provider:'codex'})).status,400);
});
