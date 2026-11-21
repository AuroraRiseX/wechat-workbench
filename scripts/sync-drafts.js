#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const {
  draftHead, parseMarkdown, formatMarkdown, assetNameFor, imageExtension, imageMatches,
  articleIdPattern, assetNamePattern, maximumBodyBytes, maximumAssetBytes
} = require('../draft-sync');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const mimeType = png => png ? 'image/png' : 'image/jpeg';
const localMedia = /^\/media\/([a-f0-9]{32}\.(?:jpg|png))$/;
const remoteImage = /^https?:\/\//i;
const folderName = '.ring0-assets';

async function readOptional(file) {
  try { return await fs.readFile(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function writeAtomic(file, contents, mode = 0o600) {
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, contents, { mode, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function writeJSON(file, value) {
  await writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

function normalizeServer(input) {
  const url = new URL(input);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请输入 HTTPS 稿间地址；本机可使用 HTTP');
  }
  return url.origin;
}

function cloudClient(address, token, fetchImpl = fetch) {
  const server = normalizeServer(address);
  if (!token && !server.startsWith('http://')) throw new Error('请先设置 RING0_SYNC_TOKEN');
  async function request(endpoint, options = {}, binary = false) {
    const response = await fetchImpl(server + endpoint, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { ...(token?{authorization:'Bearer '+token}:{}), ...options.headers }
    });
    if (binary && response.ok) {
      const type = response.headers.get('content-type')?.split(';')[0];
      if (!['image/png', 'image/jpeg'].includes(type)) throw new Error('云端响应不是图片');
      const limit = 10 * 1024 * 1024;
      if (Number(response.headers.get('content-length')) > limit) throw new Error('云端图片过大');
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error('云端图片过大');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const extension = imageExtension(bytes);
      if (!extension || type !== mimeType(extension === 'png')) throw new Error('云端图片格式不符');
      return { status: response.status, body: bytes };
    }
    let body;
    try { body = await response.json(); }
    catch { body = { error: '工作台返回的响应无法读取' }; }
    return { status: response.status, body };
  }
  function put(endpoint, body) {
    return request(endpoint, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
  }
  return {
    server,
    article: id => request('/api/sync/articles/' + id),
    sync: (id, data) => put('/api/sync/articles/' + id, data),
    status: (id, state, revision) => put('/api/sync/articles/' + id + '/status', {state,revision}),
    upload: (name, bytes) => put('/api/sync/assets/' + name, { data: bytes.toString('base64') }),
    download: name => request('/media/' + name, {}, true)
  };
}

function checkResponse({ status, body }, context) {
  if (status >= 200 && status < 300) return body;
  if (status === 401 || status === 403) throw new Error('需要重新授权：确认同步令牌及工作台地址');
  if (body?.code === 'missing_article') throw new Error('云端稿件不存在或已删除，本地文件仍可编辑');
  throw new Error(context + '：' + (body?.error || 'HTTP ' + status));
}

function rewriteImages(content, replacements) {
  const parts = [];
  let cursor = 0;
  for (const image of imageMatches(content)) {
    const replacement = replacements.get(image.target);
    if (!replacement) continue;
    const target = /[\s()]/.test(replacement) ? '<' + replacement + '>' : replacement;
    parts.push(content.slice(cursor, image.index), '![' + image.alt + '](' + target + ')');
    cursor = image.index + image.match.length;
  }
  return parts.join('') + content.slice(cursor);
}

async function readLocalImage(directory, target) {
  const decoded = decodeURIComponent(target);
  if (path.isAbsolute(decoded) || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.includes('\\')) {
    throw new Error('请使用相对原稿的图片路径：' + target);
  }
  const real = await fs.realpath(path.resolve(directory, decoded)).catch(() => null);
  if (!real) throw new Error('找不到本地图片：' + target);
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error('本地图片不是普通文件：' + target);
  if (stat.size > 10 * 1024 * 1024) throw new Error('本地图片过大：' + target);
  const bytes = await fs.readFile(real);
  if (!imageExtension(bytes)) throw new Error('本地图片需要 PNG 或 JPEG：' + target);
  return bytes;
}

async function linkExistingImages(snapshot, cloud, binding, client) {
  const originals = new Map();
  const directory = path.dirname(binding.file);
  for (const image of imageMatches(parseMarkdown(snapshot.toString('utf8')).content)) {
    if (remoteImage.test(image.target) || localMedia.test(image.target)) continue;
    const candidates = originals.get(image.alt) || [];
    candidates.push(image.target);
    originals.set(image.alt, candidates);
  }
  for (const image of imageMatches(cloud.content)) {
    const name = localMedia.exec(image.target)?.[1];
    if (!name || binding.assets[name]) continue;
    const targets = originals.get(image.alt) || [];
    if (!targets.length) continue;
    const response = await client.download(name);
    if (response.status !== 200) continue;
    const digest = hash(response.body);
    for (const target of targets) {
      let bytes;
      try { bytes = await readLocalImage(directory, target); }
      catch { continue; }
      if (hash(bytes) !== digest) continue;
      binding.assets[name] = { target, hash: digest };
      break;
    }
  }
}

async function localDraft(raw, binding, client) {
  const draft = parseMarkdown(raw.toString('utf8'));
  const directory = path.dirname(binding.file);
  const replacements = new Map();
  const byPath = new Map(Object.entries(binding.assets).map(([name, info]) => [info.target, { name, ...info }]));
  for (const { target } of imageMatches(draft.content)) {
    if (remoteImage.test(target) || localMedia.test(target) || replacements.has(target)) continue;
    const bytes = await readLocalImage(directory, target);
    const currentHash = hash(bytes);
    const previous = byPath.get(target);
    if (previous?.hash === currentHash) {
      replacements.set(target, previous.name);
      continue;
    }
    if (bytes.length > maximumAssetBytes) throw new Error('请把新增或改动的图片压缩到 950 KB 以下：' + target);
    const name = assetNameFor(bytes, imageExtension(bytes));
    checkResponse(await client.upload(name, bytes), '上传图片失败');
    binding.assets[name] = { target, hash: currentHash };
    replacements.set(target, name);
  }
  for (const [target, name] of replacements) replacements.set(target, '/media/' + name);
  return draftHead({ ...draft, content: rewriteImages(draft.content, replacements) });
}

async function materialize(draft, binding, client) {
  const replacements = new Map();
  for (const { target } of imageMatches(draft.content)) {
    if (remoteImage.test(target)) continue;
    const name = localMedia.exec(target)?.[1];
    if (!assetNamePattern.test(name || '')) throw new Error('云端图片缺少可同步的素材：' + target);
    if (replacements.has(target)) continue;
    const existing = binding.assets[name];
    if (existing) {
      let bytes;
      try { bytes = await readLocalImage(path.dirname(binding.file), existing.target); }
      catch { /* Missing or changed original image: use the saved cloud asset. */ }
      if (bytes && hash(bytes) === existing.hash) {
        replacements.set(target, existing.target);
        continue;
      }
    }
    const bytes = checkResponse(await client.download(name), '下载图片失败');
    if (imageExtension(bytes) !== name.split('.').at(-1)) throw new Error('云端图片扩展名与内容不符');
    const directory = path.join(path.dirname(binding.file), folderName);
    await fs.mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('本地图片目录不能是符号链接');
    const file = path.join(directory, name);
    try { await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST' || !(await fs.lstat(file)).isFile() || !bytes.equals(await fs.readFile(file))) throw error;
    }
    const relative = folderName + '/' + name;
    binding.assets[name] = { target: relative, hash: hash(bytes) };
    replacements.set(target, relative);
  }
  return formatMarkdown({ ...draft, content: rewriteImages(draft.content, replacements) });
}

async function readMarkdown(file) {
  const stat = await fs.stat(file).catch(error => {
    if (error.code === 'ENOENT') throw new Error('找不到本地原稿，请重新关联');
    throw error;
  });
  if (!stat.isFile() || stat.size > maximumBodyBytes) throw new Error('本地原稿不存在或超过 1 MB');
  return { bytes: await fs.readFile(file), stat };
}

async function writeLocal(binding, snapshot, head, client, local = null) {
  if (local?.revision === head.revision) return;
  let markdown = await materialize(head, binding, client);
  if (snapshot.bytes.toString('utf8').includes('\r\n')) markdown = markdown.replace(/\n/g, '\r\n');
  if (snapshot.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) markdown = '\uFEFF' + markdown;
  const real = await fs.realpath(binding.file);
  const current = await fs.readFile(binding.file);
  if (real !== binding.file || !current.equals(snapshot.bytes)) {
    throw new Error('同步期间本地文件有改动，已保留当前内容；请重新同步');
  }
  await writeAtomic(binding.file, markdown, snapshot.stat.mode & 0o777);
}

async function syncBinding(binding, client, configFile, resolve = '') {
  const { id, file } = binding;
  const snapshot = await readMarkdown(file);
  if (!binding.base && !binding.conflict) {
    const { head } = checkResponse(await client.article(id), '获取云端稿件失败');
    await linkExistingImages(snapshot.bytes, head, binding, client);
  }
  const local = await localDraft(snapshot.bytes, binding, client);
  let baseline = binding.base;
  let draft = local;
  if (resolve) {
    if (!binding.conflict) throw new Error('没有待处理的冲突');
    baseline = binding.conflict.head;
    const { head: latest } = checkResponse(await client.article(id), '获取云端稿件失败');
    if (latest.revision !== baseline.revision || (resolve === 'cloud' && local.revision !== binding.conflict.local.revision)) {
      throw new Error('两端内容又有修改，请先重新同步并核对冲突文件');
    }
    if (resolve === 'cloud') draft = latest;
  }
  const response = await client.sync(id, { base: baseline, draft });
  if (response.status === 409 && response.body.code === 'conflict') {
    const conflict = response.body;
    const same = binding.conflict?.head.revision === conflict.head.revision
      && binding.conflict?.local.revision === conflict.local.revision;
    if (!same) {
      const conflictFile = path.join(path.dirname(configFile), id + '-conflict-' + randomUUID().slice(0, 8) + '.json');
      await writeJSON(conflictFile, { id, file, ...conflict });
      binding.conflict = { head: conflict.head, local: conflict.local, file: conflictFile };
    }
    return { label: '有冲突，双方版本已保留：' + binding.conflict.file, conflict: true };
  }
  const result = checkResponse(response, '同步失败');
  await writeLocal(binding, snapshot, result.head, client, local);
  binding.base = result.head;
  binding.conflict = null;
  return { label: '已同步 · ' + ({ unchanged: '一致', pulled: '已写入本地', pushed: '已更新云端', merged: '已合并修改' }[result.outcome] || '稿件一致') };
}

const help = `用法：
  RING0_SYNC_URL=https://工作台地址 RING0_SYNC_TOKEN=... node scripts/sync-drafts.js --bind <稿件ID> </本地/原稿.md>
  RING0_SYNC_URL=https://工作台地址 RING0_SYNC_TOKEN=... node scripts/sync-drafts.js [--watch]
  RING0_SYNC_URL=https://工作台地址 RING0_SYNC_TOKEN=... node scripts/sync-drafts.js --resolve <稿件ID> local|cloud
  node scripts/sync-drafts.js --list
  node scripts/sync-drafts.js --unbind <稿件ID>

同一稿件首次关联时若内容不同，两端版本保留在冲突文件中。
核对后可编辑本地文件手动合并，停止 --watch 后使用 --resolve <稿件ID> local。
同步配置默认位于 ~/.config/ring0/draft-sync.json，可使用 RING0_SYNC_CONFIG 指定。
`;

async function main(args) {
  const [action, id, value] = args;
  if (action === '--help' || action === '-h') { console.log(help); return; }
  if (args.length > 3 || ![undefined, '--bind', '--resolve', '--watch', '--list', '--unbind'].includes(action)
      || (['--bind', '--resolve', '--unbind'].includes(action) && !articleIdPattern.test(id || ''))
      || (action === '--bind' && !value) || (action === '--resolve' && !['local', 'cloud'].includes(value))) {
    throw new Error(help);
  }
  const configFile = path.resolve(process.env.RING0_SYNC_CONFIG || path.join(os.homedir(), '.config', 'ring0', 'draft-sync.json'));
  const existing = await readOptional(configFile);
  const bindings = existing ? JSON.parse(existing.toString('utf8')) : [];
  if (action === '--list') {
    for (const binding of bindings) console.log(binding.id, binding.server, binding.file);
    return;
  }
  const client = !['--unbind'].includes(action)
    ? cloudClient(process.env.RING0_SYNC_URL || 'http://127.0.0.1:8787', process.env.RING0_SYNC_TOKEN)
    : null;
  await fs.mkdir(path.dirname(configFile), { mode: 0o700, recursive: true });
  const lockFile = configFile + '.lock';
  let lock;
  try { lock = await fs.open(lockFile, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('已有同步正在运行。关闭旧进程后再重试。');
    throw error;
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (action === '--unbind') {
      const matches = bindings.filter(b => b.id === id);
      if (matches.length !== 1) throw new Error('找不到唯一匹配的关联稿件');
      bindings.splice(bindings.indexOf(matches[0]), 1);
      await writeJSON(configFile, bindings);
      console.log('已解除关联，原稿未改动');
      return;
    }
    const candidates = bindings.filter(b => b.server === client.server);
    if (action === '--bind') {
      const file = await fs.realpath(path.resolve(value));
      if (!/\.md$/i.test(file)) throw new Error('请选择 .md 原稿');
      await readMarkdown(file);
      checkResponse(await client.article(id), '找不到云端稿件');
      const old = candidates.find(b => b.id === id);
      if (old?.file === file) throw new Error('这份稿件已经关联，运行同步即可');
      if (old) throw new Error('稿件已关联另一份文件。请先解除关联');
      if (bindings.some(b => b.file === file)) throw new Error('此文件已关联稿件');
      const binding = { id, file, server: client.server, base: null, assets: {}, conflict: null };
      candidates.splice(0, candidates.length, binding);
      bindings.push(binding);
      await writeJSON(configFile, bindings);
    } else if (action === '--resolve') {
      const binding = candidates.find(b => b.id === id);
      if (!binding) throw new Error('找不到当前工作台上的关联稿件');
      candidates.splice(0, candidates.length, binding);
    }
    if (!candidates.length) throw new Error('当前工作台没有关联本地稿件，请先运行 --bind');
    const lastMessage = new Map();
    const { setTimeout: delay } = require('node:timers/promises');
    do {
      let pending = false;
      for (const binding of candidates) {
        if (abort.signal.aborted) break;
        let label;
        let status;
        try {
          const result = await syncBinding(binding, client, configFile, action === '--resolve' ? value : '');
          label = result.label;
          status = result.conflict ? 'conflict' : 'synced';
          pending ||= !!result.conflict;
        } catch (error) {
          pending = true;
          status = 'pending';
          label = '等待同步 · ' + error.message;
        }
        if(client.status)await client.status(binding.id,status,status==='synced'?binding.base?.revision:undefined).catch(()=>{});
        if (lastMessage.get(binding.id) !== label) console.log(binding.id, label);
        lastMessage.set(binding.id, label);
      }
      await writeJSON(configFile, bindings);
      if (action !== '--watch') { if (pending) process.exitCode = 2; break; }
      try { await delay(10_000, undefined, { signal: abort.signal }); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
    } while (!abort.signal.aborted);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await lock.close();
    await fs.unlink(lockFile).catch(() => {});
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { cloudClient, localDraft, materialize, syncBinding };
