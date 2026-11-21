'use strict';

const { createHash } = require('node:crypto');

const articleIdPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const assetNamePattern = /^[a-f0-9]{32}\.(jpg|png)$/;
const imagePattern = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\n]+?)\s*\)/g;
const titlePattern = /^(?:[ \t]*\n)* {0,3}#[ \t]+([^\n]+)(?:\n|$)(?:[ \t]*\n)*/;
const maximumBodyBytes = 1024 * 1024;
const maximumAssetBytes = 950 * 1024;

function normalizeDraft({ title = '', content = '' }) {
  title = String(title).trim();
  content = String(content).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const heading = content.match(titlePattern);
  if (heading && (!title || title === heading[1].trim())) {
    title ||= heading[1].trim();
    content = content.slice(heading[0].length);
  }
  return { title, content: content.replace(/\n+$/, '') };
}

function parseMarkdown(markdown) {
  return normalizeDraft({ content: markdown });
}

function formatMarkdown(draft) {
  const { title, content } = normalizeDraft(draft);
  return [title && '# ' + title, content].filter(Boolean).join('\n\n') + (title || content ? '\n' : '');
}

function draftRevision(draft) {
  const { title, content } = normalizeDraft(draft);
  return createHash('sha256').update(JSON.stringify([title, content])).digest('hex');
}

function draftHead(draft) {
  const normalized = normalizeDraft(draft);
  return { ...normalized, revision: draftRevision(normalized) };
}

