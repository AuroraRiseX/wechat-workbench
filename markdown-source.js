'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const data = path.join(__dirname, 'data');
const bindings = path.join(data, 'markdown-sources');
const images = path.join(data, 'images');
const run = promisify(execFile);
const imagePattern = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\n]+?)\s*\)/g;
const mediaPattern = /^(?:\/media\/|\.\.\/images\/)([a-f0-9]{32}\.(?:jpg|png))$/i;
const fileId = id => typeof id === 'string' && /^[-a-zA-Z0-9_]{1,80}$/.test(id);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function atomicWrite(file, bytes, mode = 0o600) {
  const tmp = path.join(path.dirname(file), randomUUID()+'.tmp');
  try {
    await fs.writeFile(tmp, bytes, { mode, flag:'wx' });
    await fs.rename(tmp, file);
  } finally { await fs.unlink(tmp).catch(()=>{}); }
}

async function readBinding(id) {
  try { return JSON.parse(await fs.readFile(path.join(bindings,id+'.json'),'utf8')); }
  catch(error) { if(error.code==='ENOENT')return null; throw error; }
}

async function writeBinding(id, binding) {
  await fs.mkdir(bindings,{recursive:true,mode:0o700});
  await atomicWrite(path.join(bindings,id+'.json'),JSON.stringify(binding,null,2)+'\n');
}

async function chooseSourceFile() {
  if (process.platform === 'win32') {
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      "$dialog.Title = '选择当前文章原始的 Markdown 文件'",
      "$dialog.Filter = 'Markdown 文件 (*.md)|*.md|所有文件 (*.*)|*.*'",
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
      'if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.FileName }'
    ].join('; ');
    try {
      const {stdout}=await run('powershell.exe',['-NoProfile','-STA','-Command',script],{windowsHide:true});
      return stdout.replace(/\r?\n$/,'');
    } catch {
      throw new Error('无法打开文件选择器，请确认稿间在本机 Windows 上运行');
    }
  }
  if (process.platform !== 'darwin') {
    throw new Error('当前系统暂不支持图形文件选择器，请使用同步程序关联原稿');
  }
  try {
    const {stdout}=await run('/usr/bin/osascript',['-e','POSIX path of (choose file with prompt "选择当前文章原始的 Markdown 文件")']);
    return stdout.replace(/\r?\n$/,'');
  } catch(error) {
    if(/\(-128\)/.test(error.stderr||''))return '';
    throw new Error('无法打开文件选择器，请确认稿间在本机 macOS 上运行');
  }
}

async function bindSource(id, selected, content) {
  if(!fileId(id)||typeof content!=='string')throw new Error('文章信息无效');
  const file=await fs.realpath(selected);
  if(!/\.md$/i.test(file)||file.startsWith(data+path.sep))throw new Error('请选择工作台数据目录之外的原始 .md 文件');
  if(!(await fs.stat(file)).isFile())throw new Error('请选择一个原始 Markdown 文件');
  const bytes=await fs.readFile(file);
  const from=bytes.toString('utf8');
  const byAlt=new Map();
  for(const [,alt,destination] of from.matchAll(imagePattern)){
    const candidates=byAlt.get(alt)||[];
    candidates.push(destination);
    byAlt.set(alt,candidates);
  }
  const imagePaths={};
  for(const [,alt,destination] of content.matchAll(imagePattern)){
    const asset=mediaPattern.exec(destination)?.[1];
    const original=byAlt.get(alt)?.shift();
    if(asset&&original)imagePaths[asset]=original;
  }
  await writeBinding(id,{file,hash:digest(bytes),imagePaths});
  return file;
}

async function syncSource(id, source) {
  const binding=await readBinding(id);
  if(!binding)return null;
  const {file,imagePaths}=binding;
  const current=await fs.readFile(file).catch(error=>{
    if(error.code==='ENOENT')throw new Error('找不到原稿，请重新关联原始 Markdown');
    throw error;
  });
  if(digest(current)!==binding.hash)throw new Error('原稿在稿间之外有改动。请先核对内容，再重新关联原稿');
  const replacements=new Map();
  for(const [, ,destination] of source.matchAll(imagePattern)){
    const asset=mediaPattern.exec(destination)?.[1];
    if(!asset||replacements.has(asset))continue;
    if(imagePaths[asset]){replacements.set(asset,imagePaths[asset]);continue;}
    const folder=path.join(path.dirname(file),'稿间图片');
    await fs.mkdir(folder,{recursive:true});
    try { await fs.copyFile(path.join(images,asset),path.join(folder,asset),require('node:fs').constants.COPYFILE_EXCL); }
    catch(error){if(error.code!=='EEXIST')throw error;}
    const relative='稿间图片/'+asset;
    imagePaths[asset]=relative;
    replacements.set(asset,relative);
  }
  const markdown=source.replace(imagePattern,(match,alt,destination)=>{
    const asset=mediaPattern.exec(destination)?.[1];
    return asset&&replacements.has(asset)?`![${alt}](${replacements.get(asset)})`:match;
  });
  const checked=await fs.readFile(file);
  if(digest(checked)!==binding.hash)throw new Error('保存期间原稿有改动，请先核对内容');
  const text=current.includes(0x0d)&&current.toString('utf8').includes('\r\n')?markdown.replace(/\r?\n/g,'\r\n'):markdown;
  const output=Buffer.from(current.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf]))?'\uFEFF'+text.replace(/^\uFEFF/,''):text);
  const hash=digest(output);
  if(hash!==binding.hash){
    const {mode}=await fs.stat(file);
    await atomicWrite(file,output,mode&0o777);
    await writeBinding(id,{...binding,hash});
  }
  return file;
}

module.exports={fileId,atomicWrite,readBinding,chooseSourceFile,bindSource,syncSource};
