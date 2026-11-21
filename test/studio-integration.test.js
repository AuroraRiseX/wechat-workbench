'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const net=require('node:net');
const {passwordHash}=require('../studio-auth');
const {cloudClient,syncBinding}=require('../scripts/sync-drafts');
const run=promisify(execFile);
const root=path.resolve(__dirname,'..');

async function freePort(){
  const probe=net.createServer();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  return port;
}

test('authenticated HTTP workflow: stale browser, native Markdown, immutable history, archive export, and WeChat delivery',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ring0-integration-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const data=path.join(folder,'data');
  await fs.mkdir(data);
  const password='fixture password 123';
  const token='fixtureToken0123456789abcdefghijklmnop';
  const port=await freePort();
  const origin='http://127.0.0.1:'+port;
  const calls=path.join(folder,'calls.jsonl');
  const mock=path.join(folder,'mock.cjs');
  await fs.writeFile(mock,`
const fs=require('node:fs');
global.fetch=async (address,options)=>{
  const {hostname,pathname}=new URL(address);
  if(hostname!=='api.weixin.qq.com')throw Error('Unexpected outbound request');
  if(pathname.endsWith('/token'))return Response.json({access_token:'fixture'});
  if(pathname.endsWith('/uploadimg'))return Response.json({url:'https://mmbiz.qpic.cn/mock/art.png'});
  if(pathname.endsWith('/add_material'))return Response.json({media_id:'fixture-cover'});
  if(pathname.endsWith('/draft/get'))return Response.json({news_item:[{title:'fixture'}]});
  if(pathname.endsWith('/draft/add')||pathname.endsWith('/draft/update')){
    const body=JSON.parse(options.body);
    fs.appendFileSync(process.env.FIXTURE_CALLS,JSON.stringify({pathname,body})+'\\n');
    if((Array.isArray(body.articles)?body.articles[0]:body.articles).title==='结果未知')throw Error('Connection reset');
    if(pathname.endsWith('/draft/update')&&(Array.isArray(body.articles)?body.articles[0]:body.articles).title==='草稿已失效')return Response.json({errcode:40007,errmsg:'invalid media_id'});
    return Response.json({media_id:'fixture-draft',errcode:0});
  }
  throw Error('Unexpected mock route');
};`);
  const server=spawn(process.execPath,['--require',mock,path.join(root,'server.js')],{
    env:{...process.env,PORT:String(port),RING0_PUBLIC_ORIGIN:'',RING0_DATA_DIR:data,
      RING0_ADMIN_HASH:await passwordHash(password),RING0_SYNC_TOKEN:token,
      WECHAT_APP_ID:'fixture',WECHAT_APP_SECRET:'fixture',FIXTURE_CALLS:calls},stdio:'pipe'
  });
  t.after(async()=>{
    if(server.exitCode===null){
      const stopped=new Promise(resolve=>server.once('exit',resolve));
      server.kill();
      await stopped;
    }
  });
  await new Promise((resolve,reject)=>{
    server.stdout.once('data',resolve);
    server.once('error',reject);
    server.once('exit',code=>reject(Error('Server exited: '+code)));
  });
  let cookie;
  const call=(route,{method='GET',body,headers={},loggedIn=true}={})=>fetch(origin+route,{
    method,headers:{...(loggedIn&&cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{}),...headers},
    body:body?JSON.stringify(body):undefined
  });
  assert.equal((await call('/api/state')).status,401);
  const login=await call('/api/auth/login',{method:'POST',body:{password}});
  assert.equal(login.status,200);
  assert.match(login.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict/);
  cookie=login.headers.get('Set-Cookie').split(';')[0];
  const seed=await call('/api/state');
  const empty=seed.headers.get('X-Studio-Revision');
  const id='fixture-one';
  const article={id,title:'同步测试',content:'第一段。\n\n第二段。'};
  const webState={articles:[article],activeArticleId:id};
  async function store(body,revision){
    return call('/api/state',{method:'PUT',body,headers:{'X-Studio-Revision':revision}});
  }
  let saved=await store(webState,empty);
  assert.equal(saved.status,200);
  let version=(await saved.json()).revision;
  const badBrowser=await store({...webState,articles:[{...article,content:'过期内容'}]},empty);
  assert.equal(badBrowser.status,409);
  assert.equal((await call('/api/state',{loggedIn:false,headers:{Authorization:'Bearer '+token}})).status,401);
  const original=path.join(folder,'稿件.md');
  await fs.writeFile(original,'# 同步测试\n\n第一段。\n\n第二段。\n');
  const file=await fs.realpath(original);
  const binding={id,file,base:null,assets:{}};
  const client=cloudClient(origin,token);
  const config=path.join(folder,'bindings.json');
  assert.match((await syncBinding(binding,client,config)).label,/已同步/);
  saved=await store({...webState,articles:[{...article,content:'浏览器改第一段。\n\n第二段。'}]},version);
  assert.equal(saved.status,200);
  await fs.writeFile(file,'# 同步测试\n\n第一段。\n\nMac 改第二段。\n');
  assert.match((await syncBinding(binding,client,config)).label,/合并/);
  const current=await call('/api/state');
  version=current.headers.get('X-Studio-Revision');
  assert.equal((await current.json()).article.content,'浏览器改第一段。\n\nMac 改第二段。');
  assert.match(await fs.readFile(file,'utf8'),/浏览器改第一段/);
  const {versions}=await (await call('/api/articles/'+id+'/history')).json();
  assert.ok(versions.some(record=>record.article.content===article.content));

  const picture='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=';
  const image=await call('/api/images',{method:'POST',body:{type:'image/png',data:picture}});
  const {url}=await image.json();
  assert.match(url,/^\/media\//);
  const markdown='图片测试\n\n![照片]('+url+')';
  const exported=await call('/api/articles/'+id+'/export',{method:'POST',body:{title:'同步测试',content:markdown}});
  assert.equal(exported.headers.get('Content-Type'),'application/zip');
  const zip=path.join(folder,'draft.zip');
  await fs.writeFile(zip,Buffer.from(await exported.arrayBuffer()));
  const output=await run('unzip',['-p',zip,'article.md'],{encoding:'utf8'});
  assert.match(output.stdout,/!\[照片\]\(images\//);

  const deliver=(title,body=markdown)=>call('/api/wechat/draft',{method:'POST',body:{article:{id,title,markdown:body,coverUrl:url}}});
  const staleApproval=await call('/api/wechat/draft',{method:'POST',body:{article:{id,title:'冲突标题',markdown,coverUrl:url,requireSavedVersion:true}}});
  assert.equal(staleApproval.status,409);
  assert.equal((await deliver('稿件第一版')).status,200);
  assert.equal((await deliver('稿件第一版')).status,200);
  assert.equal((await deliver('稿件第二版',markdown+'\n\n新正文')).status,200);
  assert.equal((await deliver('结果未知')).status,400);
  assert.equal((await deliver('结果未知')).status,400);
  const requests=(await fs.readFile(calls,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(requests.map(call=>call.pathname),['/cgi-bin/draft/add','/cgi-bin/draft/update','/cgi-bin/draft/update']);
  assert.equal(requests[1].body.media_id,'fixture-draft');
  assert.match(requests[0].body.articles[0].content,/height:auto/);
  assert.equal(requests[0].body.articles[0].thumb_media_id,'fixture-cover');
  const {records}=await (await call('/api/articles/'+id+'/deliveries')).json();
  assert.equal(records[0].status,'unknown');
  // 先把「结果未知」的记录核实掉，才能继续同步。
  for(const record of records.filter(entry=>entry.status==='unknown')){
    assert.equal((await call('/api/articles/'+id+'/deliveries',{method:'POST',body:{key:record.key,mediaId:'',notCreated:true}})).status,200);
  }
  // 草稿在微信侧失效（40007）时降级为新建草稿，而不是一直重试旧 ID。
  assert.equal((await deliver('草稿已失效')).status,200);
  const retried=(await fs.readFile(calls,'utf8')).trim().split('\n').map(JSON.parse).slice(-2);
  assert.deepEqual(retried.map(call=>call.pathname),['/cgi-bin/draft/update','/cgi-bin/draft/add']);
  const rebuilt=(await (await call('/api/articles/'+id+'/deliveries')).json()).records[0];
  assert.equal(rebuilt.status,'ready');
  assert.equal(rebuilt.note,'原草稿已在微信侧失效，已自动新建草稿');
  assert.equal(rebuilt.mediaId,'fixture-draft');
  await run(process.execPath,[path.join(root,'scripts/backup.js'),'create',data,path.join(folder,'backup')]);
  await run(process.execPath,[path.join(root,'scripts/backup.js'),'restore',path.join(folder,'backup'),path.join(folder,'restore')]);
  assert.deepEqual(await fs.readFile(path.join(folder,'restore/state.json')),await fs.readFile(path.join(data,'state.json')));
  assert.deepEqual(await fs.readFile(path.join(folder,'restore/images',path.basename(url))),Buffer.from(picture,'base64'));
});
