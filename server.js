'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {isIP} = require('node:net');
const {splitFollow,composeFollow} = require('./follow-template');
const {loadHotspots} = require('./hotspots');
const {createGithubTrending} = require('./github-trending');
const {fileId,atomicWrite,readBinding,chooseSourceFile,bindSource,syncSource} = require('./markdown-source');
const {renderMarkdown,styleHtml,stripArticleLinks,wechatImageURL} = require('./public/article-renderer');

const {createStudioAuth}=require('./studio-auth');
const {createArticleState}=require('./article-state');
const {createDraftDelivery}=require('./draft-delivery');
const {createDraftSync,draftRevision}=require('./draft-sync');
const {createAiStudio}=require('./ai-studio');
const {markdownPackage}=require('./studio-export');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.resolve(process.env.RING0_DATA_DIR||path.join(ROOT,'data'));
const PORT = Number(process.env.PORT || 8787);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('Invalid PORT');
const configPath = path.join(DATA, 'wechat-config.json');
const IMAGES = path.join(DATA, 'images');
const MARKDOWN = path.join(DATA, 'markdown');
const savingMarkdown = new Set();
const auth=createStudioAuth({origin:process.env.RING0_PUBLIC_ORIGIN,hash:process.env.RING0_ADMIN_HASH,syncToken:process.env.RING0_SYNC_TOKEN});
const articleState=createArticleState(DATA);
const loadGithubTrending=createGithubTrending({dataDir:DATA});
const deliveries=createDraftDelivery(DATA);
const aiStudio=createAiStudio({dataDir:DATA,allowCodex:!auth.cloud&&(process.platform==='darwin'||process.platform==='win32')});
const draftSync=createDraftSync({
  async readArticle(id){return (await articleState.read()).articles?.find(article=>article.id===id)||null;},
  async commitArticle(id, patch, expected){
    let saved=null;
    await articleState.mutate(before=>{
      const article=before.articles?.find(entry=>entry.id===id&&!entry.deletedAt);
      if(!article||draftRevision(article)!==expected)return before;
      saved={...article,...patch};
      return {...before,articles:before.articles.map(entry=>entry.id===id?saved:entry),article:before.activeArticleId===id?saved:before.article};
    });
    return saved;
  },
  async readMedia(name){try{return await fs.readFile(path.join(IMAGES,name));}catch(error){if(error.code==='ENOENT')return null;throw error;}},
  async putMedia(name,bytes){
    await fs.mkdir(IMAGES,{recursive:true,mode:0o700});
    try{await fs.writeFile(path.join(IMAGES,name),bytes,{flag:'wx',mode:0o600});}
    catch(error){if(error.code!=='EEXIST')throw error;}
  }
});

let choosingSource = false;
let tokenCache = null;
let tokenRequest = null;
let updatingCredentials = false;

