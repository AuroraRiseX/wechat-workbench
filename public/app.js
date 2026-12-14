const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
const blankArticle=()=>({id:crypto.randomUUID(),title:'',author:'',digest:'',content:'',thumb_media_id:''});
let state={topics:[],materials:[],articles:[],activeArticleId:'',article:blankArticle()}, timer, draftMediaId='', ready=false, saveQueue=Promise.resolve(), revision=0, changing=false;
const escapeHtml=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function markdown(text){return ArticleRenderer.renderMarkdown(text)}
let followInfo=null;
let studioRevision='';
let studioDirty=false;
let studioCloud=false;
let studioConflict=null;
const recoveryKey=(()=>{
 try{
  const tab=sessionStorage.getItem('ring0-tab')||crypto.randomUUID();
  sessionStorage.setItem('ring0-tab',tab);
  return 'ring0-pending-workspace-v1:'+tab;
 }catch{return 'ring0-pending-workspace-v1:'+crypto.randomUUID();}
})();

function featuredMarkdown(footer=(state.templates||[]).find(t=>t.wechatFollowTemplate===true)?.footer){
 const text=footer?.trim();return text?(/^#{1,6}\s/.test(text)?text:'## 往期精选\n\n'+text):'';
}
function followParts(){
 if(!followInfo)return ['<p>正在读取微信模板…</p>',''];
 const image=followInfo.image?`<img src="${escapeHtml(followInfo.image)}" alt="公众号关注二维码" style="max-width:100%;height:auto">`:'';
 const card=`<div class="follow-card"><strong>${escapeHtml(followInfo.account)}</strong><small>公众号名片 · 请在微信预览中确认交互效果</small></div>`;
 const footer=/^往期精选文章回顾[：:]?$/.test(followInfo.footer)?'':followInfo.footer;
 return [`<div class="follow-header">${markdown(followInfo.intro)}${card}</div>`,`<div class="follow-footer">${markdown(footer)}${image}${card}</div>`];
}
function renderPreview(){
 const a=state.article,title=a.title||ArticleRenderer.markdownTitle(a.content);
 $('#previewTitle').textContent=title||'文章标题将在这里显示';$('#previewAuthor').textContent=a.author||'作者';
 const parts=followParts(),enabled=a.wechatFollowTemplate===true,body=ArticleRenderer.renderMarkdown(a.content,{hideTitle:!!title}),featured=enabled?markdown(featuredMarkdown()):'';
 $('#useFollowTemplate').checked=enabled;
 $('#followBefore').hidden=!enabled;$('#followAfter').hidden=!enabled;
 $('#followBefore').innerHTML=enabled?'<strong>模板前置内容</strong>'+parts[0]:'';
 $('#followAfter').innerHTML=enabled?'<strong>模板后置内容</strong>'+featured+parts[1]:'';
 const preview=$('.phone-content'),offset=preview.scrollTop;
 $('#previewBody').innerHTML=(enabled?parts[0]:'')+(body||markdown('在此输入文章正文。'))+featured+(enabled?parts[1]:'');
 preview.scrollTop=offset;
 $('#wordCount').textContent=(a.content||'').replace(/\s/g,'').length+' 字';$('#coverSummary').textContent=a.thumb_media_id||a.coverUrl?'已配置':'待配置';
}
function loadFollow(){api('/api/follow-template').then(data=>{followInfo=data;templatePreview();$('#accountName').textContent=data.account||'我的公众号';$('#previewAccount').textContent=data.account||'公众号';renderPreview()}).catch(()=>{});}
function showMarkdownSource(file){
 const button=$('#bindMarkdownSource');
 const label=$('#markdownSavedPath');
 button.textContent=file?'更换原稿':'关联原始 Markdown';
 label.textContent=file?'原稿：'+file.split('/').at(-1):'';
 label.title=file||'';
}
function fillArticle(){
 const article=state.article;
 showMarkdownSource(null);
 for(const [id,key] of Object.entries({title:'title',author:'author',digest:'digest',content:'content',thumb:'thumb_media_id'})){
  $('#'+id).value=article[key]||'';
 }
 renderPreview();
 window.dispatchEvent(new Event('studio:article'));
 $('#content').scrollTop=0;
 $('.phone-content').scrollTop=0;
 api('/api/markdown/source?id='+encodeURIComponent(article.id)).then(({file})=>{
  if(state.article===article&&file)showMarkdownSource(file);
 }).catch(()=>{});
}
function toast(s){let t=$('#toast');t.textContent=s;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),3500)}
async function api(path,options={}){
 let r;
 try{r=await fetch(path,{headers:{'Content-Type':'application/json'},...options});}
 catch{throw new Error('无法连接本地稿间服务，请刷新页面后重试');}
 let data=await r.json().catch(()=>({}));
 if(!r.ok){
  const message=String(data.error||data.message||'');
  // 预览面板/开发服务器的代理会话失效时会返回这类文案，与稿件内容无关。
  if(/execution attempt/i.test(message)||/不存在或已关闭/.test(message))throw Object.assign(new Error('本地服务连接已失效，请刷新页面后重试'),{status:r.status,data});
  throw Object.assign(new Error(message||`请求失败 (${r.status})`),{status:r.status,data});
 }
 return data;
}
function renderArticles(){
 const select=$('#articleSelect');select.innerHTML=state.articles.filter(a=>!a.deletedAt).map((a,i)=>`<option value="${escapeHtml(a.id)}">${escapeHtml(a.title.trim()||`未命名文章 ${i+1}`)}</option>`).join('');select.value=state.activeArticleId;$('#articleTotal').textContent=`· ${state.articles.length} 篇`;
}
function rememberPending(){
 try{localStorage.setItem(recoveryKey,JSON.stringify({revision:studioRevision,state}));}catch{}
}
function clearPending(){
 try{localStorage.removeItem(recoveryKey);}catch{}
}
async function readWorkspace(){
 const response=await fetch('/api/state',{cache:'no-store'});
 if(!response.ok)throw Error('无法读取稿件');
 return {data:await response.json(),key:response.headers.get('X-Studio-Revision')};
}
function loadWorkspace(data){
 let articles=data.articles;
 if(articles!==undefined){
  if(!Array.isArray(articles)||!articles.length||articles.some(a=>!a||typeof a.id!=='string'||typeof a.title!=='string'||typeof a.content!=='string')){
   throw Error('文章列表格式异常，请检查备份');
  }
 }else articles=[{...blankArticle(),...(data.article||{}),id:crypto.randomUUID()}];
 const active=articles.find(a=>a.id===data.activeArticleId&&!a.deletedAt)||articles.find(a=>!a.deletedAt);
 if(!active)throw Error('没有可编辑的文章');
 state={...data,topics:Array.isArray(data.topics)?data.topics:[],materials:Array.isArray(data.materials)?data.materials:[],
  templates:Array.isArray(data.templates)?data.templates:[],articles,activeArticleId:active.id,article:active};
 fillArticle();renderArticles();renderTemplates();templatePreview();renderLists();
}
async function save(){
 clearTimeout(timer);
 if(!ready)throw Error('文章尚未加载，不能保存');
 if(studioConflict)throw Error('请先处理稿件冲突');
 if(!studioDirty)return true;
 const snapshot=JSON.stringify(state), current=revision;
 $('#saveState').textContent='保存中…';
 const operation=saveQueue.catch(()=>{}).then(async()=>{
  if(studioConflict)throw Error('请先处理稿件冲突');
  const result=await api('/api/state',{method:'PUT',body:snapshot,headers:{'Content-Type':'application/json','X-Studio-Revision':studioRevision}});
  studioRevision=result.revision;
  if(current===revision){
   studioDirty=false;
   clearPending();
   $('#saveState').textContent=studioCloud?'已保存到云端':'已保存到本机';
  }else rememberPending();
 });
 saveQueue=operation;
 try{await operation;return true;}
 catch(error){
  rememberPending();
  if(error.status===409){
   studioConflict=await readWorkspace().catch(()=>null);
   window.dispatchEvent(new Event('studio:conflict'));
  }
  $('#saveState').textContent=error.status===409?'有版本冲突':'等待保存';
  if(error.status===401)showLogin(true);
  toast(error.status?error.message:'尚未同步，当前修改保留在此浏览器');
  throw error;
 }
}
async function saveMarkdown(){
 if(!ready||changing||pendingImages)return toast('请等待文章和图片加载完成');
 const {id,title,content}=state.article;
 if(!title.trim()&&!content.trim())return toast('请先填写文章标题或正文');
 const buttons=[$('#saveBtn'),$('#saveMarkdownBtn')];
 if(buttons[0].disabled)return;
 buttons.forEach(button=>button.disabled=true);
 const current=revision;
 try {
  await save();
  const result=await api('/api/markdown',{method:'PUT',body:JSON.stringify({id,title,content})});
  if(state.activeArticleId===id && current===revision){
   $('#saveState').textContent=result.sourceError?'已保存工作台副本，原稿待同步':result.source?'已同步原稿':'已同步到 Markdown';
   if(result.source)showMarkdownSource(result.source);
   else if(!result.sourceError){
    $('#markdownSavedPath').textContent=result.path;
    $('#markdownSavedPath').title=result.path;
   }
  }
  if(result.sourceError)toast('已保存工作台副本。'+result.sourceError);
  else toast(result.source?'原始 Markdown 已更新':'Markdown 已保存到 '+result.path);
 } catch(error){toast('保存 Markdown 失败：'+error.message);}
 finally{buttons.forEach(button=>button.disabled=false);}
}
function schedule(){
 revision++;
 studioDirty=true;
 rememberPending();
 draftMediaId='';
 $('#publishBox').hidden=true;
 $('#studioReview').checked=false;
 $('#saveState').textContent='有未保存的更改';
 renderArticles();
 clearTimeout(timer);
 timer=setTimeout(()=>save().catch(()=>{}),650);
}
async function changeArticle(id){
 if(!ready||pendingImages||changing){toast('请等待当前操作完成');renderArticles();return}
 const next=state.articles.find(a=>a.id===id&&!a.deletedAt);if(!next){renderArticles();return}
 changing=true;try{await save()}catch{renderArticles();return}finally{changing=false}
 state.activeArticleId=id;state.article=next;fillArticle();renderArticles();schedule();
}
$('#articleSelect').onchange=e=>changeArticle(e.target.value);
$('#newArticle').onclick=async()=>{
 if(!ready||pendingImages||changing)return toast('请等待当前操作完成');
 changing=true;try{await save()}catch{return}finally{changing=false}
 const article=blankArticle();const template=(state.templates||[]).find(t=>t.id===$('#templateSelect').value);if(template){article.wechatFollowTemplate=template.wechatFollowTemplate===true;article.author=template.author||'';article.content=[template.body,article.wechatFollowTemplate?'':template.footer,template.image?`![原比例：关注二维码或公众号名片](${template.image})`:''].filter(Boolean).join('\n\n')}state.articles.unshift(article);state.activeArticleId=article.id;state.article=article;fillArticle();renderArticles();schedule();$('#title').focus();toast('已新建文章，原文章保留在列表中');
};
$('#deleteArticle').onclick=async()=>{
 if(!ready||pendingImages||changing)return toast('请等待当前操作完成');
 if(!confirm(`移除「${state.article.title||'未命名文章'}」？稿件会从列表隐藏。`))return;
 const before=revision;changing=true;try{await save()}catch{return}finally{changing=false}
 if(before!==revision)return toast('文章在删除期间发生变化，已取消删除');
 state.article.deletedAt=new Date().toISOString();
 if(!state.articles.some(a=>!a.deletedAt))state.articles.push(blankArticle());
 state.article=state.articles.find(a=>!a.deletedAt);state.activeArticleId=state.article.id;fillArticle();renderArticles();schedule();
};
const pageTitles={workspace:'写作工作台',hotspots:'热点选题',topics:'我的选题',materials:'素材资料',templates:'模板设计',settings:'微信连接'};
const activePageKey='ring0-active-page';
let activePage='workspace';
let hotspotData=null;
let hotspotLoading=false;
function readSavedPage(){
 const fromHash=location.hash.replace(/^#/,'');
 if(Object.hasOwn(pageTitles,fromHash))return fromHash;
 try{
  const saved=localStorage.getItem(activePageKey);
  if(saved&&Object.hasOwn(pageTitles,saved))return saved;
 }catch{}
 return 'workspace';
}
function page(name,{deferLoad=false}={}){
 if(!Object.hasOwn(pageTitles,name))name='workspace';
 activePage=name;
 try{localStorage.setItem(activePageKey,name);}catch{}
 const targetHash='#'+name;
 if(location.hash!==targetHash){
  try{history.replaceState(null,'',name==='workspace'?location.pathname+location.search:targetHash);}catch{}
 }
 $$('details.drawer[open]').forEach(d=>{d.open=false;});
 $$('.page').forEach(x=>x.classList.toggle('active',x.id==='page-'+name));
 $$('.nav').forEach(x=>x.classList.toggle('active',x.dataset.page===name));
 $('#pageTitle').textContent=pageTitles[name];
 if(name==='hotspots'&&!deferLoad)loadHotspotPage();
}
page(readSavedPage(),{deferLoad:true});
window.addEventListener('hashchange',()=>{
 const fromHash=location.hash.replace(/^#/,'');
 if(Object.hasOwn(pageTitles,fromHash)&&fromHash!==activePage)page(fromHash);
});
$('.brand')?.addEventListener('click',e=>{e.preventDefault();page('workspace');});
$$('.nav').forEach(n=>n.onclick=()=>page(n.dataset.page));$('#connectionBadge').onclick=()=>page('settings');$('#newTemplate').onclick=()=>{$('#templateEdit').value='';$('#templateEdit').dispatchEvent(new Event('change'));$('#templateName').focus()};$('#saveBtn').onclick=saveMarkdown;
$('#saveMarkdownBtn').onclick=saveMarkdown;
$('#bindMarkdownSource').onclick=async()=>{
 if(!ready||changing||pendingImages||$('#saveBtn').disabled)return toast('请等待当前文章操作完成');
 const article=state.article;
 const button=$('#bindMarkdownSource');
 button.disabled=true;
 try{
  const {file}=await api('/api/markdown/source',{method:'POST',body:JSON.stringify({id:article.id,content:article.content})});
  if(file&&state.article===article)showMarkdownSource(file);
  if(file)toast('已关联原稿。下次保存会同步更新。');
 }catch(error){toast('关联原稿失败：'+error.message);}
 finally{button.disabled=false;}
};

for(const [id,key] of Object.entries({title:'title',author:'author',digest:'digest',content:'content',thumb:'thumb_media_id'}))$('#'+id).addEventListener('input',e=>{state.article[key]=e.target.value;renderPreview();schedule()});
function renderLists(){for(const [name,count] of [['topic',state.topics.length],['material',state.materials.length]]){$('#'+name+'Count').textContent=count;$('#'+name+'ListCount').textContent=count+' 条记录'}
$('#topicList').innerHTML=state.topics.length?state.topics.map(t=>`<div class="item"><h3>${escapeHtml(t.title)}</h3><p>${escapeHtml(t.note)}</p><button class="text-btn" data-topic-use="${escapeHtml(t.id)}">用这个选题写作 →</button><button class="text-btn" data-topic-delete="${escapeHtml(t.id)}">删除</button></div>`).join(''):'<div class="empty">✧<br>还没有选题，把第一个想法记下来吧</div>';
$('#materialList').innerHTML=state.materials.length?state.materials.map(m=>`<div class="item"><h3>${escapeHtml(m.title)}</h3><p>${escapeHtml(m.content)}</p>${/^https?:\/\//i.test(m.url||'')?`<a href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer">查看原文 ↗</a><br>`:''}<button class="text-btn" data-material-use="${escapeHtml(m.id)}">插入文章 →</button><button class="text-btn" data-material-delete="${escapeHtml(m.id)}">删除</button></div>`).join(''):'<div class="empty">▤<br>这里还没有素材，先收集一些灵感吧</div>'}
$('#addTopic').onclick=()=>{let title=$('#topicTitle').value.trim();if(!title)return toast('请先填写选题名称');state.topics.unshift({id:crypto.randomUUID(),title,note:$('#topicNote').value.trim()});$('#topicTitle').value=$('#topicNote').value='';renderLists();schedule();toast('选题已保存')};
$('#addMaterial').onclick=()=>{let title=$('#materialTitle').value.trim();if(!title)return toast('请先填写素材名称');state.materials.unshift({id:crypto.randomUUID(),title,content:$('#materialContent').value.trim(),url:$('#materialUrl').value.trim()});$('#materialTitle').value=$('#materialContent').value=$('#materialUrl').value='';renderLists();schedule();toast('素材已保存')};
document.addEventListener('click',e=>{let d=e.target.dataset;if(d.topicUse){let t=state.topics.find(x=>x.id===d.topicUse);if(state.article.title&&!confirm('用该选题替换当前文章标题？正文会保留。'))return;state.article.title=t.title;fillArticle();schedule();page('workspace')}if(d.topicDelete&&confirm('删除这个选题？')){state.topics=state.topics.filter(x=>x.id!==d.topicDelete);renderLists();schedule()}if(d.materialUse){let m=state.materials.find(x=>x.id===d.materialUse);state.article.content+=(state.article.content?'\n\n':'')+m.content;fillArticle();schedule();page('workspace')}if(d.materialDelete&&confirm('删除这条素材？')){state.materials=state.materials.filter(x=>x.id!==d.materialDelete);renderLists();schedule()}});
let pendingImages=0;
let templateImage='';
let templateTarget='templateBody';
function templatePreview(){
 const body=$('#templateBody').value,footer=$('#templateFooter').value;
 const selected=(state.templates||[]).find(t=>t.id===$('#templateEdit').value);
 const sample=markdown([body,selected?.wechatFollowTemplate?featuredMarkdown(footer||''):footer,templateImage?`![原比例：二维码或名片](${templateImage})`:''].filter(Boolean).join('\n\n'));
 if(selected?.wechatFollowTemplate===true){const parts=followParts();$('#templatePreview').innerHTML=parts[0]+'<div class="template-insertion">文章正文将在这里显示</div>'+sample+parts[1];}
 else $('#templatePreview').innerHTML=sample||'<p>添加组件后在这里预览。</p>';
}
for(const id of ['templateBody','templateFooter']){$('#'+id).addEventListener('focus',()=>templateTarget=id);$('#'+id).addEventListener('input',templatePreview)}
document.querySelectorAll('[data-template-block]').forEach(button=>button.addEventListener('click',()=>{
 const kind=button.dataset.templateBlock;if(kind==='image'){toast('请在下方选择二维码或名片图片，图片会放在模板末尾');$('#templateImage').click();return}
 const value=({heading:'## 输入标题',paragraph:'在这里输入正文',quote:'> 写下关注引导语'})[kind];
 const area=$('#'+templateTarget);area.setRangeText('\n\n'+value+'\n\n',area.selectionStart,area.selectionEnd,'end');area.focus();templatePreview();
}));
document.querySelectorAll('[data-native]').forEach(button=>button.addEventListener('click',()=>alert(`“${button.dataset.native}”需要在微信公众平台草稿编辑器中添加。工作台目前无法确认能通过草稿接口写入此原生组件，请先同步草稿，再到微信后台插入并预览。`)));
function renderTemplates(){
 const options=(state.templates||[]).map(t=>`<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join('');
 for(const id of ['templateSelect','templateEdit']){const el=$('#'+id),previous=el.value;el.innerHTML=(id==='templateSelect'?'<option value="">空白文章</option>':'<option value="">新建模板</option>')+options;el.value=(state.templates||[]).some(t=>t.id===previous)?previous:''}
}
$('#templateEdit').onchange=()=>{const t=(state.templates||[]).find(x=>x.id===$('#templateEdit').value)||{};$('#templateName').value=t.name||'';$('#templateAuthor').value=t.author||'';$('#templateBody').value=t.body||'';$('#templateFooter').value=t.footer||'';templateImage=t.image||'';$('#templateImageStatus').textContent=templateImage?'已设置图片':'未选择图片';templatePreview()};
$('#useFollowTemplate').onchange=e=>{state.article.wechatFollowTemplate=e.target.checked;renderPreview();schedule()};
$('#importFollowTemplate').onclick=async()=>{
 const btn=$('#importFollowTemplate'); if(!ready||pendingImages||changing)return toast('请等待当前操作完成');btn.disabled=true;
 try{await save();const result=await api('/api/wechat/import-follow-template',{method:'POST',body:'{}'});followInfo=result.preview;
 const old=(state.templates||[]).find(t=>t.wechatFollowTemplate===true||t.name==='引导关注模版');const t={...result.template,id:old?.id||crypto.randomUUID(),footer:old?.footer||''};
 if(old)state.templates[state.templates.indexOf(old)]=t;else state.templates.push(t);
 state.article.wechatFollowTemplate=true;renderTemplates();$('#templateEdit').value=t.id;$('#templateSelect').value=t.id;$('#templateEdit').dispatchEvent(new Event('change'));renderPreview();schedule();await save();toast('已回读并保存引导关注模版，当前正文已放在模板中间');
 }catch(e){toast('回读失败：'+e.message)}finally{btn.disabled=false}
};
$('#templateImageClear').onclick=()=>{templateImage='';$('#templateImageStatus').textContent='未选择图片';templatePreview()};
$('#templateImage').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;pendingImages++;$('#templateImageStatus').textContent='图片保存中…';try{const image=await prepareImage(file);const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(new Error('图片读取失败'));r.readAsDataURL(image)});const result=await api('/api/images',{method:'POST',body:JSON.stringify({type:image.type,data})});if(!/^\/media\/[a-f0-9]{32}\.(jpg|png)$/.test(result.url||''))throw new Error('图片地址无效');templateImage=result.url;$('#templateImageStatus').textContent='图片已保存，请保存模板';templatePreview()}catch(err){$('#templateImageStatus').textContent='图片保存失败：'+err.message}finally{pendingImages--}};
$('#templateSave').onclick=async()=>{if(!ready||pendingImages||changing)return toast('请等待当前操作完成');const name=$('#templateName').value.trim();if(!name)return toast('请输入模板名称');const id=$('#templateEdit').value||crypto.randomUUID();const old=(state.templates||[]).find(x=>x.id===id);const t={id,name,author:$('#templateAuthor').value.trim(),body:$('#templateBody').value,footer:$('#templateFooter').value,image:templateImage,wechatFollowTemplate:old?.wechatFollowTemplate===true};state.templates=state.templates||[];const index=state.templates.findIndex(x=>x.id===id);if(index<0)state.templates.push(t);else state.templates[index]=t;renderTemplates();$('#templateEdit').value=id;$('#templateSelect').value=id;renderPreview();schedule();try{await save();toast('模板已保存')}catch{}};
$('#templateDelete').onclick=async()=>{if(!ready||pendingImages||changing)return toast('请等待当前操作完成');const id=$('#templateEdit').value;if(!id)return toast('请先选择模板');if(!confirm('删除此模板？已经创建的文章不会改变。'))return;state.templates=(state.templates||[]).filter(t=>t.id!==id);renderTemplates();$('#templateEdit').dispatchEvent(new Event('change'));renderPreview();schedule();try{await save();toast('模板已删除')}catch{}};
async function prepareImage(file){
 if(!file.type.startsWith('image/')) throw new Error('请选择图片文件');
 if(file.size>20*1024*1024) throw new Error('原始图片请控制在 20 MB 以内');
 if(['image/jpeg','image/png'].includes(file.type) && file.size<=950*1024) return file;
 let bitmap;
 try{bitmap=await createImageBitmap(file)}catch{throw new Error('图片无法读取，请使用 JPG 或 PNG')}
 try{
  let scale=Math.min(1,2560/Math.max(bitmap.width,bitmap.height));
  for(let i=0;i<8;i++){
   const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
   for(const quality of [0.88,0.75,0.6,0.45]){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob && blob.size<=950*1024) return new File([blob],'image.jpg',{type:'image/jpeg'});
   }
   scale*=0.75;
  }
  throw new Error('图片压缩失败，请尝试较小的图片');
 }finally{bitmap.close()}
}
function replaceImageMarker(area, marker, replacement){
 const at=state.article.content.indexOf(marker);if(at<0)return false;
 const start=area.selectionStart,end=area.selectionEnd;state.article.content=state.article.content.replace(marker,replacement);area.value=state.article.content;
 const adjust=pos=>pos<=at?pos:pos>=at+marker.length?pos+replacement.length-marker.length:at+replacement.length;
 area.setSelectionRange(adjust(start),adjust(end));renderPreview();schedule();return true;
}
async function insertImages(files){
 const area=$('#content');
 for(const file of files){
  const marker='[图片保存中 '+crypto.randomUUID()+']';
  area.setRangeText('\n\n'+marker+'\n\n',area.selectionStart,area.selectionEnd,'end');
  state.article.content=area.value;renderPreview();schedule();pendingImages++;
  try{
   const image=await prepareImage(file);
   const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(new Error('图片读取失败'));r.readAsDataURL(image)});
   const result=await api('/api/images',{method:'POST',body:JSON.stringify({name:image.name,type:image.type,data})});
   if(!/^\/media\/[a-zA-Z0-9._-]+$/.test(result.url||''))throw new Error('图片地址无效');
   replaceImageMarker(area,marker,`![正文图片](${result.url})`);
   toast(image!==file?'图片已保存；大图已压缩，透明区域转为白色':'图片已保存');
  }catch(err){
   replaceImageMarker(area,marker,'');
   toast('图片保存失败：'+err.message);
  }finally{pendingImages--}
 }
}
$('#content').addEventListener('paste',e=>{
 const clipboard=e.clipboardData;if(!clipboard)return;
 let files=Array.from(clipboard.items||[]).filter(x=>x.kind==='file' && x.type.startsWith('image/')).map(x=>x.getAsFile()).filter(Boolean);
 if(!files.length)files=Array.from(clipboard.files||[]).filter(f=>f.type.startsWith('image/'));
 if(!files.length){
  const html=clipboard.getData('text/html');
  if(html){
   const doc=new DOMParser().parseFromString(html,'text/html');
   for(const img of doc.querySelectorAll('img')){
    const match=(img.getAttribute('src')||'').match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=\s]+)$/i);
    if(!match || match[2].length>28*1024*1024)continue;
    try{const raw=atob(match[2].replace(/\s/g,''));const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));files.push(new File([bytes],'clipboard-image',{type:match[1].toLowerCase()}))}catch{}
   }
  }
 }
 if(files.length){e.preventDefault();insertImages(files)}
 else if(clipboard.getData('text/html') && /<img\b/i.test(clipboard.getData('text/html')))toast('剪贴板中只有图片链接，请复制图片本身或使用“插入图片”');
});
$('#bodyImage').addEventListener('change',e=>{const files=Array.from(e.target.files);if(files.length)insertImages(files);e.target.value=''});
// 选择包含 Markdown 和图片的文件夹，浏览器只读取用户选中的文件。
$('#markdownFolder').addEventListener('change', async e=>{
 const files=Array.from(e.target.files); e.target.value='';
 if(!files.length)return;
 if(!ready||pendingImages||changing)return toast('请等待当前操作完成');
 const docs=files.filter(f=>/\.md$/i.test(f.name));
 if(!docs.length){alert('选中的文件夹没有 Markdown 文件（.md）。');return}
 let doc=docs[0];
 if(docs.length>1){
  const list=docs.map((f,i)=>`${i+1}. ${f.webkitRelativePath}`).join('\n');
  const selected=prompt(`文件夹中有多篇 Markdown，请输入文章前面的数字：\n\n${list}`,'1');
  if(selected===null)return;
  if(!/^\d+$/.test(selected.trim())||Number(selected)<1||Number(selected)>docs.length){alert('编号无效，请重新选择文件夹。');return}
  doc=docs[Number(selected)-1];
 }
 if(state.article.content&&!confirm(`将导入「${doc.name}」并替换当前正文。请先确认当前正文已备份，是否继续？`))return;
 const original=state.article.content;
 const map=new Map(files.map(f=>[f.webkitRelativePath,f]));
 const base=doc.webkitRelativePath.split('/').slice(0,-1);
 const root=base[0];
 const resolvePath=raw=>{
  let value=raw.trim();
  if(value.startsWith('<')&&value.endsWith('>'))value=value.slice(1,-1);
  if(/^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(value))throw new Error(`不支持的图片路径：${value}。请先将图片放入所选文件夹。`);
  try{value=decodeURIComponent(value)}catch{throw new Error(`图片路径编码无效：${value}`)}
  const parts=[...base];
  for(const segment of value.replace(/\\/g,'/').split('/')){
   if(!segment||segment==='.')continue;
   if(segment==='..'){if(parts.length<=1)throw new Error(`图片路径超出所选文件夹：${value}`);parts.pop()}else parts.push(segment);
  }
  if(parts[0]!==root)throw new Error('图片路径超出所选文件夹');
  return parts.join('/');
 };
 pendingImages++;
 try{
  const source=await doc.text();
  const pattern=/!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\n]+?)\s*\)/g;
  let result='',last=0,match; const cache=new Map();
  while((match=pattern.exec(source))){
   if(ArticleRenderer.wechatImageURL(match[2].replace(/^<|>$/g,''))){
    result+=source.slice(last,pattern.lastIndex);last=pattern.lastIndex;continue;
   }
   const path=resolvePath(match[2]); const file=map.get(path);
   if(!file)throw new Error(`找不到图片：${path}。请选择包含文章和 images 文件夹的上级目录。`);
   if(!cache.has(path)){
    const image=await prepareImage(file);
    const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(new Error('图片读取失败'));r.readAsDataURL(image)});
    const uploaded=await api('/api/images',{method:'POST',body:JSON.stringify({name:image.name,type:image.type,data})});
    if(!/^\/media\/[a-zA-Z0-9._-]+$/.test(uploaded.url||''))throw new Error('图片保存失败');
    cache.set(path,uploaded.url);
   }
   result+=source.slice(last,match.index)+`![${match[1]}](${cache.get(path)})`;last=pattern.lastIndex;
  }
  result+=source.slice(last);
  if(state.article.content!==original)throw new Error('导入期间正文发生了修改，为避免覆盖，已取消导入。');
  state.article.content=result;
  if(!state.article.title.trim())state.article.title=ArticleRenderer.markdownTitle(result).slice(0,64);
  if(followInfo)state.article.wechatFollowTemplate=true;
  fillArticle();schedule();toast(`已导入文章和 ${cache.size} 张本地图片，已应用公众号排版`);
 }catch(err){alert('导入失败：'+err.message)}finally{pendingImages--}
});
$('#insertMaterial').onclick=()=>page('materials');$('#clearArticle').onclick=()=>{if(!confirm('清空当前文章？选题和素材会保留。'))return;Object.assign(state.article,{title:'',author:'',digest:'',content:'',thumb_media_id:'',coverUrl:''});fillArticle();schedule()};
async function status(){
 const button=$('#checkStatus'), badge=$('#connectionBadge');button.disabled=true;$('#connectionStatus').textContent='正在检查微信接口…';
 try{const s=await api('/api/wechat/status');$('#credentialsPanel').hidden=s.environmentManaged===true;if(!s.configured||[40001,40013,40125].includes(s.errorCode))$('#credentialsPanel').open=true;$('#credentialState').textContent=s.configured?'已配置':'未配置';$('#apiState').textContent=s.connected?'连接成功':'连接失败';$('#draftAccessState').textContent=s.draftAccess?'可读取'+(Number.isInteger(s.draftCount)?` · ${s.draftCount} 篇`:''):'未验证';$('#connectionStatus').textContent=s.error||(!s.configured?'尚未配置公众号凭证':s.draftAccess?'微信连接成功，草稿箱可读取。':'微信已连接，草稿箱读取未验证。');badge.classList.toggle('error',!s.connected);badge.querySelector('span').textContent=s.connected?'微信已连接':'微信连接异常';}
 catch(e){$('#connectionStatus').textContent='无法检查连接：'+e.message;$('#apiState').textContent='检测失败';$('#draftAccessState').textContent='未验证';badge.classList.add('error');badge.querySelector('span').textContent='微信连接异常'}
 finally{$('#connectionCheckedAt').textContent=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});button.disabled=false}
}$('#checkStatus').onclick=status;
$('#credentialsForm').onsubmit=async e=>{
 e.preventDefault();
 const form=e.currentTarget,button=$('#saveCredentials'),result=$('#credentialsResult');
 if(button.disabled)return;
 button.disabled=true;result.textContent='正在向微信验证…';
 try {
  await api('/api/wechat/credentials',{method:'PUT',body:JSON.stringify({appId:$('#newWechatAppId').value,appSecret:$('#newWechatSecret').value})});
  form.reset();result.textContent='凭证已验证并保存到本机。';await status();
 } catch(error){result.textContent=error.message+'。凭证未更改。';}
 finally{button.disabled=false;}
};

$('#draftBtn').onclick=async()=>{
 const a=state.article;
 if(!ready||pendingImages)return toast('请等待文章和图片保存完成');
 if(!a.title.trim()||!a.content.trim()||(!a.thumb_media_id?.trim()&&!a.coverUrl))return toast('请填写标题、正文和封面');
 if(!$('#studioReview')?.checked)return toast('请先勾选已审核当前稿件');
 const button=$('#draftBtn');
 const id=a.id;
 const requestRevision=revision;
 const article={id,title:a.title,author:a.author,digest:a.digest,markdown:a.content,featuredMarkdown:featuredMarkdown(),
  thumb_media_id:a.thumb_media_id,coverUrl:a.coverUrl,wechatFollowTemplate:a.wechatFollowTemplate===true,requireSavedVersion:true};
 button.disabled=true;
 button.textContent='正在同步…';
 try{
  await save();
  const result=await api('/api/wechat/draft',{method:'POST',body:JSON.stringify({article})});
  if(state.activeArticleId!==id||revision!==requestRevision)return toast('已同步审核时的版本，当前版本有改动');
  draftMediaId=result.mediaId;
  $('#draftId').textContent='';
  $('#publishBox').hidden=false;
  toast(result.note?'已同步到微信草稿箱（'+result.note+'）':'已同步到微信草稿箱');
 }catch(error){toast('同步失败：'+error.message);}
 finally{
  button.disabled=false;
  button.textContent='同步至微信草稿箱 ↗';
  window.dispatchEvent(new Event('studio:delivery'));
 }
};
$('#publishBtn').onclick=async()=>{if(!draftMediaId)return;if(!confirm('确认发布当前已同步草稿？发布不等于向粉丝群发。'))return;const publishArticle=state.activeArticleId,publishRevision=revision;try{let r=await api('/api/wechat/publish',{method:'POST',body:JSON.stringify({media_id:draftMediaId})});toast('已提交发布，正在查询结果');if(state.activeArticleId!==publishArticle||revision!==publishRevision)return;$('#draftId').textContent=' · 发布处理中';if(r.publishId){setTimeout(async()=>{try{let p=await api('/api/wechat/publish-status',{method:'POST',body:JSON.stringify({publish_id:r.publishId})});if(state.activeArticleId!==publishArticle||revision!==publishRevision)return;$('#draftId').textContent=({0:' · 发布成功',1:' · 发布处理中，请到微信后台查看',2:' · 原创校验失败',3:' · 发布失败',4:' · 审核未通过',5:' · 已删除'})[p.publish_status]||' · 请到微信后台查看结果'}catch(e){if(state.activeArticleId===publishArticle&&revision===publishRevision)$('#draftId').textContent=' · 查询失败，请到微信后台查看'}} ,3000)}}catch(e){toast('发布失败：'+e.message)}};
function showLogin(visible){
 const login=$('#studioLogin');
 if(!login)return;
 login.hidden=!visible;
 document.querySelector('.app').inert=visible;
 if(visible)$('#studioPassword').focus();
}
async function bootWorkspace(){
 try{
  const session=await api('/api/auth/session');
  studioCloud=session.cloud;
  if($('#studioLogout'))$('#studioLogout').hidden=!session.required;
  if(session.required&&!session.authenticated){
   showLogin(true);
   return;
  }
  showLogin(false);
  const {data,key}=await readWorkspace();
  studioRevision=key;
  let pending;
  try{pending=JSON.parse(localStorage.getItem(recoveryKey));}catch{}
  loadWorkspace(pending?.state?.articles?.length?pending.state:data);
  if(pending?.state?.articles?.length){
   studioDirty=true;
   if(pending.revision!==key){
    studioConflict={data,key};
    window.dispatchEvent(new Event('studio:conflict'));
   }
  }
  ready=true;
  if(!data.articles?.length&&!studioDirty){studioDirty=true;rememberPending();}
  $('#saveState').textContent=studioConflict?'有版本冲突':studioCloud?'已连接云端':'已载入本机';
  if(studioCloud)$('#bindMarkdownSource').hidden=true;
  loadFollow();status();
  if(activePage==='hotspots'&&!hotspotData)loadHotspotPage();
  window.dispatchEvent(new Event('studio:ready'));
  if(studioDirty&&!studioConflict)save().catch(()=>{});
 } catch(error){
  $('#saveState').textContent='加载失败';
  toast('加载失败：'+error.message);
 }
}
window.addEventListener('DOMContentLoaded',bootWorkspace);
window.addEventListener('online',()=>{if(studioDirty&&!studioConflict)save().catch(()=>{});});
setInterval(async()=>{
 if(!ready||studioDirty||studioConflict||changing||pendingImages||$('#saveBtn').disabled||document.hidden)return;
 try{
  const {data,key}=await readWorkspace();
  if(key&&key!==studioRevision&&!studioDirty&&!changing&&!pendingImages){
   studioRevision=key;
   const active=data.articles?.find(a=>a.id===state.activeArticleId&&!a.deletedAt);
   loadWorkspace(active?{...data,activeArticleId:active.id}:data);
   $('#saveState').textContent='已载入另一端更新';
  }
 }catch{}
},5000);

const editorScroll=$('#content');
const phoneScroll=$('.phone-content');
const expectedScroll=new WeakMap();

function linkScroll(from,to){
 const expected=expectedScroll.get(from);
 expectedScroll.delete(from);
 if(expected!==undefined && Math.abs(from.scrollTop-expected)<1)return;
 if(!$('#syncScroll').checked)return;
 const length=from.scrollHeight-from.clientHeight;
 if(length<=0)return;
 const progress=Math.max(0,Math.min(1,from.scrollTop/length));
 const next=progress*Math.max(0,to.scrollHeight-to.clientHeight);
 if(Math.abs(to.scrollTop-next)<1)return;
 to.scrollTop=next;
 expectedScroll.set(to,to.scrollTop);
}

editorScroll.addEventListener('scroll',()=>linkScroll(editorScroll,phoneScroll),{passive:true});
phoneScroll.addEventListener('scroll',()=>linkScroll(phoneScroll,editorScroll),{passive:true});
$('#syncScroll').onchange=()=>linkScroll(editorScroll,phoneScroll);
// 手机预览缩放（按宽度与可视高度自适应）由 ui.js 负责。

let githubBilingual=false;
const githubBilingualKey='ring0-github-bilingual';
try{githubBilingual=localStorage.getItem(githubBilingualKey)==='true';}catch{}
const hotspotDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'});

async function loadHotspotPage(force=false){
 if(hotspotLoading)return;
 const button=$('#refreshHotspots');
 const message=$('#hotspotStatus');
 hotspotLoading=true;
 button.disabled=true;
 message.textContent='正在获取近 7 天的热点…';
 try{
  hotspotData=await api('/api/hotspots'+(force?'?refresh=1':''));
  const platform=$('#hotspotPlatform');
  const selected=platform.value;
  platform.replaceChildren(new Option('全部平台',''),...hotspotData.platforms.map(({name})=>new Option(name,name)));
  platform.value=hotspotData.platforms.some(({name})=>name===selected)?selected:'';
  renderHotspots();
 }catch(error){message.textContent='加载热点失败：'+error.message;}
 finally{hotspotLoading=false;button.disabled=false;}
}

function renderHotspots(notifyTopics=true){
 if(!hotspotData)return;
 const category=$('#hotspotCategory').value;
 const platform=$('#hotspotPlatform').value;
 const query=$('#hotspotQuery').value.trim().toLowerCase();
 const trending=hotspotData.githubTrending;
 const useWeekly=platform!=='GitHub'||$('#githubBoard').value==='weekly';
 const showWeekly=useWeekly&&(!platform||platform==='GitHub')&&(!category||category==='开源项目');
 const sourceItems=showWeekly
   ? [...hotspotData.items.filter(item=>item.source!=='GitHub'),...(trending?.items||[])].sort((a,b)=>b.date.localeCompare(a.date))
   : hotspotData.items;
 const items=sourceItems.filter(item=>(!category||item.category===category)
   && (!platform||item.source===platform)
   && (!query||[item.title,item.description,item.descriptionEn,item.descriptionZh,item.source,item.author,item.language].join(' ').toLowerCase().includes(query)));
 if($('#hotspotSort').value==='popular'){
  const groups=new Map();
  for(const item of items){
   if(!groups.has(item.source))groups.set(item.source,[]);
   groups.get(item.source).push(item);
  }
  items.splice(0,items.length,...[...groups.values()].flatMap(group=>group.sort((a,b)=>
   (b.stars7d??b.stars14d??b.heat??b.points??0)-(a.stars7d??a.stars14d??a.heat??a.points??0)||b.date.localeCompare(a.date))));
 }
 const date=hotspotData.updatedAt?'更新于 '+hotspotDate.format(new Date(hotspotData.updatedAt)):'尚未获取到数据';
 const unavailableSources=hotspotData.unavailable.filter(source=>source!=='GitHub'||!useWeekly);
 const unavailable=unavailableSources.length?' · 暂时不可用：'+unavailableSources.join('、'):'';
 $('#hotspotStatus').textContent=items.length+' 条 · '+date+unavailable;
 $('#githubBoardControl').hidden=platform!=='GitHub';
 const bilingualButton=$('#githubBilingual');
 bilingualButton.hidden=!items.some(item=>item.dateKind==='snapshot');
 bilingualButton.setAttribute('aria-pressed',String(githubBilingual));
 $('#githubTrendingStatus').hidden=!showWeekly;
 $('#githubTrendingLink').href='https://gitstock.org/zh/trending/weekly'+(trending?.date?'/'+trending.date:'');
 $('#githubTrendingNote').textContent=(trending?.date?' · 榜单快照 '+trending.date:'')
   +(trending?.unavailable?(trending.date?' · 同步失败，显示上次快照':' · 暂时无法同步'):'');
 if(notifyTopics)window.dispatchEvent(new CustomEvent('studio:hotspots',{detail:items}));
 $('#hotspotList').innerHTML=items.length?items.map(item=>{
  const metrics=[];
  if(item.rank)metrics.push('榜单第 '+item.rank+' 名');
  if(item.heat)metrics.push('热度 '+item.heat.toLocaleString('zh-CN'));
  if(item.language)metrics.push(item.language);
  if(item.stars7d!==undefined)metrics.push('近 7 天新增 '+item.stars7d.toLocaleString('zh-CN')+' 星');
  if(item.stars14d!==undefined)metrics.push('近 14 天新增 '+item.stars14d.toLocaleString('zh-CN')+' 星');
  if(item.points!==undefined)metrics.push(item.points+' 分', (item.comments||0)+' 条评论');
  const timeLabel=item.dateKind==='archive'?'数据截至 ':['observed','snapshot'].includes(item.dateKind)?'采集于 ':'发布于 ';
  const time=timeLabel+hotspotDate.format(new Date(item.date));
  const meta=[item.source,item.author,time,...metrics].filter(Boolean).join(' · ');
  const link=item.linkLabel||'查看来源';
  return `<article class="hotspot-item">
   <div class="hotspot-meta"><span class="hotspot-category">${escapeHtml(item.category)}</span><span>${escapeHtml(meta)}</span></div>
   <h2><a href="${escapeHtml(item.url)}" title="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)} ↗</a></h2>
   ${hotspotDescription(item)}
  </article>`;
 }).join(''):'<div class="empty">没有匹配的热点。</div>';
}

function hotspotDescription(item){
 if(item.dateKind!=='snapshot')return item.description?`<p>${escapeHtml(item.description)}</p>`:'';
 if(!githubBilingual){
  const description=item.descriptionZh||item.descriptionEn;
  return description?`<p lang="${item.descriptionZh?'zh-CN':'en'}">${escapeHtml(description)}</p>`:'';
 }
 return `<div class="hotspot-bilingual">
  <div><span>中文</span><p lang="zh-CN">${escapeHtml(item.descriptionZh||'暂无中文简介')}</p></div>
  <div><span lang="en">English</span><p lang="${item.descriptionEn?'en':'zh-CN'}">${escapeHtml(item.descriptionEn||'暂无英文简介')}</p></div>
 </div>`;
}

$('#refreshHotspots').onclick=()=>loadHotspotPage(true);
$('#hotspotCategory').onchange=()=>renderHotspots();
$('#hotspotPlatform').onchange=()=>renderHotspots();
$('#hotspotSort').onchange=()=>renderHotspots();
$('#hotspotQuery').oninput=()=>renderHotspots();
$('#githubBoard').onchange=()=>renderHotspots();
$('#githubBilingual').onclick=()=>{
 githubBilingual=!githubBilingual;
 try{localStorage.setItem(githubBilingualKey,String(githubBilingual));}catch{}
 renderHotspots(false);
};
