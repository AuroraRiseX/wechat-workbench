'use strict';

const {randomBytes, scrypt, timingSafeEqual, createHash} = require('node:crypto');
const {promisify} = require('node:util');
const derive = promisify(scrypt);
const SESSION_HOURS = 24;
const cookieName = 'ring0_session';

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

function equalText(a, b) {
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function createStudioAuth({origin, hash, syncToken}) {
  const parsed = origin ? new URL(origin) : null;
  if(parsed && (parsed.origin !== origin || parsed.protocol !== 'https:'))throw new Error('RING0_PUBLIC_ORIGIN 必须是 HTTPS 站点源地址');
  if((parsed || hash || syncToken) && !/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(hash||''))throw new Error('请配置 RING0_ADMIN_HASH，使用 scripts/admin-password.js 生成');
  if(syncToken && syncToken.length < 32)throw new Error('RING0_SYNC_TOKEN 至少 32 个字符');
  const sessions = new Map();
  const enabled = Boolean(hash);
  const cookie = (value, age) => cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(parsed?'; Secure':'');
  let loginWindow=0, loginCount=0;

  function sessionId(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)ring0_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  }
  function authorized(req, pathname) {
    if(!enabled)return true;
    if(syncToken && (/^\/api\/sync(?:\/|$)/.test(pathname)||pathname==='/api/images'||pathname.startsWith('/media/')) &&
       typeof req.headers.authorization==='string' && equalText(req.headers.authorization,'Bearer '+syncToken))return true;
    const id=sessionId(req);
    const expiry=sessions.get(id);
    return Boolean(expiry && expiry>Date.now());
  }

  async function handle(req, res, pathname, jsonBody, reply) {
    if(pathname==='/api/auth/session' && req.method==='GET'){
      reply(res,200,{required:enabled,authenticated:authorized(req,pathname),cloud:Boolean(parsed)});
      return true;
    }
    if(pathname==='/api/auth/login' && req.method==='POST'){
      if(!enabled){reply(res,200,{ok:true});return true;}
      const now=Date.now();
      if(now-loginWindow>=60000){loginWindow=now;loginCount=0;}
      if(++loginCount>8){reply(res,429,{error:'登录尝试过多，请一分钟后再试'});return true;}
      const {password}=await jsonBody(req,8192);
      if(typeof password!=='string'||password.length>512){reply(res,400,{error:'请输入管理员密码'});return true;}
      const [salt,expected]=hash.split(':');
      if(!equalText((await derive(password,salt,64)).toString('hex'),expected)){
        reply(res,401,{error:'密码不正确'});return true;
      }
      for(const [id,expiry] of sessions)if(expiry<=now)sessions.delete(id);
      if(sessions.size>=50)sessions.delete(sessions.keys().next().value);
      const id=randomBytes(32).toString('hex');
      sessions.set(id, now+SESSION_HOURS*3600000);
      res.setHeader('Set-Cookie',cookie(id,SESSION_HOURS*3600));
      reply(res,200,{ok:true});
      return true;
    }
    if(pathname==='/api/auth/logout' && req.method==='POST'){
      sessions.delete(sessionId(req));
      res.setHeader('Set-Cookie',cookie('',0));
      reply(res,200,{ok:true});
      return true;
    }
    return false;
  }
  return {enabled, origin:parsed?.origin, host:parsed?.host, cloud:Boolean(parsed), authorized, handle};
}

module.exports={createStudioAuth,passwordHash};