async function credentials() {
  let local = {};
  try { local = JSON.parse(await fs.readFile(configPath, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('微信配置文件无法读取或 JSON 格式错误'); }
  return { appId: process.env.WECHAT_APP_ID || local.appId || '', secret: process.env.WECHAT_APP_SECRET || local.appSecret || '' };
}
function reply(res, status, data) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
  res.end(JSON.stringify(data));
}
async function jsonBody(req, limit = 4 * 1024 * 1024) {
  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new Error('请求必须使用 JSON 格式');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('请求内容过大'); chunks.push(chunk); }
  try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') throw 0; return value; }
  catch { throw new Error('请求 JSON 格式错误'); }
}
async function wxFetchOnce(url, options = {}) {
  let response;
  try { response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) }); }
  catch { throw new Error('无法连接微信接口，请检查网络、代理与账号配置'); }
  let data; try { data = await response.json(); } catch { throw new Error(`微信接口返回无效响应（HTTP ${response.status}）`); }
  if (!response.ok || data.errcode) {
    const code = data.errcode ?? response.status;
    const hints = {40001:'AppSecret 或 access_token 无效',40013:'AppID 无效，请从同一个公众号复制 AppID 和 AppSecret',40125:'AppSecret 无效，请更新为该公众号当前的 AppSecret',40164:'出口 IP 不在公众号白名单，请到微信公众平台添加',48001:'公众号未获得此接口权限',45009:'接口调用超过限制',40007:'素材 media_id 无效'};
    const ip = code === 40164 ? (String(data.errmsg || '').match(/invalid ip\s+([0-9a-f:.]+)/i)?.[1]||'') : '';
    const rejectedIp=isIP(ip)?ip:'';
    // 40007 会被多个字段同时触发（草稿 ID、封面 thumb_media_id），保留微信原文便于区分。
    const raw = code === 40007 && data.errmsg ? `（微信原文：${data.errmsg}）` : '';
    const error = new Error(`微信接口错误 ${code}：${hints[code] || data.errmsg || '请求失败'}${raw}${rejectedIp ? `（微信识别的 IP：${rejectedIp}）` : ''}`);
    error.wechatCode = code;
    error.wechatIp = rejectedIp;
    throw error;
  }
  return data;
}
async function wxFetch(url, options = {}) {
  try { return await wxFetchOnce(url, options); }
  catch (error) {
    const requestUrl = new URL(url);
    const rejectedToken = requestUrl.searchParams.get('access_token');
    if (!rejectedToken || ![40001, 40014, 42001].includes(error.wechatCode)) throw error;
    if (tokenCache?.token === rejectedToken) tokenCache = null;
    const freshToken = await accessToken();
    requestUrl.searchParams.set('access_token', freshToken);
    return wxFetchOnce(requestUrl, options);
  }
}
async function requestToken(appId,secret) {
  const u = new URL('https://api.weixin.qq.com/cgi-bin/token');
  u.search = new URLSearchParams({grant_type:'client_credential', appid:appId, secret});
  const result = await wxFetchOnce(u);
  if (!result.access_token) throw new Error('微信没有返回 access_token');
  return {appId,secret,token:result.access_token,until:Date.now()+Math.max(0,(result.expires_in||7200)-300)*1000};
}
async function accessToken() {
  const {appId, secret} = await credentials();
  if (!appId || !secret) throw new Error('请先配置微信 AppID 和 AppSecret');
  if (tokenCache && tokenCache.appId === appId && tokenCache.secret === secret && tokenCache.until > Date.now()) return tokenCache.token;
  if (tokenRequest) {
    await tokenRequest;
    return accessToken();
  }
  tokenRequest = (async () => {
    tokenCache = await requestToken(appId,secret);
    return tokenCache.token;
  })();
  try { return await tokenRequest; } finally { tokenRequest = null; }
}
async function wxPost(endpoint, payload) {
  const token = await accessToken();
  const url = new URL(`https://api.weixin.qq.com${endpoint}`); url.searchParams.set('access_token', token);
  return wxFetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
}
function required(value, label) { if (typeof value !== 'string' || !value.trim()) throw new Error(`请填写${label}`); return value.trim(); }
function imageInfo(type, raw) {
  if (!['image/jpeg', 'image/png'].includes(type)) throw new Error('正文图片请使用 JPG 或 PNG');
  raw = required(raw, '正文图片').replace(/^data:image\/(?:jpeg|png);base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('正文图片编码无效');
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length || bytes.length >= 1024 * 1024) throw new Error('微信要求正文图片小于 1 MB，请压缩后重试');
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (!(type === 'image/jpeg' ? jpeg : png)) throw new Error('图片内容与格式不符');
  return bytes;
}
async function uploadArticleImages(html) {
  const tags = html.match(/<img\b[^>]*>/gi) || [];
  const uploaded = new Map();
  for (const tag of tags) {
    const src = tag.match(/\bsrc\s*=\s*(["'])(.*?)\1/i);
    if (!src) throw new Error('正文图片地址无效，请重新粘贴图片');
    const match = src[2].match(/^\/media\/([a-f0-9]{32})\.(jpg|png)$/);
    if (!match) {
      if (wechatImageURL(src[2])) continue;
      throw new Error('正文含非本地图片，微信可能过滤外链；请将图片粘贴进正文后再同步');
    }
    if (!uploaded.has(src[2])) {
      let bytes;
      try { bytes = await fs.readFile(path.join(IMAGES, `${match[1]}.${match[2]}`)); }
      catch { throw new Error('正文图片在本机未找到，请重新粘贴图片'); }
      if (bytes.length >= 1024 * 1024) throw new Error('微信要求正文图片小于 1 MB，请重新粘贴压缩后的图片');
      const token = await accessToken();
      const url = new URL('https://api.weixin.qq.com/cgi-bin/media/uploadimg'); url.searchParams.set('access_token', token);
      const form = new FormData(); form.append('media', new Blob([bytes], {type: match[2] === 'png' ? 'image/png' : 'image/jpeg'}), `image.${match[2]}`);
      const out = await wxFetch(url, {method:'POST', body:form});
      if (typeof out.url !== 'string' || !/^https?:\/\/mmbiz\.qpic\.cn\//i.test(out.url)) throw new Error('微信未返回有效的正文图片地址');
      uploaded.set(src[2], out.url);
    }
    html = html.replace(tag, tag.replace(src[0], `src="${uploaded.get(src[2]).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`));
  }
  return html;
}
function validHost(req) {
  const host=(req.headers.host||'').toLowerCase();
  return auth.cloud?host===auth.host:[`127.0.0.1:${PORT}`,`localhost:${PORT}`].includes(host);
}
function validOrigin(req) {
  const origin=req.headers.origin;
  return !origin||(auth.cloud?origin===auth.origin:[`http://127.0.0.1:${PORT}`,`http://localhost:${PORT}`].includes(origin));
}
const contentTypes = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
const server = http.createServer(async (req,res) => {
  if (!validHost(req) || !validOrigin(req)) return reply(res,403,{error:'请求来源不被允许'});
  const pathname = new URL(req.url, 'http://localhost').pathname;
  try {
    if(await auth.handle(req,res,pathname,jsonBody,reply))return;
    if((pathname.startsWith('/api/')||pathname.startsWith('/media/'))&&!auth.authorized(req,pathname)){
      return reply(res,401,{error:'请登录 Ring0 Studio'});
    }
    const syncStatusRoute=/^\/api\/sync\/articles\/([\w-]{1,80})\/status$/.exec(pathname);
    if(syncStatusRoute){
      const file=path.join(DATA,'draft-sync-status',syncStatusRoute[1]+'.json');
      if(req.method==='GET'){
        const status=await fs.readFile(file,'utf8').then(JSON.parse).catch(error=>{
          if(error.code==='ENOENT')return null;
          throw error;
        });
        return reply(res,200,{status});
      }
      if(req.method==='PUT'){
        const {state,revision}=await jsonBody(req,2048);
        if(!['synced','conflict','pending','unbound'].includes(state)||
           (revision!==undefined&&!/^[a-f0-9]{64}$/.test(revision)))throw Error('同步状态无效');
        if(state==='unbound')await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
        else{
          await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
          await atomicWrite(file,JSON.stringify({state,revision,at:new Date().toISOString()}));
        }
        return reply(res,200,{ok:true});
      }
    }
    if(pathname.startsWith('/api/sync/')){
      const result=await draftSync.handle(pathname,req.method,req.method==='PUT'?await jsonBody(req):undefined);
      if(result)return reply(res,result.status,result.body);
    }
    if(pathname.startsWith('/api/ai/')){
      const body=['POST','PUT','PATCH'].includes(req.method)?await jsonBody(req,512*1024):undefined;
      const result=await aiStudio.handle(pathname,req.method,body);
      if(result)return reply(res,result.status,result.body);
    }
    if (pathname === '/api/app-info' && req.method === 'GET') {
      return reply(res,200,{app:'gaojian-workbench',rootHash:crypto.createHash('sha256').update(ROOT).digest('hex')});
    }
    if (pathname === '/api/hotspots' && req.method === 'GET') {
      const refresh=new URL(req.url,'http://localhost').searchParams.get('refresh')==='1';
      const [hotspots,githubTrending]=await Promise.all([loadHotspots(refresh),loadGithubTrending(refresh)]);
      return reply(res,200,{...hotspots,githubTrending});
    }
    if (pathname === '/api/markdown/source' && req.method === 'GET') {
      if(auth.cloud||process.env.RING0_DATA_DIR)return reply(res,200,{file:null,cloud:auth.cloud});
      const id=new URL(req.url,'http://localhost').searchParams.get('id');
      if(!fileId(id))return reply(res,400,{error:'文章信息无效'});
      return reply(res,200,{file:(await readBinding(id))?.file||null});
    }
    if (pathname === '/api/markdown/source' && req.method === 'POST') {
      if(auth.cloud||process.env.RING0_DATA_DIR)return reply(res,400,{error:'请使用本机同步程序来关联原稿'});
      const {id,content}=await jsonBody(req);
      if(!fileId(id)||typeof content!=='string')return reply(res,400,{error:'文章信息无效'});
      if(choosingSource||savingMarkdown.has(id))return reply(res,409,{error:'请等待当前 Markdown 操作完成'});
      choosingSource=true;
      savingMarkdown.add(id);
      try {
        const file=await chooseSourceFile();
        return reply(res,200,{file:file?await bindSource(id,file,content):null});
      } finally { choosingSource=false; savingMarkdown.delete(id); }
    }
    if (pathname === '/api/markdown' && req.method === 'PUT') {
      const {id,title,content}=await jsonBody(req);
      if(!fileId(id)||typeof content!=='string'||typeof title!=='string'){
        return reply(res,400,{error:'文章信息不完整，无法保存 Markdown'});
      }
      const name=id+'.md';
      const heading=title.replace(/[\r\n]+/g,' ').trim();
      const body=content.replace(/^(?:[ \t]*\r?\n)* {0,3}#[ \t]+[^\r\n]+(?:\r?\n|$)(?:[ \t]*\r?\n)*/,'');
      const source=heading?'# '+heading+'\n\n'+body:content;
      const markdown=source.replace(/(!\[[^\]\n]*\]\()\/media\/([a-f0-9]{32}\.(?:jpg|png))(?=\))/gi,'$1../images/$2');
      if(savingMarkdown.has(id))return reply(res,409,{error:'请等待当前 Markdown 操作完成'});
      savingMarkdown.add(id);
      try {
        await fs.mkdir(MARKDOWN,{recursive:true,mode:0o700});
        await atomicWrite(path.join(MARKDOWN,name),markdown);
        try { return reply(res,200,{path:'data/markdown/'+name,source:auth.cloud||process.env.RING0_DATA_DIR?null:await syncSource(id,source)}); }
        catch(error) { return reply(res,200,{path:'data/markdown/'+name,sourceError:error.message}); }
      } finally { savingMarkdown.delete(id); }
    }
    if (pathname === '/api/state' && req.method === 'GET') {
      const state=await articleState.read();
      res.setHeader('X-Studio-Revision',articleState.revisionOf(state));
      return reply(res,200,state);
    }
    if (pathname === '/api/state' && req.method === 'PUT') {
      const body=articleState.validate(await jsonBody(req));
      const result=await articleState.mutate((before,revision)=>{
        if(req.headers['x-studio-revision']!==revision)throw Object.assign(Error('稿件已在另一处更新。请保留本次修改并核对最新版本。'),{statusCode:409});
        return body;
      });
      return reply(res,200,{ok:true,revision:result.revision});
    }
    const historyRoute=/^\/api\/articles\/([\w-]{1,80})\/history$/.exec(pathname);
    if(historyRoute && req.method==='GET')return reply(res,200,{versions:await articleState.history(historyRoute[1])});
    const exportRoute=/^\/api\/articles\/([\w-]{1,80})\/export$/.exec(pathname);
    if(exportRoute&&req.method==='POST'){
      const {title,content}=await jsonBody(req);
      if(typeof title!=='string'||typeof content!=='string')throw Error('稿件无效');
      const file=await markdownPackage({title,content},IMAGES);
      const filename=(title.trim().slice(0,64)||'未命名文章')+'.'+file.extension;
      res.writeHead(200,{'Content-Type':file.type,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/'/g,'%27')}`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      return res.end(file.bytes);
    }
    const deliveryRoute=/^\/api\/articles\/([\w-]{1,80})\/deliveries$/.exec(pathname);
    if(deliveryRoute && req.method==='GET')return reply(res,200,{records:await deliveries.read(deliveryRoute[1])});
    if(deliveryRoute && req.method==='POST'){
      const body=await jsonBody(req,8192);
      return reply(res,200,{record:await deliveries.reconcile(deliveryRoute[1],body.key,body)});
    }
    if (pathname === '/api/wechat/status' && req.method === 'GET') {
      const c = await credentials();
      const status = {configured:!!(c.appId && c.secret), appIdConfigured:!!c.appId, appSecretConfigured:!!c.secret, environmentManaged:!!(process.env.WECHAT_APP_ID||process.env.WECHAT_APP_SECRET), connected:false, draftAccess:false};
      if (!status.configured) return reply(res,200,status);
      try {
        const token = await accessToken(); status.connected = true;
        const url = new URL('https://api.weixin.qq.com/cgi-bin/draft/count'); url.searchParams.set('access_token', token);
        const data = await wxFetch(url); status.draftAccess = true; status.draftCount = data.total_count;
      } catch (e) { status.error = e.message; status.errorCode=e.wechatCode; status.rejectedIp=e.wechatIp||undefined; }
      return reply(res,200,status);
    }
    if (pathname === '/api/wechat/credentials' && req.method === 'PUT') {
      if (process.env.WECHAT_APP_ID || process.env.WECHAT_APP_SECRET) return reply(res,409,{error:'当前使用启动环境中的凭证，请在启动配置中更新。'});
      if(updatingCredentials)return reply(res,409,{error:'正在验证另一组凭证，请稍后重试。'});
      const b=await jsonBody(req,8192);
      if(updatingCredentials)return reply(res,409,{error:'正在验证另一组凭证，请稍后重试。'});
      updatingCredentials=true;
      let tmp;
      try {
        const appId=String(b.appId||'').trim()||(await credentials()).appId;
        const secret=String(b.appSecret||'').trim();
        if(!/^wx[a-f0-9]{16}$/i.test(appId||''))throw new Error('请填写有效的公众号 AppID。');
        if(!/^[a-f0-9]{32}$/i.test(secret))throw new Error('请填写 32 位 AppSecret。');
        const verified=await requestToken(appId,secret);
        await fs.mkdir(DATA,{recursive:true,mode:0o700});
        tmp=path.join(DATA,`wechat-config.${crypto.randomUUID()}.tmp`);
        await fs.writeFile(tmp,JSON.stringify({appId,appSecret:secret},null,2)+'\n',{mode:0o600,flag:'wx'});
        await fs.rename(tmp,configPath);
        tokenCache=verified;
        return reply(res,200,{ok:true});
      } catch(e) {
        return reply(res,400,{error:e.message,errorCode:e.wechatCode,rejectedIp:e.wechatIp||undefined});
      } finally {
        updatingCredentials=false;
        if(tmp)await fs.rm(tmp,{force:true}).catch(()=>{});
      }
    }
    if (pathname === '/api/follow-template' && req.method === 'GET') {
      const saved=JSON.parse(await fs.readFile(path.join(DATA,'wechat-source-template.json'),'utf8'));
      const content=saved.news_item?.[0]?.content || '';
      const {before,after,accountCard,...preview}=splitFollow(content);
      return reply(res,200,{...preview,image:saved.previewImage || preview.image});
    }
    if (pathname === '/api/wechat/import-follow-template' && req.method === 'POST') {
      await jsonBody(req);
      let match;
      for(let offset=0;offset<200;offset+=20){
        const result=await wxPost('/cgi-bin/draft/batchget',{offset,count:20,no_content:0});
        for(const item of result.item||[]) for(const news of item.content?.news_item||[]){
          if(/^引导关注模[板版]$/.test(String(news.title||'').trim()) && (!match || item.update_time>match.time)) match={news,time:item.update_time};
        }
        if(offset+20 >= (result.total_count||0)) break;
      }
      if(!match) throw new Error('未找到名为“引导关注模版”或“引导关注模板”的微信草稿');
      const {before,after,accountCard,...preview}=splitFollow(match.news.content);
      if(!preview.image) throw new Error('模板名片后未找到文末图片，请检查微信草稿');
      const imageURL=new URL(preview.image);
      if(!['http:','https:'].includes(imageURL.protocol)||imageURL.hostname!=='mmbiz.qpic.cn') throw new Error('模板图片不是微信素材地址');
      imageURL.protocol='https:';
      const response=await fetch(imageURL,{signal:AbortSignal.timeout(20000),redirect:'error'});
      if(!response.ok) throw new Error('微信模板图片下载失败');
      const bytes=Buffer.from(await response.arrayBuffer());
      const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
      const jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
      if((!png&&!jpg)||bytes.length>10*1024*1024) throw new Error('模板图片格式或大小不受支持');
      const name=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,32)+(png?'.png':'.jpg');
      await fs.mkdir(IMAGES,{recursive:true}); await fs.writeFile(path.join(IMAGES,name),bytes,{mode:0o600});
      const sourcePath=path.join(DATA,'wechat-source-template.json');
      try{await fs.copyFile(sourcePath,path.join(DATA,`wechat-source-template.${Date.now()}.backup.json`));}catch(e){if(e.code!=='ENOENT')throw e;}
      const previewImage='/media/'+name;
      const temp=sourcePath+'.tmp'; await fs.writeFile(temp,JSON.stringify({news_item:[match.news],previewImage},null,2),{mode:0o600});await fs.rename(temp,sourcePath);
      return reply(res,200,{preview:{...preview,image:previewImage},template:{name:'引导关注模版',author:match.news.author||preview.account,body:'',footer:'',image:'',wechatFollowTemplate:true}});
    }
    if (pathname === '/api/images' && req.method === 'POST') {
      const b = await jsonBody(req, 2 * 1024 * 1024);
      const bytes = imageInfo(b.type, b.data); const ext = b.type === 'image/png' ? 'png' : 'jpg';
      const filename = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      await fs.mkdir(IMAGES, {recursive:true, mode:0o700});
      await fs.writeFile(path.join(IMAGES, filename), bytes, {mode:0o600, flag:'wx'});
      return reply(res,200,{url:`/media/${filename}`});
    }
    if (pathname.startsWith('/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const match = pathname.match(/^\/media\/([a-f0-9]{32})\.(jpg|png)$/);
      if (!match) return reply(res,404,{error:'图片不存在'});
      const data = await fs.readFile(path.join(IMAGES, `${match[1]}.${match[2]}`));
      res.writeHead(200, {'Content-Type': match[2] === 'png' ? 'image/png' : 'image/jpeg', 'X-Content-Type-Options':'nosniff', 'Cache-Control':'private, max-age=3600'});
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
    if (pathname === '/api/wechat/cover' && req.method === 'POST') {
      const b = await jsonBody(req, 15*1024*1024);
      const name = String(b.name || 'cover.jpg').replace(/[^a-zA-Z0-9._-]/g,'_');
      const type = b.type || 'image/jpeg'; if (!['image/jpeg','image/png'].includes(type)) throw new Error('封面请使用 JPG 或 PNG 图片');
      let raw = required(b.data,'封面图片'); raw = raw.replace(/^data:image\/(?:jpeg|png);base64,/, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('封面图片编码无效');
      const bytes = Buffer.from(raw,'base64'); if (!bytes.length || bytes.length > 10*1024*1024) throw new Error('封面图片大小需不超过 10MB');
      const token = await accessToken(); const url = new URL('https://api.weixin.qq.com/cgi-bin/material/add_material'); url.searchParams.set('access_token',token); url.searchParams.set('type','image');
      const form = new FormData(); form.append('media',new Blob([bytes],{type}),name);
      const out = await wxFetch(url,{method:'POST',body:form});
      if (!out.media_id) throw new Error('微信未返回封面素材 ID');
      return reply(res,200,{mediaId:out.media_id,media_id:out.media_id});
    }
    if (pathname === '/api/wechat/draft' && req.method === 'POST') {
      const b = await jsonBody(req); const a = b.article && typeof b.article === 'object' ? b.article : b;
      const title=required(a.title,'文章标题');
      const cover=/^\/media\/([a-f0-9]{32}\.(?:jpg|png))$/.exec(a.coverUrl||'');
      const thumb=cover?'':required(a.thumb_media_id||a.thumbMediaId,'封面素材 ID');
      let follow='';
      if(a.wechatFollowTemplate===true){
        const saved=JSON.parse(await fs.readFile(path.join(DATA,'wechat-source-template.json'),'utf8'));
        follow=saved.news_item?.[0]?.content;
        if(typeof follow!=='string'||!follow.includes('mp-common-profile'))throw Error('微信关注模板缺失或不含公众号名片');
      }
      const raw=typeof a.markdown==='string'?renderMarkdown(a.markdown,{hideTitle:true}):styleHtml(required(a.html||a.content,'文章正文'));
      required(raw,'文章正文');
      const featured=follow&&typeof a.featuredMarkdown==='string'?renderMarkdown(a.featuredMarkdown):'';
      let revision;
      if(a.requireSavedVersion===true){
        const saved=(await articleState.read()).articles?.find(entry=>entry.id===a.id&&!entry.deletedAt);
        if(!saved||saved.title.trim()!==title||saved.content!==a.markdown||String(saved.author||'')!==String(a.author||'')||
           String(saved.digest||'')!==String(a.digest||'')||(saved.coverUrl||'')!==(a.coverUrl||'')||
           (saved.thumb_media_id||'')!==(a.thumb_media_id||'')||Boolean(saved.wechatFollowTemplate)!==Boolean(a.wechatFollowTemplate)){
          return reply(res,409,{error:'审阅的版本已变化，请核对当前稿件后重新同步'});
        }
        revision=articleState.revisionOf(saved);
      }
      const input={title,author:String(a.author||''),digest:String(a.digest||''),raw,featured,thumb,cover:cover?.[1],revision};
      const prepare=async prior=>{
        let coverId=thumb|| (prior?.cover===input.cover?prior.coverId:null);
        if(!coverId){
          const bytes=await fs.readFile(path.join(IMAGES,input.cover));
          const token=await accessToken();
          const url=new URL('https://api.weixin.qq.com/cgi-bin/material/add_material');
          url.searchParams.set('access_token',token);
          url.searchParams.set('type','image');
          const form=new FormData();
          form.append('media',new Blob([bytes],{type:input.cover.endsWith('.png')?'image/png':'image/jpeg'}),input.cover);
          const result=await wxFetch(url,{method:'POST',body:form});
          coverId=required(result.media_id,'微信封面素材 ID');
        }
        const content=await uploadArticleImages(stripArticleLinks(raw+featured));
        return {title,author:input.author,digest:input.digest,content:follow?stripArticleLinks(composeFollow(follow,content)):content,thumb_media_id:coverId};
      };
      const send=async (article,mediaId,note)=>{
        if(mediaId){
          try{
            await wxPost('/cgi-bin/draft/update',{media_id:mediaId,index:0,articles:article});
            return mediaId;
          }catch(error){
            // 40007：微信草稿箱里已经找不到这条草稿（被发表、删除或换过账号），
            // 继续用旧 ID 更新只会每次都失败，这里降级为新建一条草稿。
            if(error.wechatCode!==40007)throw error;
            if(note)note.rebuiltFrom=mediaId;
          }
        }
        const out=await wxPost('/cgi-bin/draft/add',{articles:[article]});
        if(!out.media_id)throw Error('微信未返回草稿 ID');
        return out.media_id;
      };
      // 复用草稿前先查一次，草稿被发表或删除后及时改为新建，而不是"假成功"。
      const verify=async mediaId=>{
        try{await wxPost('/cgi-bin/draft/get',{media_id:mediaId});return true;}
        catch(error){return error.wechatCode===40007?false:true;}
      };
      if(fileId(a.id)){
        const {appId}=await credentials();
        // Authentication and whitelist failures happen before the remote write boundary.
        await accessToken();
        const record=await deliveries.deliver({id:a.id,article:input,templateFingerprint:follow,account:appId,prepare,send,verify});
        return reply(res,200,{mediaId:record.mediaId,media_id:record.mediaId,...(record.note?{note:record.note}:{})});
      }
      const mediaId=await send(await prepare(),null);
      return reply(res,200,{mediaId,media_id:mediaId});
    }
    if (pathname === '/api/wechat/publish' && req.method === 'POST') {
      const b = await jsonBody(req); const media = required(b.media_id || b.mediaId,'草稿 ID');
      const out = await wxPost('/cgi-bin/freepublish/submit',{media_id:media});
      if (!out.publish_id) throw new Error('微信未返回发表任务 ID');
      return reply(res,200,{publishId:String(out.publish_id),publish_id:String(out.publish_id),status:'submitted',message:'已提交发表任务，尚未确认发表成功；该接口不等同于向粉丝群发。'});
    }
    if (pathname === '/api/wechat/publish-status' && req.method === 'POST') {
      const b = await jsonBody(req); const id = required(String(b.publish_id || b.publishId || ''),'发表任务 ID');
      const out = await wxPost('/cgi-bin/freepublish/get',{publish_id:id});
      return reply(res,200,out);
    }
    if (pathname.startsWith('/api/')) return reply(res,404,{error:'接口不存在'});
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res,405,{error:'不支持此请求'});
    let target = pathname === '/' ? '/index.html' : pathname;
    target = decodeURIComponent(target); const file = path.resolve(PUBLIC, '.' + target);
    if (!file.startsWith(PUBLIC + path.sep)) return reply(res,403,{error:'无法访问'});
    const data = await fs.readFile(file); res.writeHead(200,{'Content-Type':contentTypes[path.extname(file)] || 'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}); res.end(req.method === 'HEAD' ? undefined : data);
  } catch (err) { if (err.code === 'ENOENT') return reply(res,404,{error:'文件不存在'}); return reply(res,err.statusCode||400,{error:err.message || '请求失败'}); }
});
server.listen(PORT,auth.cloud&&process.env.RING0_LISTEN_HOST==='0.0.0.0'?'0.0.0.0':'127.0.0.1',() => console.log(`公众号工作台已启动：http://127.0.0.1:${PORT}`));
