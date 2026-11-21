'use strict';

const studioTopicList=$('#topicSpotlightList');
const studioTime=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
let studioVersions=[];
let aiActive=null;
let aiCandidate=null;
let topicChoices=[];

$('#studioLoginForm').onsubmit=async event=>{
 event.preventDefault();
 const status=$('#studioLoginStatus');
 const button=event.currentTarget.querySelector('button');
 button.disabled=true;
 try{
  await api('/api/auth/login',{method:'POST',body:JSON.stringify({password:$('#studioPassword').value})});
  $('#studioPassword').value='';
  status.textContent='';
  await bootWorkspace();
 }catch(error){status.textContent=error.message;}
 finally{button.disabled=false;}
};
$('#studioLogout').onclick=async()=>{
 if(studioDirty)rememberPending();
 try{await api('/api/auth/logout',{method:'POST',body:'{}'});location.reload();}
 catch(error){toast(error.message);}
};

function recommendTopics(items){
 const edges={
  '开源项目':'找出它解决的一个具体问题，说明适用人群、操作成本和局限。',
  '模型发布':'从开发者实际能用到的改变切入，核对可用版本、入口和限制。',
  '平台热榜':'解释热搜背后发生了什么，并核对标题与原始消息是否一致。',
  '行业动态':'挑一个会影响开发者或创作者的变化，解释原因和后续观察点。',
  '社区讨论':'从争议最大的一个判断入手，对照原始资料与两种真实观点。'
 };
 const unique=[];
 for(const item of items){
  const key=item.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  if(key.length<4||unique.some(row=>row.key===key||(key.length>14&&row.key.length>14&&(row.key.includes(key)||key.includes(row.key)))))continue;
  unique.push({item,key});
 }
 const diverse=[];
 for(const category of ['模型发布','开源项目','行业动态','平台热榜','社区讨论']){
  const row=unique.find(({item})=>item.category===category);
  if(row)diverse.push(row.item);
 }
 topicChoices=diverse.slice(0,3);
 $('#topicSpotlight').hidden=!topicChoices.length;
 studioTopicList.replaceChildren(...topicChoices.map((item,index)=>{
  const card=document.createElement('article');
  card.className='topic-card';
  card.innerHTML=`<small>${escapeHtml(item.category)} · ${escapeHtml(item.source)}</small><h3>${escapeHtml(item.title)}</h3>
   <p>${escapeHtml(edges[item.category]||edges['行业动态'])}</p>
   <small>${['observed','snapshot'].includes(item.dateKind)?'榜单采集于':item.dateKind==='archive'?'榜单截至':'发布于'} ${studioTime.format(new Date(item.date))}</small>
   <div class="topic-card-actions"><a href="${escapeHtml(item.url)}" rel="noopener noreferrer" target="_blank">核查来源 ↗</a>
   <button type="button" class="outline" data-studio-topic="${index}">用这个选题</button></div>`;
  return card;
 }));
}
window.addEventListener('studio:hotspots',event=>recommendTopics(event.detail));
studioTopicList.onclick=async event=>{
 const button=event.target.closest('[data-studio-topic]');
 const item=button&&topicChoices[Number(button.dataset.studioTopic)];
 if(!item||!ready||changing||pendingImages)return;
 changing=true;
 try{
  await save();
  const article={...blankArticle(),title:item.title.slice(0,64),storyInput:{topic:item.title,sources:item.url,facts:item.description||''}};
  state.articles.unshift(article);
  state.article=article;
  state.activeArticleId=article.id;
  fillArticle();schedule();page('workspace');
  $('#aiStudio').open=true;
  $('#aiViewpoint').focus();
 }catch(error){toast(error.message);}
 finally{changing=false;}
};

