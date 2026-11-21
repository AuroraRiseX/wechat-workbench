'use strict';

const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtemp, readFile, writeFile, mkdir, rm, realpath } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  createDraftSync, draftHead, draftRevision, mergeDrafts, assetNameFor, parseMarkdown
} = require('../draft-sync');
const { cloudClient, syncBinding } = require('../scripts/sync-drafts');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64');

function fakeStore(draft) {
  const articles = new Map([['article', draft]]);
  const media = new Map();
  const sync = createDraftSync({
    readArticle: async id => articles.get(id),
    commitArticle: async (id, changes, expectedRevision) => {
      const current = articles.get(id);
      if (!current || current.deletedAt || draftRevision(current) !== expectedRevision) return null;
      const next = { ...current, ...changes };
      articles.set(id, next);
      return next;
    },
    readMedia: async name => media.get(name),
    putMedia: async (name, bytes) => media.set(name, bytes)
  });
  return { articles, media, sync };
}

async function setup(t, draft, markdown) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ring0-sync-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'draft.md');
  const config = path.join(dir, 'config.json');
  await writeFile(file, markdown);
  const binding = { id: 'article', file: await realpath(file), base: null, assets: {}, conflict: null };
  const store = fakeStore(draft);
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      if (req.headers.authorization !== 'Bearer example-test-token') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (req.url.startsWith('/media/')) {
        const bytes = store.media.get(req.url.slice('/media/'.length));
        if (bytes) {
          res.writeHead(200, { 'content-type': 'image/png' });
          res.end(bytes);
          return;
        }
      }
      const result = await store.sync.handle(req.url, req.method, input);
      res.writeHead(result?.status || 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result?.body || { error: 'not found' }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const client = cloudClient('http://127.0.0.1:' + server.address().port, 'example-test-token');
  return { ...store, dir, binding, client, file, run: action => syncBinding(binding, client, config, action) };
}

test('merges changes in distinct paragraphs and keeps same-line and title conflicts', () => {
  const base = { title: 'Original', content: 'First\n\nSecond\n\nThird' };
  assert.deepEqual(mergeDrafts(base, { ...base, content: 'Local first\n\nSecond\n\nLocal third' }, {
    ...base, title: 'New title', content: 'First\n\nCloud second\n\nThird'
  }), { draft: { title: 'New title', content: 'Local first\n\nCloud second\n\nLocal third' } });
  assert.deepEqual(mergeDrafts(base, { title: 'Local', content: 'Local first\n\nSecond\n\nThird' }, {
    title: 'Cloud', content: 'Cloud first\n\nSecond\n\nThird'
  }), { conflicts: ['title', 'content'] });
});

