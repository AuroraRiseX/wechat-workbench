/* Shared by the phone preview and the WeChat draft endpoint. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ArticleRenderer=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const base='font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-size:15px;line-height:1.75;color:#333333;text-align:left;text-indent:0;letter-spacing:1px;overflow-wrap:break-word;';
 const block='margin:8px 20px 16px;';
 const heading=base+block+'font-size:18px;font-weight:700;color:#3fa080;';
 const subheading=base+block+'font-size:16px;font-weight:700;color:#3fa080;';
 const styles={
  h1:base+block+'font-size:22px;font-weight:700;line-height:1.4;',h2:heading,h3:subheading,h4:subheading,h5:subheading,h6:subheading,
  p:base+block,blockquote:base+block+'padding:8px 12px;border-left:3px solid #3fa080;background-color:#f3f8f6;',
  ul:base+block+'padding-left:22px;list-style-type:disc;',ol:base+block+'padding-left:22px;list-style-type:decimal;',li:base+'margin:0 0 4px;',
  strong:'font-weight:700;',em:'font-style:italic;',mark:'color:inherit;background-color:#e6f3ff;',
  img:'display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:8px;',
  hr:block+'border:0;border-top:1px solid #e6ebe7;',pre:base+block+'background-color:#f5f7f6;padding:8px 12px;white-space:pre-wrap;',
  code:'font-family:inherit;font-size:inherit;letter-spacing:normal;background-color:#f5f7f6;'
 };
 const note='font-size:13px;color:#666666;';
 const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const decode=s=>s.replace(/&(amp|quot|apos|nbsp|lt|gt|#\d+|#x[\da-f]+);/gi,(ref,key)=>{
  key=key.toLowerCase();if(!key.startsWith('#'))return {amp:'&',quot:'"',apos:"'",nbsp:'\u00a0',lt:'<',gt:'>'}[key];
  const n=key[1]==='x'?parseInt(key.slice(2),16):Number(key.slice(1));return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):ref;
 });
 function webURL(value){try{const u=new URL(value);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u;}catch{}return null;}
 function wechatImageURL(value){const u=webURL(value);return u&&!u.port&&['mmbiz.qpic.cn','sz.mmbiz.qpic.cn'].includes(u.hostname)?u:null;}
 const han='\\p{Script=Han}',latin='[A-Za-z0-9]';
 const afterLatin='[A-Za-z0-9%]';
 const spacing=new RegExp(`${han}(?=${latin})|${afterLatin}(?=${han})`,'gu');
 const boundary=new RegExp(`(?:${han}${latin}|${afterLatin}${han})`,'u');
 const spaceText=s=>s.replace(spacing,'$& ');
 const needsSpace=(a,b)=>boundary.test(a+b);
 const inlinePattern=()=>/!\[(?<alt>[^\]\n]*)\]\(<(?<imageAngle>[^<>\n]+)>\)|!\[(?<imageAlt>[^\]\n]*)\]\((?<image>[^\s()]+)\)|(?<!!)\[(?<label>[^\]\n]+)\]\(<?(?<href>https?:\/\/(?:[^\s()<>"']|\([^\s()]*\))+)>?\)|<(?<angle>https?:\/\/[^\s<>]+)>|(?<bare>https?:\/\/[^\s<>"'，。；！？、【】《》]+)/gi;
 function tokens(s){
  const re=new RegExp('`(?<code>[^`\\n]+)`|\\*\\*(?<strong>.+?)\\*\\*|==(?<mark>.+?)==|(?<!\\*)\\*(?<em>[^*\\n]+)\\*|'+inlinePattern().source,'gi');
  let last=0;const out=[];
  for(const m of s.matchAll(re)){
   if(m.index>last)out.push({raw:s.slice(last,m.index)});
   const g=m.groups;
   if(g.bare){
    let address=g.bare.replace(/[.,;!?*\]）]+$/g,'');
    while(address.endsWith(')')&&(address.match(/\)/g)||[]).length>(address.match(/\(/g)||[]).length)address=address.slice(0,-1);
    out.push({raw:address,token:{bare:address}});
    if(address.length<g.bare.length)out.push({raw:g.bare.slice(address.length)});
   }else out.push({raw:m[0],token:g});
   last=m.index+m[0].length;
  }
  if(last<s.length)out.push({raw:s.slice(last)});
  return out;
 }
 function inline(s,depth=0){
  let html='',plain='';
  for(const {raw,token:g} of tokens(s)){
   let value=decode(raw),part='';
   if(g?.code!==undefined){value=g.code;part=`<code>${escapeHtml(value)}</code>`;}
   else if(g&&(g.image||g.imageAngle)){
    const src=decode(g.image||g.imageAngle);
    if(/^\/media\/[a-zA-Z0-9._-]+$/.test(src)||wechatImageURL(src)){
     const alt=decode(g.alt??g.imageAlt).replace(/^原比例[：:]\s*/,'');
     value='\uFFFC';part=`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
    }
   }else if(g&&(g.href||g.angle||g.bare)){
    const label=g.label&&depth<3?inline(g.label,depth+1):null;
    value=label?.plain??decode(g.href||g.angle||g.bare);
    part=label?.html??escapeHtml(value);
   }else if(g&&depth<3){
    const name=['strong','mark','em'].find(k=>g[k]!==undefined);
    if(name){const child=inline(g[name],depth+1);value=child.plain;part=name==='mark'?`<span style="${styles.mark}">${child.html}</span>`:`<${name}>${child.html}</${name}>`;}
   }
   if(!part){value=spaceText(value);part=escapeHtml(value);}
   if(plain&&value&&needsSpace(plain.at(-1),value[0])){plain+=' ';html+=' ';}
   plain+=value;html+=part;
  }
  return {html,plain};
 }
 function stripArticleLinks(html){
  return html.replace(/<\/?a(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi,'');
 }
 const imageSizing=new Set(['height','min-height','max-height','aspect-ratio','object-fit','object-position']);
 function merge(defaults,existing,{image=false}={}){
  const out=new Map();
  for(const [index,css] of [defaults,existing].entries()){
   for(const declaration of css.split(';')){
    const separator=declaration.indexOf(':');
    if(separator<=0)continue;
    const property=declaration.slice(0,separator).trim().toLowerCase();
    // Let the image's intrinsic ratio determine its height, including for older HTML drafts.
    if(image&&index===1&&imageSizing.has(property))continue;
    out.set(property,declaration.slice(separator+1).trim());
   }
  }
  return [...out].map(([property,value])=>property+':'+value).join(';')+';';
 }
 function styleHtml(html){
  return String(html||'').replace(/<(h[1-6]|p|blockquote|ul|ol|li|strong|em|mark|img|hr|pre|code)\b([^>]*?)(\/?)>/gi,(tag,name,attrs,slash)=>{
   const found=/\sstyle\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);const existing=found?decode(found[2]):'';
   if(found)attrs=attrs.replace(found[0],'');const element=name.toLowerCase();const css=escapeHtml(merge(styles[element],existing,{image:element==='img'}));return '<'+name+attrs+' style="'+css+'"'+slash+'>';
  });
 }
 const headingLine=/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/;
 const headingText=s=>s.replace(/[ \t]+#+$/,'').trim();
 function markdownTitle(text){
  const match=headingLine.exec(String(text||'').trimStart().split(/\r?\n/,1)[0]);
  return match?.[1]==='#'?inline(headingText(match[2])).plain:'';
 }
 // Split long prose at sentence boundaries; protected Markdown stays intact.
 function shortParagraphs(text){
  const sentences=[];let current='';
  for(const {raw,token} of tokens(text)){
   if(token){current+=raw;continue;}
   let last=0;
   for(const stop of raw.matchAll(/[。！？!?；]+[”’」』）】]*/g)){
    const end=stop.index+stop[0].length;current+=raw.slice(last,end);sentences.push(current);current='';last=end;
   }
   current+=raw.slice(last);
  }
  if(current.trim())sentences.push(current);
  const result=[];let group='',length=0,commas=0;
  for(const sentence of sentences){
   const plain=inline(sentence).plain;
   const width=[...plain].reduce((sum,c)=>sum+(/[\x00-\x7f]/.test(c)?0.55:1),0),count=(plain.match(/[，,]/g)||[]).length;
   if((length>=38&&(length+width>88||commas+count>4))||(length>0&&width>88)){result.push(group.trim());group='';length=0;commas=0;}
   group+=sentence;length+=width;commas+=count;
  }
  if(group.trim())result.push(group.trim());
  return result;
 }
 function renderMarkdown(text,{hideTitle=false}={}){
  const html=[],paragraph=[];let list='',fence='',code=[],quote=[],first=true;
  const append=(tag,s,attrs='')=>html.push(`<${tag}${attrs}>${inline(s).html}</${tag}>`);
  const flush=()=>{if(paragraph.length){const content=paragraph.splice(0).join('');for(const p of shortParagraphs(content))append('p',p);}};
  const closeList=()=>{if(list){html.push(`</${list}>`);list='';}};
  const closeQuote=()=>{if(quote.length)append('blockquote',quote.splice(0).join(' '));};
  const closeCode=()=>{html.push('<pre><code>'+escapeHtml(code.join('\n'))+'</code></pre>');fence='';code=[];};
  for(const source of String(text||'').replace(/^\uFEFF/,'').split(/\r?\n/)){
   let m;const line=source.trim();
   if(fence){if(new RegExp(`^${fence[0]}{${fence.length},}$`).test(line))closeCode();else code.push(source);continue;}
   if((m=line.match(/^>\s?(.*)$/))){flush();closeList();quote.push(m[1]);first=false;continue;}
   closeQuote();
   if((m=line.match(/^([-+*]|\d+[.)])\s+(.+)$/))){
    flush();const type=/^\d/.test(m[1])?'ol':'ul';
    if(list!==type){closeList();list=type;const start=type==='ol'?parseInt(m[1],10):1;html.push(start!==1?`<ol start="${start}">`:`<${type}>`);}
    append('li',m[2]);first=false;continue;
   }
   closeList();
   if(!line){flush();continue;}
   if((m=line.match(/^(`{3,}|~{3,})[^`~]*$/))){flush();fence=m[1];}
   else if((m=source.match(headingLine))){flush();const level=m[1].length;if(!(level===1&&first&&hideTitle))append('h'+(level===1&&(!first||hideTitle)?2:level),headingText(m[2]));}
   else if(/^([-*_])(?:\s*\1){2,}$/.test(line)){flush();html.push('<hr>');}
   else if(/^(?:注(?:释)?|图注|来源|参考来源)\s*[：:]|^\[\^[^\]]+\]:/.test(line)){flush();append('p',line,` style="${note}"`);}
   else if(/^!\[[^\]]*\]\(/.test(line)){flush();append('p',line);}
   else {
    const clean=line.replace(/\\$/,'');const prev=paragraph.at(-1)||'';
    if(prev&&clean)paragraph.push(/[\x21-\x7e]$/.test(prev)&&/^[\x21-\x7e]/.test(clean)?' ':'');
    paragraph.push(clean);
   }
   first=false;
  }
  if(fence)closeCode();closeList();closeQuote();flush();
  return styleHtml(html.join(''));
 }
 return {renderMarkdown,markdownTitle,styleHtml,stripArticleLinks,wechatImageURL,styles};
});