function aiStatus(message){$('#aiStatus').textContent=message;}
function profileInput(){
 return {rules:$('#aiRules').value,samples:$('#aiSamples').value.split(/^\s*---\s*$/m)
  .map(s=>s.trim()).filter(Boolean).map((text,index)=>({title:'样文 '+(index+1),text}))};
}
function showAiProvider(){
 const local=$('#aiProvider').value==='codex';
 $('#aiApiFields').hidden=local;
 $('#aiCodexDetails').hidden=!local;
 $('#aiOutputLimitLabel').textContent=local?'输出长度目标（tokens）':'单次输出上限（tokens）';
}
$('#aiProvider').onchange=showAiProvider;
async function loadAI(){
 try{
  const [settings,profile]=await Promise.all([api('/api/ai/settings'),api('/api/ai/style')]);
  $('#aiProviderCodex').hidden=!settings.codexAvailable;
  $('#aiProvider').value=settings.provider||'api';
  $('#aiCodexDetails').textContent='模型 '+settings.codexModel+' · 使用这台电脑上的 Codex 登录';
  showAiProvider();
  $('#aiBaseUrl').value=settings.baseUrl||'';
  $('#aiModel').value=settings.model||'';
  $('#aiMaxOutputTokens').value=settings.maxOutputTokens||2400;
  $('#aiMaxJobsPerDay').value=settings.maxJobsPerDay||20;
  $('#aiBaseUrl').readOnly=Boolean(settings.managedBaseUrl);
  $('#aiModel').readOnly=Boolean(settings.managedModel);
  $('#aiApiKey').disabled=Boolean(settings.managedKey);
  $('#aiApiKey').placeholder=settings.configured?'已配置，留空保留密钥':'填入模型服务密钥';
  $('#aiRules').value=profile.rules||'';
  $('#aiSamples').value=(profile.samples||[]).map(x=>x.text).join('\n\n---\n\n');
 }catch(error){aiStatus(error.message);}
}
$('#aiSaveSettings').onclick=async()=>{
 const payload={provider:$('#aiProvider').value,baseUrl:$('#aiBaseUrl').value,model:$('#aiModel').value,apiKey:$('#aiApiKey').value,
  maxOutputTokens:Number($('#aiMaxOutputTokens').value),maxJobsPerDay:Number($('#aiMaxJobsPerDay').value)};
 try{
  const settings=await api('/api/ai/settings',{method:'PATCH',body:JSON.stringify(payload)});
  $('#aiApiKey').value='';
  $('#aiApiKey').placeholder=settings.configured?'已配置，留空保留密钥':'填入模型服务密钥';
  aiStatus('模型设置已保存');
 }catch(error){aiStatus(error.message);}
};
$('#aiTestSettings').onclick=async()=>{
 const button=$('#aiTestSettings');
 button.disabled=true;
 aiStatus('正在验证已保存的模型设置…');
 try{
  const {job}=await api('/api/ai/settings/test',{method:'POST',body:'{}'});
  while(true){
   const {job:current}=await api('/api/ai/jobs/'+job.id);
   if(['completed','cancelled','failed'].includes(current.status)){
    aiStatus(current.status==='completed'?'模型连接可用':current.error||'验证结束');
    break;
   }
   await new Promise(resolve=>setTimeout(resolve,800));
  }
 }catch(error){aiStatus(error.message);}
 finally{button.disabled=false;}
};
$('#aiSaveProfile').onclick=async()=>{
 try{
  await api('/api/ai/style',{method:'PUT',body:JSON.stringify(profileInput())});
  $('#aiProfileStatus').textContent='文风已保存';
 }catch(error){$('#aiProfileStatus').textContent=error.message;}
};

