'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const appCli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

function windowsCandidates(env) {
  const list = [];
  const appData = env.APPDATA || env.AppData;
  const localAppData = env.LOCALAPPDATA || env.LocalAppData;
  const userProfile = env.USERPROFILE || env.UserProfile;
  const programData = env.ProgramData || env.PROGRAMDATA;
  if (appData) list.push(path.win32.join(appData, 'npm', 'codex.cmd'), path.win32.join(appData, 'npm', 'codex.exe'));
  if (localAppData) {
    list.push(
      path.win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'codex.exe'),
      path.win32.join(localAppData, 'Programs', 'codex', 'codex.exe')
    );
  }
  if (userProfile) {
    list.push(
      path.win32.join(userProfile, 'scoop', 'shims', 'codex.cmd'),
      path.win32.join(userProfile, 'scoop', 'shims', 'codex.exe')
    );
  }
  if (programData) list.push(path.win32.join(programData, 'chocolatey', 'bin', 'codex.exe'));
  const pathEnv = env.PATH || env.Path || '';
  for (const dir of pathEnv.split(';')) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    for (const name of ['codex.exe', 'codex.cmd', 'codex.bat', 'codex']) {
      list.push(path.win32.join(trimmed, name));
    }
  }
  return [...new Set(list)];
}

async function findCodex(preferred, { platform = process.platform, env = process.env } = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path;
  const paths = preferred
    ? [preferred]
    : platform === 'win32'
      ? windowsCandidates(env)
      : [appCli, '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
  const mode = platform === 'win32' ? constants.F_OK : constants.X_OK;
  for (const file of paths) {
    if (!pathMod.isAbsolute(file)) continue;
    try { await fs.access(file, mode); return file; } catch {}
  }
  return '';
}

function minimalEnv(env, platform = process.platform) {
  const commonKeys = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'CODEX_HOME',
    'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy',
    'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
  const winKeys = ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SystemRoot',
    'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'];
  const allowed = new Set((platform === 'win32' ? [...commonKeys, ...winKeys] : commonKeys).map(k =>
    platform === 'win32' ? k.toUpperCase() : k
  ));
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    if (allowed.has(platform === 'win32' ? key.toUpperCase() : key)) out[key] = value;
  }
  if (env.RING0_CODEX_PROXY) {
    out.HTTPS_PROXY = env.RING0_CODEX_PROXY;
    out.https_proxy = env.RING0_CODEX_PROXY;
  }
  return out;
}

function quoteCmdArg(arg) {
  const str = String(arg);
  if (!/[\s"&|<>^%()]/.test(str)) return str;
  return '"' + str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

function codexError(error, stderr) {
  if (error.code === 'ENOENT') return '找不到 Codex CLI，请检查本机安装。';
  if (/usage limit|rate limit|quota|too many requests|429/i.test(stderr)) return 'Codex 当前达到用量限制，请稍后重试。';
  if (/unauthorized|authentication|not logged in|login required|token is expired|401/i.test(stderr)) {
    return '本机 Codex 登录不可用，请重新登录 Codex 后测试。';
  }
  if (/not supported|model_not_found|model.*does not exist/i.test(stderr)) return '当前 Codex 账号无法调用该模型。';
  if (/timeout|timed out|connection|stream disconnected|proxy/i.test(stderr)) {
    return '连接 Codex 超时或中断，请检查本机网络与代理。';
  }
  return 'Codex 调用未完成，请用本机 Codex 检查登录、模型及网络状态。';
}

async function runCodex({ binary, model, messages, kind, maxTokens, signal, env = process.env }) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ring0-codex-'));
  const output = path.join(work, 'result.txt');
  try {
    const args = ['-a', 'never', 'exec', '--ignore-user-config', '--skip-git-repo-check',
      '--ephemeral', '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'apps',
      '--disable', 'skill_search', '-c', 'web_search="disabled"',
      '-m', model, '-C', work, '--color', 'never', '-o', output, '-'];
    const prompt = kind === 'test'
      ? '你正在验证 Ring0 Studio 的写作模型连接。只回复 RING0_CODEX_OK。'
      : messages.map(message => message.content).join('\n\n')
        + '\n\n这是文本写作任务。仅依据本次输入完成，不调用任何工具，不访问文件。'
        + '\n完整输出 JSON，控制在约 ' + maxTokens + ' tokens 内。';
    await new Promise((resolve, reject) => {
      const childEnv = minimalEnv(env);
      const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary);
      const command = isCmdShim ? (env.COMSPEC || env.ComSpec || 'cmd.exe') : binary;
      const commandArgs = isCmdShim
        ? ['/d', '/s', '/c', '"' + [binary, ...args].map(quoteCmdArg).join(' ') + '"']
        : args;
      const options = {
        cwd: work,
        env: childEnv,
        signal,
        maxBuffer: 512 * 1024,
        windowsHide: true,
        ...(isCmdShim ? { windowsVerbatimArguments: true } : {})
      };
      const child = execFile(command, commandArgs, options, (error, _, stderr) => {
        if (error) reject(new Error(codexError(error, stderr)));
        else resolve();
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(prompt);
    });
    const stat = await fs.stat(output);
    if (!stat.isFile() || stat.size > 128*1024) throw new Error('Codex 返回的结果超出大小上限。');
    const result = (await fs.readFile(output,'utf8')).trim();
    if (!result) throw new Error('Codex 未返回文本。');
    return result;
  } finally {
    await fs.rm(work, {recursive:true,force:true}).catch(() => {});
  }
}

module.exports = { findCodex, runCodex, minimalEnv, quoteCmdArg };
