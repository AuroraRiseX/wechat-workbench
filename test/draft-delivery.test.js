'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createDraftDelivery}=require('../draft-delivery');

const id='fixture-article';
const article={title:'标题',author:'',digest:'',raw:'<p>正文</p>',featured:'',thumb:'',cover:'cover.jpg',revision:'r1'};

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'draft-delivery-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const deliveries=createDraftDelivery(dir);
  const sent=[];
  const prepare=async()=>({thumb_media_id:'cover-id',title:article.title});
  const send=async (payload,mediaId)=>{
    sent.push(mediaId);
    if(mediaId)await Promise.reject(Object.assign(Error('微信接口错误 40007：素材 media_id 无效'),{wechatCode:40007}));
    return 'draft-1';
  };
  return {deliveries,sent,prepare,send};
}

test('相同版本复用草稿前会确认草稿仍然存在',async t=>{
  const {deliveries,sent,prepare,send}=await fixture(t);
  const first=await deliveries.deliver({id,article,account:'wx',prepare,send});
  assert.equal(first.status,'ready');
  assert.equal(first.mediaId,'draft-1');
  assert.deepEqual(sent,[null]);

  const reused=await deliveries.deliver({id,article,account:'wx',prepare,send,verify:async()=>true});
  assert.equal(reused.mediaId,'draft-1');
  assert.deepEqual(sent,[null],'草稿存在时不应再次请求微信');

  const rebuilt=await deliveries.deliver({id,article,account:'wx',prepare,send,verify:async()=>false});
  assert.equal(rebuilt.status,'ready');
  assert.equal(rebuilt.mediaId,'draft-1');
  assert.deepEqual(sent,[null,null],'草稿失效时应新建而不是复用');
});

test('校验草稿失败时按仍然存在处理，避免重复建草稿',async t=>{
  const {deliveries,sent,prepare,send}=await fixture(t);
  await deliveries.deliver({id,article,account:'wx',prepare,send});
  const reused=await deliveries.deliver({id,article,account:'wx',prepare,send,verify:async()=>{throw Error('网络错误');}});
  assert.equal(reused.mediaId,'draft-1');
  assert.deepEqual(sent,[null]);
});