function listInto(container,title,items=[]){
 container.replaceChildren();
 if(!items.length)return;
 const heading=document.createElement('strong');
 heading.textContent=title;
 const list=document.createElement('ul');
 for(const text of items){const li=document.createElement('li');li.textContent=text;list.append(li);}
 container.append(heading,list);
}
function aiFields(){
 const urls=$('#aiSources').value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const facts=$('#aiFactNotes').value.trim();
 const sources=urls.map(url=>({url,title:url,excerpt:''}));
 if(facts)sources.push({title:'作者资料',url:'',excerpt:facts});
 return {topic:$('#aiTopic').value.trim()||state.article.title,viewpoint:$('#aiViewpoint').value,instructions:$('#aiGoal').value,sources};
}
function setAIWorking(busy){
 for(const id of ['aiGenerate','aiRewrite','aiAnalyzeStyle'])$('#'+id).disabled=busy;
 $('#aiCancel').hidden=!busy;
}
function showAICandidate(run,result){
 if(run.kind==='style'){
  $('#aiRules').value=result.rules;
  $('#aiProfileStatus').textContent='已提取规则。确认后保存文风。';
  return;
 }
 aiCandidate={...run,result};
 $('#aiCandidateTitle').textContent=result.title||'段落改写候选';
 $('#aiOriginal').textContent=run.original||'';
 $('#aiCandidate').textContent=result.replacement||result.markdown||'';
 listInto($('#aiOutline'),'大纲',result.outline);
 listInto($('#aiChecks'),'待核查',result.checks);
 const sources=(result.sources||[]).map(source=>{
  const summary=document.createElement('details');
  const name=document.createElement('summary');
  name.textContent=source.title||source.url||'资料摘录';
  const excerpt=document.createElement('p');
  excerpt.textContent=source.excerpt||'未读取正文，请打开来源核查';
  summary.append(name,excerpt);
  if(/^https?:\/\//i.test(source.url||'')){
   const link=document.createElement('a');link.href=source.url;link.target='_blank';
   link.rel='noopener noreferrer';link.textContent='打开来源 ↗';summary.append(link);
  }
  return summary;
 });
 $('#aiChecks').append(...sources);
 $('#aiResult').hidden=false;
}
async function runAI(kind){
 if(!ready||aiActive)return;
 const area=$('#content');
 const run={kind,id:state.activeArticleId,body:area.value,title:state.article.title,digest:state.article.digest||'',
  start:area.selectionStart,end:area.selectionEnd};
 run.original=kind==='rewrite'?run.body.slice(run.start,run.end):run.body;
 if(kind==='rewrite'&&!run.original.trim())return aiStatus('请先在正文编辑框选中要改写的段落');
 const request=aiFields();
 if(kind==='draft'&&!request.topic.trim())return aiStatus('请先填写选题');
 if(kind==='rewrite'){
  request.selectedText=run.original;
  request.instructions=$('#aiRewriteInstruction').value||'去掉套话，保留原意和事实';
 }
 aiActive=run;
 aiCandidate=null;
 $('#aiResult').hidden=true;
 setAIWorking(true);aiStatus('正在提交写作任务…');
 try{
  if(kind==='style'){
   const profile=profileInput();
   if(!profile.samples.length)throw Error('请先填写一篇样文');
   await api('/api/ai/style',{method:'PUT',body:JSON.stringify(profile)});
  }
  const {job}=await api('/api/ai/jobs',{method:'POST',body:JSON.stringify({kind,...request})});
  run.jobId=job.id;
  while(aiActive===run){
   const {job:current}=await api('/api/ai/jobs/'+job.id);
   if(['completed','cancelled','failed'].includes(current.status)){
    if(current.status==='completed'&&state.activeArticleId===run.id)showAICandidate(run,current.result);
    aiStatus(current.status==='completed'?'候选已生成，确认后应用':current.status==='cancelled'?'已取消':current.error||'生成失败');
    break;
   }
   aiStatus(current.status==='queued'?'任务排队中…':'生成中…');
   await new Promise(resolve=>setTimeout(resolve,850));
  }
 }catch(error){aiStatus(error.message);}
 finally{if(aiActive===run){aiActive=null;setAIWorking(false);}}
}
$('#aiGenerate').onclick=()=>runAI('draft');
$('#aiRewrite').onclick=()=>runAI('rewrite');
$('#aiAnalyzeStyle').onclick=()=>runAI('style');
$('#studioRewriteSelection').addEventListener('mousedown',event=>event.preventDefault());
$('#studioRewriteSelection').onclick=()=>{
 $('#aiStudio').open=true;
 $('#aiRewritePanel').open=true;
 $('#aiRewriteInstruction').focus();
};
$('#aiCancel').onclick=async()=>{
 const id=aiActive?.jobId;
 if(!id)return;
 try{await api('/api/ai/jobs/'+id,{method:'DELETE'});}
 catch(error){aiStatus(error.message);}
};
$('#aiReject').onclick=()=>{aiCandidate=null;$('#aiResult').hidden=true;aiStatus('已保留原稿');};
$('#aiApply').onclick=()=>{
 const run=aiCandidate;
 if(!run||run.id!==state.activeArticleId)return;
 const area=$('#content');
 if(area.value!==run.body||state.article.title!==run.title||(state.article.digest||'')!==run.digest){
  return aiStatus('原稿有新修改，请复制候选，或基于当前稿件重新生成');
 }
 if(run.kind==='draft'){
  state.article.title=run.result.title?.slice(0,64)||state.article.title;
  state.article.digest=run.result.summary||state.article.digest;
  state.article.content=run.result.markdown;
 }else{
  state.article.content=run.body.slice(0,run.start)+run.result.replacement+run.body.slice(run.end);
 }
 aiCandidate=null;
 $('#aiResult').hidden=true;
 fillArticle();schedule();aiStatus('已应用，旧稿可从版本记录恢复');
};

