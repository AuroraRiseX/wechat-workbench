'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {atomicWrite,fileId}=require('./markdown-source');

function createDraftDelivery(dataDir){
  const directory=path.join(dataDir,'wechat-deliveries');
  const sending=new Set();

  async function read(id){
    if(!fileId(id))throw Error('稿件编号无效');
    try{return JSON.parse(await fs.readFile(path.join(directory,id+'.json'),'utf8'));}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }

  async function write(id, history){
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    await atomicWrite(path.join(directory,id+'.json'),JSON.stringify(history,null,2));
  }

  async function deliver({id,article,templateFingerprint='',account='',prepare,send,verify}){
    if(!fileId(id))throw Error('稿件编号无效');
    if(sending.has(id))throw Error('这篇稿件正在同步，请稍候');
    sending.add(id);
    try{
      const history=await read(id);
      const matching=history.filter(entry=>entry.account===account);
      const key=createHash('sha256').update(JSON.stringify([article,templateFingerprint,account])).digest('hex');
      if(matching.some(entry=>['sending','unknown'].includes(entry.status))){
        throw Error('上次同步结果待核实。请先查看微信后台，再在同步记录里处理');
      }
      const latest=matching.find(entry=>entry.status==='ready');
      // 复用旧草稿前先确认它在微信侧仍然存在，否则会静默返回已失效的草稿 ID。
      // 校验出错（网络等）时按仍然存在处理，避免重复建草稿。
      const reusable=!!latest?.mediaId&&(!verify||await verify(latest.mediaId).catch(()=>true));
      if(latest?.key===key&&reusable)return latest;
      const prior=reusable?latest:{...latest,mediaId:null};
      const payload=await prepare(prior);
      const record={key,account,at:new Date().toISOString(),title:article.title,revision:article.revision,mediaId:prior?.mediaId||null,
        cover:article.cover,coverId:payload.thumb_media_id,status:'sending'};
      history.unshift(record);
      await write(id,history);
      const note={};
      try{
        record.mediaId=await send(payload,record.mediaId,note);
        record.status='ready';
        if(note.rebuiltFrom)record.note='原草稿已在微信侧失效，已自动新建草稿';
      }catch(error){
        record.status=error.wechatCode?'failed':'unknown';
        record.error=record.status==='unknown'?'微信执行结果待核实':error.message;
        await write(id,history.slice(0,50));
        throw Error(record.error);
      }
      await write(id,history.slice(0,50));
      return record;
    } finally {sending.delete(id);}
  }

  async function reconcile(id,key,{mediaId,notCreated}){
    if(sending.has(id))throw Error('这篇稿件正在同步');
    sending.add(id);
    try{
      const history=await read(id);
      const record=history.find(entry=>entry.key===key && ['unknown','sending'].includes(entry.status));
      if(!record)throw Error('没有待核实的同步记录');
      if(typeof mediaId==='string'&&mediaId.trim()){
        record.mediaId=mediaId.trim();
        record.status='ready';
      }else if(notCreated===true)record.status='dismissed';
      else throw Error('请先核实草稿是否存在');
      await write(id,history);
      return record;
    }finally{sending.delete(id);}
  }

  return {deliver,read,reconcile};
}

module.exports={createDraftDelivery};