test('companion pushes external editor changes, pulls web edits, and merges offline edits', async t => {
  const draft = { title: 'Draft', content: 'Alpha\n\nBeta' };
  const { articles, file, run, binding } = await setup(t, draft, '# Draft\n\nAlpha\n\nBeta\n');
  await run();
  assert.equal(binding.base.revision, draftRevision(draft));
  await writeFile(file, '# Draft\n\nMac edit\n\nBeta\n');
  await run();
  assert.equal(articles.get('article').content, 'Mac edit\n\nBeta');
  articles.set('article', { title: 'Web title', content: 'Mac edit\n\nCloud edit' });
  await run();
  assert.match(await readFile(file, 'utf8'), /# Web title\n\nMac edit\n\nCloud edit/);
  await writeFile(file, '# Web title\n\nOffline edit\n\nCloud edit\n');
  articles.set('article', { title: 'Web title', content: 'Mac edit\n\nAnother cloud edit' });
  await run();
  assert.equal(articles.get('article').content, 'Offline edit\n\nAnother cloud edit');
  assert.equal(parseMarkdown(await readFile(file, 'utf8')).content, articles.get('article').content);
});

test('first-link disagreement survives, can be resolved consciously, and remote deletion never erases local', async t => {
  const { articles, file, run, binding } = await setup(t, { title: 'Cloud', content: 'Cloud version' }, '# Local\n\nLocal version\n');
  assert.equal((await run()).conflict, true);
  assert.equal(articles.get('article').content, 'Cloud version');
  assert.match(await readFile(file, 'utf8'), /Local version/);
  const conflict = JSON.parse(await readFile(binding.conflict.file, 'utf8'));
  assert.equal(conflict.head.content, 'Cloud version');
  assert.equal(conflict.local.content, 'Local version');
  await run('local');
  assert.equal(articles.get('article').content, 'Local version');
  articles.delete('article');
  await assert.rejects(run(), /稿件不存在|已删除/);
  assert.match(await readFile(file, 'utf8'), /Local version/);
});

test('an overlapping edit preserves both copies, and explicit cloud selection pulls the checked version', async t => {
  const { articles, file, run, binding } = await setup(t, { title: 'Draft', content: 'Common' }, '# Draft\n\nCommon\n');
  await run();
  articles.set('article', { title: 'Draft', content: 'Cloud revision' });
  await writeFile(file, '# Draft\n\nLocal revision\n');
  assert.equal((await run()).conflict, true);
  const conflict = JSON.parse(await readFile(binding.conflict.file, 'utf8'));
  assert.equal(conflict.head.content, 'Cloud revision');
  assert.equal(conflict.local.content, 'Local revision');
  await run('cloud');
  assert.equal(parseMarkdown(await readFile(file, 'utf8')).content, 'Cloud revision');
});

test('image uploads use verified content hashes and preserve legacy original image paths', async t => {
  const oldName = 'a'.repeat(32) + '.png';
  const { articles, file, run, media, dir, client } = await setup(t, {
    title: 'Draft', content: '![Screenshot](/media/' + oldName + ')'
  }, '# Draft\n\n![Screenshot](<original image.png>)\n');
  await writeFile(path.join(dir, 'original image.png'), png);
  media.set(oldName, png);
  await run();
  assert.match(await readFile(file, 'utf8'), /<original image\.png>/);
  await mkdir(path.join(dir, 'local'));
  const newPng = Buffer.concat([png, Buffer.from([123])]);
  await writeFile(path.join(dir, 'local', 'new.png'), newPng);
  await writeFile(file, '# Draft\n\n![Screenshot](<original image.png>)\n\n![New](local/new.png)\n');
  await run();
  const newName = assetNameFor(newPng, 'png');
  assert.match(articles.get('article').content, new RegExp('/media/' + newName));
  assert.deepEqual(media.get(newName), newPng);
  assert.equal((await client.upload(oldName, png)).status, 400);
  await writeFile(file, '# Draft\n\n![Missing](local/missing.png)\n');
  await assert.rejects(run(), /找不到本地图片/);
  assert.match(articles.get('article').content, new RegExp('/media/' + newName));
  await writeFile(file, '# Draft\n\n![Screenshot](<original image.png>)\n\n![New](local/new.png)\n');
  const cloudName = 'c'.repeat(32) + '.png';
  media.set(cloudName, png);
  articles.get('article').content += '\n\n![Cloud](/media/' + cloudName + ')';
  await run();
  const output = await readFile(file, 'utf8');
  assert.match(output, /<original image\.png>/);
  assert.match(output, /local\/new\.png/);
  assert.match(output, new RegExp('\u005c\.ring0-assets/' + cloudName));
  assert.deepEqual(await readFile(path.join(dir, '.ring0-assets', cloudName)), png);
});

test('API blocks nonexistent image refs and skips image examples in fenced code', async () => {
  const original = { title: 'Draft', content: 'Hello' };
  const { sync, articles } = fakeStore(original);
  const base = draftHead(original);
  const response = await sync.handle('/api/sync/articles/article', 'PUT', {
    base, draft: { ...original, content: '![xx](missing.png)' }
  });
  assert.equal(response.status, 422);
  assert.equal(articles.get('article').content, 'Hello');
  const fence = String.fromCharCode(96).repeat(3);
  const literal = fence + 'markdown\n![example](missing.png)\n' + fence;
  const okay = await sync.handle('/api/sync/articles/article', 'PUT', { base, draft: { ...original, content: literal } });
  assert.equal(okay.status, 200);
  assert.equal(articles.get('article').content, literal);
});