function markdownDocument(article){
 const title=article.title.trim();
 const body=title&&ArticleRenderer.markdownTitle(article.content)===title
  ? article.content.replace(/^\s*#\s+[^\n]+(?:\n+|$)/,'') : article.content;
 return (title?'# '+title+'\n\n':'')+body;
}
function downloadText(name,content,type='text/plain'){
 const url=URL.createObjectURL(new Blob([content],{type}));
 const link=document.createElement('a');
 link.href=url;
 link.download=name;
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),5000);
}
$('#studioDownload').onclick=async()=>{
 if(!ready)return;
 const article=state.article;
 try{
  const response=await fetch('/api/articles/'+article.id+'/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:article.title,content:article.content})});
  if(!response.ok)throw Error((await response.json()).error||'导出失败');
  const name=decodeURIComponent(response.headers.get('Content-Disposition').split("''")[1]);
  const url=URL.createObjectURL(await response.blob());
  const link=document.createElement('a');link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
 }catch(error){toast(error.message);}
};
$('#studioCopyHtml').onclick=async()=>{
 const article=state.article;
 const html=ArticleRenderer.renderMarkdown(article.content,{hideTitle:Boolean(article.title)});
 if(!html)return toast('请先填写正文');
 try{
  if(!window.ClipboardItem)throw Error('当前浏览器不支持复制富文本');
  const images=[...new Set([...html.matchAll(/<img\b[^>]+src="(\/media\/[^"]+)"/g)].map(match=>match[1]))];
  const rich=Promise.all(images.map(async url=>{
   const response=await fetch(url);
   if(!response.ok)throw Error('有本地图片无法读取');
   const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;
    response.blob().then(blob=>reader.readAsDataURL(blob),reject);
   });
   return [url,data];
  })).then(pictures=>{
   const replacements=new Map(pictures);
   const prepared=html.replace(/(<img\b[^>]+src=")(\/media\/[^"]+)"/g,(_,open,url)=>open+replacements.get(url)+'"');
   return new Blob([prepared],{type:'text/html'});
  });
  await navigator.clipboard.write([new ClipboardItem({'text/html':rich,'text/plain':new Blob([markdownDocument(article)],{type:'text/plain'})})]);
  toast('已复制公众号排版');
 }catch(error){toast('复制失败：'+error.message);}
};

function showWorkspaceConflict(){
 const box=$('#studioSyncConflict');
 box.hidden=!studioConflict;
 if(!studioConflict)return;
 const remote=studioConflict.data.articles?.find(a=>a.id===state.activeArticleId&&!a.deletedAt);
 $('#studioSyncLocal').textContent=markdownDocument(state.article);
 $('#studioSyncCloud').textContent=remote?markdownDocument(remote):'此稿在另一端不存在或已删除';
 $('#studioSyncMerge').value=remote?markdownDocument(remote):'';
 $('#studioKeepLocal').disabled=!remote;
 $('#studioApplyMerge').disabled=!remote;
 $('#studioSync').open=true;
 $('#studioSyncStatus').textContent='需核对两端版本';
}
window.addEventListener('studio:conflict',showWorkspaceConflict);
async function resolveWorkspace(choice){
 if(!studioConflict||!ready)return;
 const local=state.article;
 const current=studioConflict;
 const merged=$('#studioSyncMerge').value;
 const remote=current.data.articles?.find(a=>a.id===local.id&&!a.deletedAt);
 if(!remote&&choice!=='cloud')return;
 if(!confirm('处理冲突前会先下载此浏览器的修改备份。继续？'))return;
 downloadText('Ring0-冲突备份.json',JSON.stringify(state,null,2),'application/json');
 studioConflict=null;
 studioRevision=current.key;
 loadWorkspace({...current.data,activeArticleId:remote?.id||current.data.activeArticleId});
 if(choice==='local')Object.assign(state.article,local);
 if(choice==='merge'){
  const title=ArticleRenderer.markdownTitle(merged);
  if(title)state.article.title=title.slice(0,64);
  state.article.content=title?merged.replace(/^\s*#\s+[^\n]+\n*/, ''):merged;
 }
 if(choice==='cloud'){
  studioDirty=false;clearPending();
  $('#saveState').textContent='已载入另一端版本';
 }else{
  fillArticle();schedule();
 }
 $('#studioSyncStatus').textContent='已处理冲突';
 showWorkspaceConflict();
}
$('#studioKeepLocal').onclick=()=>resolveWorkspace('local');
$('#studioKeepCloud').onclick=()=>resolveWorkspace('cloud');
$('#studioApplyMerge').onclick=()=>resolveWorkspace('merge');

function syncInfo(){
 $('#studioSyncInfo').textContent=(studioCloud?'在本地电脑上运行本机同步程序并关联 Markdown。':'本机可关联原稿，或使用双向同步程序。')+' 稿件 ID：'+state.activeArticleId;
 if(!studioConflict)$('#studioSyncStatus').textContent=studioCloud?'云端工作稿':'本机工作稿';
 refreshSyncStatus();
}
async function refreshSyncStatus(){
 const id=state.activeArticleId;
 if(!ready||studioConflict)return;
 try{
  const [result,head]=await Promise.all([api('/api/sync/articles/'+id+'/status'),api('/api/sync/articles/'+id)]);
  if(id!==state.activeArticleId||studioConflict||!result.status)return;
  const {status}=result;
  const recent=Date.now()-Date.parse(status.at)<35000;
  const aligned=status.state==='synced'&&status.revision===head.head.revision;
  const label=status.state==='conflict'?'本机同步有冲突':aligned?'Markdown 已同步':recent?'正在等待本机同步':'本机暂未同步';
  $('#studioSyncStatus').textContent=label+' · '+studioTime.format(new Date(status.at));
 }catch{}
}
$('#studioCopyArticleId').onclick=async()=>{
 if(!ready)return;
 try{await navigator.clipboard.writeText(state.activeArticleId);toast('已复制稿件 ID');}
 catch{toast('请手动复制面板里的稿件 ID');}
};
setInterval(()=>{if($('#studioSync').open&&!document.hidden)refreshSyncStatus();},10000);
$('#studioSyncNow').onclick=async()=>{
 if(studioConflict)return showWorkspaceConflict();
 try{
  if(studioDirty)await save();
  const {data,key}=await readWorkspace();
  if(!studioDirty&&key!==studioRevision){studioRevision=key;loadWorkspace(data);}
  $('#studioSyncStatus').textContent=studioCloud?'云端版本已核对':'本机工作台已核对';
  refreshSyncStatus();
 }catch(error){$('#studioSyncStatus').textContent=error.message;}
};

async function loadVersions(){
 const id=state.activeArticleId;
 try{
  const {versions}=await api('/api/articles/'+id+'/history');
  if(state.activeArticleId!==id)return;
  studioVersions=versions;
  $('#studioVersions').replaceChildren(new Option('选择历史版本',''),
   ...versions.map(v=>new Option(studioTime.format(new Date(v.at))+' · '+(v.article.title||'未命名'),v.key)));
 }catch{}
}
$('#studioVersions').onfocus=loadVersions;
$('#studioRestoreVersion').onclick=()=>{
 const item=studioVersions.find(v=>v.key===$('#studioVersions').value);
 if(!item||item.article.id!==state.activeArticleId)return toast('请先选择历史版本');
 if(!confirm('恢复这个版本？当前内容仍可从版本记录查看。'))return;
 const {title,content,author,digest,thumb_media_id,wechatFollowTemplate}=item.article;
 Object.assign(state.article,{title,content,author,digest,thumb_media_id,wechatFollowTemplate});
 fillArticle();schedule();
};

async function loadDeliveries(){
 const id=state.activeArticleId;
 const list=$('#studioDeliveryList');
 try{
  const {records}=await api('/api/articles/'+id+'/deliveries');
  if(state.activeArticleId!==id)return;
  list.replaceChildren();
  if(!records.length)list.textContent='还没有同步记录';
  for(const record of records.slice(0,8)){
   const row=document.createElement('div');
   row.className='studio-delivery-row';
   const label={ready:'草稿已就绪',sending:'待核实',unknown:'待核实',failed:'失败',dismissed:'已核实'}[record.status];
   row.textContent=studioTime.format(new Date(record.at))+' · '+label+(record.note?' · '+record.note:'')+(record.error?' · '+record.error:'');
   if(['sending','unknown'].includes(record.status)){
    const button=document.createElement('button');
    button.type='button';button.className='outline';button.textContent='处理';
    button.onclick=async()=>{
     const value=prompt('核对微信后台后，有草稿则填草稿 ID。确认没有草稿则填写「未创建」。');
     if(!value)return;
     const payload={key:record.key,mediaId:value==='未创建'?'':value,notCreated:value==='未创建'};
     try{await api('/api/articles/'+id+'/deliveries',{method:'POST',body:JSON.stringify(payload)});loadDeliveries();}
     catch(error){toast(error.message);}
    };
    row.append(button);
   }
   list.append(row);
  }
 }catch(error){list.textContent=error.message;}
}
$('#studioDeliveryLog').addEventListener('toggle',()=>{if($('#studioDeliveryLog').open)loadDeliveries();});
window.addEventListener('studio:delivery',loadDeliveries);
window.addEventListener('studio:article',()=>{
 const context=state.article.storyInput||{};
 $('#aiTopic').value=context.topic||'';
 $('#aiSources').value=context.sources||'';
 $('#aiFactNotes').value=context.facts||'';
 $('#aiViewpoint').value=context.viewpoint||'';
 $('#aiGoal').value=context.goal||'';
 $('#studioReview').checked=false;
 $('#aiResult').hidden=true;
 syncInfo();loadVersions();
 if($('#studioDeliveryLog').open)loadDeliveries();
});
window.addEventListener('studio:ready',()=>{syncInfo();loadAI();});
for(const [id,key] of [['aiTopic','topic'],['aiSources','sources'],['aiFactNotes','facts'],['aiViewpoint','viewpoint'],['aiGoal','goal']]){
 $('#'+id).addEventListener('input',event=>{
  if(!ready)return;
  state.article.storyInput={...(state.article.storyInput||{}),[key]:event.target.value};
  schedule();
 });
}
$('#content').addEventListener('input',()=>{$('#studioReview').checked=false;});
for(const id of ['title','author','digest','thumb','useFollowTemplate']){
 $('#'+id).addEventListener('input',()=>{$('#studioReview').checked=false;});
}
for(const button of $$('[data-edit]')){
 button.addEventListener('mousedown',event=>event.preventDefault());
 button.onclick=()=>{
  if(!ready)return;
  const area=$('#content');
  const start=area.selectionStart,end=area.selectionEnd;
  const selected=area.value.slice(start,end);
  const kind=button.dataset.edit;
  const prefixes={heading:'## ',list:'- ',quote:'> '};
  const replacement=kind==='bold'?'**'+(selected||'文字')+'**':
   (start&&area.value[start-1]!=='\n'?'\n':'')+(selected||'文字').split('\n').map(line=>prefixes[kind]+line).join('\n');
  area.setRangeText(replacement,start,end,'end');
  area.dispatchEvent(new Event('input'));
  area.focus();
 };
}

async function saveCover(file,article){
 pendingImages++;
 try{
  const image=await prepareImage(file);
  const data=await new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(reader.result.split(',')[1]);
   reader.onerror=reject;
   reader.readAsDataURL(image);
  });
  const {url}=await api('/api/images',{method:'POST',body:JSON.stringify({type:image.type,data})});
  article.coverUrl=url;
  article.thumb_media_id='';
  fillArticle();schedule();
  $('#coverStatus').textContent='封面已保存，随草稿同步';
 }catch(error){$('#coverStatus').textContent=error.message;}
 finally{pendingImages--;}
}
$('#coverFile').onchange=event=>{
 const file=event.target.files[0];
 event.target.value='';
 if(ready&&file&&!pendingImages&&!changing)saveCover(file,state.article);
};
$('#studioCropCover').onclick=async()=>{
 const article=state.article;
 if(!article.coverUrl||pendingImages||changing)return;
 pendingImages++;
 let file;
 try{
  const response=await fetch(article.coverUrl);
  if(!response.ok)throw Error('无法读取封面');
  const bitmap=await createImageBitmap(await response.blob());
  try{
   const width=Math.min(bitmap.width,Math.floor(bitmap.height*2.35));
   const height=Math.floor(width/2.35);
   if(width<2||height<1)throw Error('封面尺寸太小');
   const canvas=document.createElement('canvas');
   canvas.width=width;canvas.height=height;
   canvas.getContext('2d').drawImage(bitmap,(bitmap.width-width)/2,(bitmap.height-height)/2,width,height,0,0,width,height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.9));
   if(!blob)throw Error('无法生成裁切后的封面');
   file=new File([blob],'cover.jpg',{type:blob.type});
  }finally{bitmap.close();}
 }catch(error){toast(error.message);}
 finally{pendingImages--;}
 if(file&&state.article===article)await saveCover(file,article);
};
window.addEventListener('studio:article',()=>{
 const url=state.article.coverUrl;
 $('#studioCoverTools').hidden=!url;
 if(url)$('#studioCoverPreview').src=url;
 else $('#studioCoverPreview').removeAttribute('src');
});