function imageMatches(content) {
  const results = [];
  let offset = 0;
  let fence = null;
  for (const line of content.split('\n')) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker && (!fence || (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()))) {
      fence = fence ? null : marker[1];
    } else if (!fence && !/^(?:\t| {4})/.test(line)) {
      for (const match of line.matchAll(imagePattern)) {
        const before = line.slice(0, match.index);
        if (/(?:^|[^\\])(?:\\\\)*\\$/.test(before) || (before.match(/`/g) || []).length % 2) continue;
        results.push({ match: match[0], alt: match[1], target: match[2].replace(/^<|>$/g, ''), index: offset + match.index });
      }
    }
    offset += line.length + 1;
  }
  return results;
}

function assetNameFor(bytes, ext) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 32) + '.' + ext;
}

function imageExtension(bytes) {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  return null;
}

// Compute line edits against the same base, retaining unchanged prefixes and suffixes.
function lineEdits(base, target) {
  let start = 0;
  while (start < base.length && start < target.length && base[start] === target[start]) start++;
  let end = base.length;
  let targetEnd = target.length;
  while (end > start && targetEnd > start && base[end - 1] === target[targetEnd - 1]) {
    end--;
    targetEnd--;
  }
  if (end === start && targetEnd === start) return [];
  const left = base.slice(start, end);
  const right = target.slice(start, targetEnd);
  const stride = right.length + 1;
  const size = (left.length + 1) * stride;
  if (size > 1_000_000 || !left.length || !right.length) return [{ start, end, lines: right }];
  const table = new Uint32Array(size);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i * stride + j] = left[i] === right[j]
        ? 1 + table[(i + 1) * stride + j + 1]
        : Math.max(table[(i + 1) * stride + j], table[i * stride + j + 1]);
    }
  }
  const edits = [];
  let i = 0, j = 0, edit;
  function flush() {
    if (edit) {
      edit.end = start + i;
      edits.push(edit);
      edit = null;
    }
  }
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      flush();
      i++;
      j++;
      continue;
    }
    edit ||= { start: start + i, lines: [] };
    if (j < right.length && (i === left.length || table[i * stride + j + 1] >= table[(i + 1) * stride + j])) {
      edit.lines.push(right[j++]);
    } else {
      i++;
    }
  }
  flush();
  return edits;
}

function equalChange(left, right) {
  return left.start === right.start && left.end === right.end
    && left.lines.length === right.lines.length
    && left.lines.every((line, index) => line === right.lines[index]);
}

function overlaps(left, right) {
  const leftInsert = left.start === left.end;
  const rightInsert = right.start === right.end;
  if (leftInsert && rightInsert) return left.start === right.start;
  if (leftInsert) return left.start > right.start && left.start < right.end;
  if (rightInsert) return right.start > left.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

function mergeContent(base, local, cloud) {
  if (local === cloud || base === cloud) return local;
  if (base === local) return cloud;
  const lines = base.split('\n');
  const localEdits = lineEdits(lines, local.split('\n'));
  const cloudEdits = lineEdits(lines, cloud.split('\n'));
  if (localEdits.some(left => cloudEdits.some(right => !equalChange(left, right) && overlaps(left, right)))) return null;
  const edits = [...localEdits, ...cloudEdits.filter(right => !localEdits.some(left => equalChange(left, right)))];
  edits.sort((left, right) => left.start - right.start || left.end - right.end);
  let cursor = 0;
  const output = [];
  for (const edit of edits) {
    for (; cursor < edit.start; cursor++) output.push(lines[cursor]);
    for (const line of edit.lines) output.push(line);
    cursor = edit.end;
  }
  return output.concat(lines.slice(cursor)).join('\n');
}

function mergeDrafts(base, local, cloud) {
  base = normalizeDraft(base);
  local = normalizeDraft(local);
  cloud = normalizeDraft(cloud);
  const title = local.title === cloud.title || base.title === cloud.title ? local.title
    : base.title === local.title ? cloud.title : null;
  const content = mergeContent(base.content, local.content, cloud.content);
  const conflicts = [];
  if (title === null) conflicts.push('title');
  if (content === null) conflicts.push('content');
  return conflicts.length ? { conflicts } : { draft: { title, content } };
}

const result = (status, body) => ({ status, body });

function validDraft(raw) {
  return raw && typeof raw.title === 'string' && typeof raw.content === 'string'
    && raw.title.length <= 1024 && !/[\n\r]/.test(raw.title)
    && Buffer.byteLength(raw.content) <= maximumBodyBytes;
}

function createDraftSync({ readArticle, commitArticle, readMedia, putMedia }) {
  async function handle(pathname, method, body) {
    const articleMatch = pathname.match(/^\/api\/sync\/articles\/([a-zA-Z0-9_-]{1,80})$/);
    const assetMatch = pathname.match(/^\/api\/sync\/assets\/([a-f0-9]{32}\.(?:png|jpg))$/);
    if (assetMatch) {
      if (method === 'GET' || method === 'HEAD') {
        const bytes = await readMedia(assetMatch[1]);
        return bytes ? result(200, { exists: true }) : result(404, { error: '图片不存在' });
      }
      if (method !== 'PUT') return result(405, { error: '此操作不受支持' });
      const data = body?.data;
      if (typeof data !== 'string' || data.length > Math.ceil(maximumAssetBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        return result(400, { error: '图片无效或太大' });
      }
      const bytes = Buffer.from(data, 'base64');
      const extension = imageExtension(bytes);
      const name = assetMatch[1];
      if (!extension || bytes.length > maximumAssetBytes || assetNameFor(bytes, extension) !== name) {
        return result(400, { error: '图片内容与文件名不符' });
      }
      await putMedia(name, bytes);
      return result(200, { url: '/media/' + name });
    }
    if (!articleMatch) return null;
    const id = articleMatch[1];
    if (!['GET', 'PUT'].includes(method)) return result(405, { error: '此操作不受支持' });
    const initial = await readArticle(id);
    if (!initial || initial.deletedAt) return result(404, { code: 'missing_article', error: '稿件不存在或已删除' });
    if (method === 'GET') return result(200, { head: draftHead(initial) });

    const { base, draft } = body || {};
    if (!validDraft(draft) || (base !== null && (!validDraft(base) || base.revision !== draftRevision(base)))) {
      return result(400, { error: '稿件内容或同步版本无效' });
    }
    const local = draftHead(draft);
    for (const image of imageMatches(local.content)) {
      if (/^https?:\/\//i.test(image.target)) continue;
      const name = /^\/media\/(.+)$/.exec(image.target)?.[1];
      if (!name || !assetNamePattern.test(name) || !await readMedia(name)) {
        return result(422, { error: '请先同步正文图片：' + image.target });
      }
    }

    let article = initial;
    for (let attempt = 0; attempt < 3; attempt++) {
      const head = draftHead(article);
      if (local.revision === head.revision) return result(200, { head, outcome: 'unchanged' });
      const merged = base
        ? mergeDrafts(base, local, head)
        : { conflicts: ['first_link'] };
      if (merged.conflicts) {
        return result(409, { code: 'conflict', error: '两端稿件存在不同修改', head, base, local, conflicts: merged.conflicts });
      }
      if (draftRevision(merged.draft) === head.revision) return result(200, { head, outcome: 'pulled' });
      const saved = await commitArticle(id, merged.draft, head.revision);
      if (saved) {
        return result(200, { head: draftHead(saved), outcome: base.revision === head.revision ? 'pushed' : 'merged' });
      }
      article = await readArticle(id);
      if (!article || article.deletedAt) return result(404, { code: 'missing_article', error: '稿件不存在或已删除' });
    }
    return result(409, { code: 'busy', error: '稿件正被修改，请稍后重试' });
  }
  return { handle };
}

module.exports = {
  createDraftSync, draftRevision, draftHead, normalizeDraft, parseMarkdown, formatMarkdown,
  mergeDrafts, assetNameFor, imageExtension, imageMatches, articleIdPattern, assetNamePattern,
  maximumBodyBytes, maximumAssetBytes
};
