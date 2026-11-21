'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {atomicWrite,fileId}=require('./markdown-source');

const revisionOf=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function createArticleState(directory){
  const file=path.join(directory,'state.json');
  const historyDir=path.join(directory,'article-history');
  let tail=Promise.resolve();

  async function read(){
    try{return JSON.parse(await fs.readFile(file,'utf8'));}
    catch(error){if(error.code==='ENOENT')return {};throw error;}
  }

  function mutate(change){
    const result=tail.then(async()=>{
      const before=await read();
      const after=await change(before,revisionOf(before));
      if(after!==before){
        await fs.mkdir(directory,{recursive:true,mode:0o700});
        const original=new Map((before.articles||[]).map(article=>[article.id,article]));
        for(const article of after.articles||[]){
          const prior=original.get(article.id);
          if(prior && revisionOf(prior)!==revisionOf(article))await archive(prior);
        }
        await atomicWrite(file,JSON.stringify(after,null,2));
      }
      return {state:after,revision:revisionOf(after)};
    });
    tail=result.catch(()=>{});
    return result;
  }

  async function history(id){
    if(!fileId(id))throw Error('稿件编号无效');
    try{return JSON.parse(await fs.readFile(path.join(historyDir,id+'.json'),'utf8'));}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }

  async function archive(article){
    const versions=await history(article.id);
    const key=revisionOf(article);
    if(versions[0]?.key===key)return;
    versions.unshift({key,at:new Date().toISOString(),article});
    // Keep large drafts from making every edit rewrite an unbounded history file.
    await fs.mkdir(historyDir,{recursive:true,mode:0o700});
    await atomicWrite(path.join(historyDir,article.id+'.json'),JSON.stringify(versions.slice(0,20)));
  }

  function validate(next){
    if(!Array.isArray(next.articles)||!next.articles.length)throw Error('文章列表为空');
    const seen=new Set();
    for(const article of next.articles){
      if(!fileId(article?.id)||seen.has(article.id)||typeof article.title!=='string'||typeof article.content!=='string')throw Error('文章数据无效');
      seen.add(article.id);
    }
    const active=next.articles.find(article=>article.id===next.activeArticleId && !article.deletedAt);
    if(!active)throw Error('当前文章不存在');
    return {...next,article:active};
  }

  return {read,mutate,validate,revisionOf,history};
}

module.exports={createArticleState};
