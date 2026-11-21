'use strict';

const {passwordHash}=require('../studio-auth');
(async()=>{
  const chunks=[];
  for await(const chunk of process.stdin)chunks.push(chunk);
  const password=Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');
  if(password.length<12||password.length>512)throw new Error('密码需至少 12 字符，最多 512 字符');
  console.log(await passwordHash(password));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
