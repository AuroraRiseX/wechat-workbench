'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const entries=['state.json','images','markdown','article-history','wechat-deliveries','wechat-source-template.json',
  'hotspot-board-history.json','github-trending.json','ai-style.json','ai-jobs.json'];
async function transfer(source,destination){
  const temporary=destination+'.'+randomUUID()+'.tmp';
  await fs.mkdir(temporary,{mode:0o700});
  try{
    for(const name of entries){
      const from=path.join(source,name);
      try{
        await fs.lstat(from);
        await fs.cp(from,path.join(temporary,name),{recursive:true,errorOnExist:true,force:false});
      }catch(error){if(error.code!=='ENOENT')throw error;}
    }
    const moved=await fs.readdir(temporary);
    if(!moved.length)throw Error('源目录没有可备份的数据');
    await fs.rename(temporary,destination);
  }finally{await fs.rm(temporary,{recursive:true,force:true}).catch(()=>{});}
}

(async()=>{
  const [command,input,output]=process.argv.slice(2);
  if(!['create','restore'].includes(command)||!input||!output)throw Error('请停止服务后使用：node scripts/backup.js create|restore <源目录> <全新目标目录>');
  const source=await fs.realpath(input);
  const destination=path.resolve(output);
  if(destination.startsWith(source+path.sep)||source===destination)throw Error('目标目录需独立于源目录');
  try{await fs.lstat(destination);throw Error('目标目录已存在，请指定全新目录');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  await transfer(source,destination);
  console.log(destination);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
