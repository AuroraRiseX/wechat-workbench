'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const week = 7 * 24 * 60 * 60 * 1000;
const cacheDuration = 15 * 60 * 1000;
const aiKeywords = /\b(?:ai|llm|openai|anthropic|claude|gemini|deepseek|chatgpt|gpt|codex|qwen|grok|kimi|nvidia|hugging\s*face|machine learning)(?![a-z0-9_])|人工智能|大模型|智谱|豆包|通义|千问|深度求索|智能体|生成式|英伟达|黄仁勋|芯片|算力|机器人|具身智能|自动驾驶/i;
const modelRelease = /(?:发布|推出|上线).{0,18}(?:模型|GPT|Claude|Gemini|Qwen|DeepSeek)|(?:模型|model).*(?:发布|推出|上线|released?|launch)|\b(?:introducing|announcing|meet|releasing)\s+(?:(?:our|the)\s+)?(?:GPT|Claude|Gemini|Qwen|DeepSeek|GLM|Kimi|Grok|Llama|Mistral)(?:[ -]+[\w.]+)?\s*(?:\d|$|[：:]|,)|\b(?:introducing|announcing|releasing)\b.*\bmodels?\b/i;

function plain(value='') {
  return String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,'')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi,(entity,key)=>{
      const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
      if(key[0]!=='#')return named[key.toLowerCase()]||entity;
      const number=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
      return number>0&&number<=0x10ffff?String.fromCodePoint(number):entity;
    }).replace(/\s+/g,' ').trim();
}

function field(xml,tag) {
  return plain(xml.match(new RegExp('<'+tag+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+tag+'>','i'))?.[1]);
}

async function fetchSource(url, json=false, headers={}) {
  const response=await fetch(url,{headers:{'User-Agent':'Gaojian-Workbench/1.0',Accept:json?'application/json':'application/rss+xml, application/xml, text/html',...headers},signal:AbortSignal.timeout(6500)});
  if(!response.ok)throw new Error('HTTP '+response.status);
  return json?response.json():response.text();
}

async function feed(url, filter=()=>true) {
  const xml=await fetchSource(url);
  if(!/<(?:rss|feed)\b/i.test(xml))throw new Error('无效订阅源');
  return [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(([, ,entry])=>{
    const title=field(entry,'title');
    const description=field(entry,'description')||field(entry,'summary');
    return {title,description,url:field(entry,'link')||plain(entry.match(/<link\b[^>]*\bhref="([^"]+)"/i)?.[1]),
      date:field(entry,'pubDate')||field(entry,'published')||field(entry,'updated')};
  }).filter(filter);
}

async function anthropic() {
  const base='https://www.anthropic.com';
  const html=await fetchSource(base+'/news');
  const items=[...html.matchAll(/<article\b[\s\S]*?<\/article>/g)].flatMap(([article])=>{
    const path=article.match(/<a\b[^>]*href="(\/news\/[a-z0-9-]+)"[^>]*>\s*<h[1-4]\b/i)?.[1]
      ||article.match(/href="(\/news\/(?!announcements"|product"|research"|policy")[a-z0-9-]+)"/i)?.[1];
    const title=field(article,'h3')||field(article,'h2');
    const date=field(article,'time');
    return path&&title&&date?[{url:base+path,title,date}]:[];
  });
  if(!items.length)throw new Error('公告页面格式变化');
  return items;
}

async function discussion(since) {
  const results=await Promise.allSettled(['AI','LLM','DeepSeek'].map(async query=>{
    const params=new URLSearchParams({query,tags:'story',numericFilters:'created_at_i>'+Math.floor(since/1000)+',points>=5',hitsPerPage:'25'});
    const {hits}=await fetchSource('https://hn.algolia.com/api/v1/search?'+params,true);
    return hits.map(hit=>({title:hit.title,date:hit.created_at,url:hit.url||'https://news.ycombinator.com/item?id='+hit.objectID,points:hit.points,comments:hit.num_comments}));
  }));
  if(results.every(result=>result.status==='rejected'))throw new Error('讨论源不可用');
  return results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
}

async function repositories(_, now) {
  // Anchor the 14-day window to the last complete UTC hour in GH Archive.
  const query=`
    WITH
      (SELECT max(file_time) + INTERVAL 1 HOUR FROM github_events) AS archive_end,
      recent AS (
        SELECT repo_name, count() AS stars_14d
        FROM github_events
        WHERE event_type = 'WatchEvent'
          AND created_at >= archive_end - INTERVAL 14 DAY
          AND created_at < archive_end
        GROUP BY repo_name
        ORDER BY stars_14d DESC, repo_name
        LIMIT 2000
      )
    SELECT recent.repo_name, stars_14d, meta.description,
      toUnixTimestamp(archive_end) AS archive_end_epoch
    FROM recent
    LEFT ANY JOIN (
      SELECT full_name, description, topics FROM repos
      WHERE full_name IN (SELECT repo_name FROM recent)
    ) AS meta ON recent.repo_name = meta.full_name
    WHERE match(lower(concat(recent.repo_name, ' ', meta.description)),
      '(^|[^a-z0-9])(ai|llm|gpt|claude|gemini|deepseek|qwen|agent|agents|agentic|rag|mcp|machine.learning|artificial.intelligence|diffusion)([^a-z0-9]|$)|大模型|人工智能|智能体')
      OR hasAny(meta.topics, ['ai','llm','machine-learning','artificial-intelligence','generative-ai','deep-learning','agents','ai-agent'])
    ORDER BY stars_14d DESC, repo_name
    LIMIT 50
    FORMAT JSON`;
  const params=new URLSearchParams({user:'play',query});
  const {data}=await fetchSource('https://play.clickhouse.com/?'+params,true);
  const archiveEnd=Number(data?.[0]?.archive_end_epoch)*1000;
  if(!Number.isFinite(archiveEnd)||archiveEnd>now||now-archiveEnd>24*60*60*1000){
    throw new Error('GitHub 星标归档暂未更新');
  }
  return data.filter(row=>/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(row.repo_name)).map((row,index)=>({
    title:row.repo_name,description:row.description,date:new Date(archiveEnd).toISOString(),
    url:'https://github.com/'+row.repo_name,stars14d:Number(row.stars_14d),
    rank:index+1,dateKind:'archive',category:'开源项目'
  }));
}

function publicPage(url,json=false) {
  return fetchSource(url,json,{'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',Referer:new URL(url).origin+'/'});
}

async function wechatArticles() {
  const searches=await Promise.allSettled(['AI 大模型','AI 开源','AI 智能体'].map(async query=>{
    const base='https://weixin.sogou.com/weixin?';
    const html=await publicPage(base+new URLSearchParams({type:'2',query}).toString().replace(/\+/g,'%20'));
    const cards=[...html.matchAll(/<li\b[^>]*\bid="sogou_vr_11002601_box_\d+"[^>]*>([\s\S]*?)<\/li>/g)];
    if(!cards.length)throw new Error('公众号搜索暂不可读');
    return cards.flatMap(([,card])=>{
      const time=Number(card.match(/timeConvert\(['"](\d{10})['"]\)/)?.[1]);
      const title=field(card,'h3');
      if(!Number.isFinite(time)||!title)return [];
      const author=plain(card.match(/class="all-time-y2"[^>]*>([\s\S]*?)<\/span>/)?.[1]);
      const url=base+new URLSearchParams({type:'2',query:title});
      return [{title,url,author,date:new Date(time*1000).toISOString(),description:field(card,'p'),linkLabel:'搜索文章'}];
    });
  }));
  if(searches.every(result=>result.status==='rejected'))throw new Error('公众号搜索暂不可用');
  return searches.flatMap(result=>result.status==='fulfilled'?result.value:[]);
}

function boardRows(rows, time, project) {
  if(!Array.isArray(rows)||!rows.length)throw new Error('榜单暂不可读');
  return rows.map(project).filter(item=>item.title&&aiKeywords.test(item.title+' '+(item.description||''))).map(item=>({
    ...item,rank:Number(item.rank)||undefined,heat:Number(item.heat)||undefined,
    date:new Date(time).toISOString(),dateKind:'observed',category:'平台热榜'
  }));
}

async function baiduBoard(time) {
  const html=await publicPage('https://top.baidu.com/board?tab=realtime');
  const data=JSON.parse(html.match(/<!--s-data:([\s\S]+?)-->/)?.[1]||'null');
  const rows=data?.data?.cards?.find(card=>card.component==='hotList')?.content;
  return boardRows(rows,time,item=>({title:item.word,description:item.desc,url:item.rawUrl||item.url,rank:item.index,heat:item.hotScore}));
}

async function douyinBoard(time) {
  const {data}=await publicPage('https://www.douyin.com/aweme/v1/web/hot/search/list/',true);
  if(!Array.isArray(data?.word_list)||!data.word_list.length)throw new Error('抖音热榜暂不可读');
  const list=[...data.word_list,...(data.trending_list||[])];
  const ai=/\b(?:AI|LLM|OpenAI|Anthropic|Claude|Gemini|DeepSeek|ChatGPT|GPT|Codex|Qwen|Grok)\b|人工智能|大模型|智谱|通义千问|豆包大模型|智能体|生成式|具身智能/i;
  const tech=/科技|芯片|英伟达|黄仁勋|显卡|算力|半导体|机器人|自动驾驶|无人机|卫星|航天|太空|空间站|登月|智能手机|手机发布|操作系统|(?:华为|小米|苹果).{0,10}(?:新机|系统|折叠屏)|\b(?:iPhone|Android|NVIDIA)\b/i;
  const direct=list.filter(item=>ai.test(item.word));
  const hits=direct.length?direct:list.filter(item=>tech.test(item.word));
  return hits.map(item=>({
    title:item.word,url:'https://www.douyin.com/search/'+encodeURIComponent(item.word),
    rank:Number(item.position)||undefined,heat:Number(item.hot_value)||undefined,
    date:new Date(time).toISOString(),dateKind:'observed',category:'平台热榜',
    description:direct.length?'AI 相关热搜':'科技相关热搜'
  }));
}

async function weiboBoard(time) {
  const response=await publicPage('https://weibo.com/ajax/side/hotSearch',true);
  return boardRows(response.data?.realtime,time,item=>({title:item.note||item.word,
    url:'https://s.weibo.com/weibo?'+new URLSearchParams({q:item.word_scheme||item.word}),rank:item.realpos,heat:item.num}));
}

async function toutiaoBoard(time) {
  const response=await publicPage('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',true);
  return boardRows(response.data,time,(item,index)=>({title:item.Title,
    url:item.Url?.split('?')[0],rank:index+1,heat:item.HotValue}));
}

const aiFeed = url => feed(url,item=>aiKeywords.test(item.title+' '+item.description));
const sources=[
  {name:'微信公众号',load:wechatArticles},
  {name:'百度热搜',load:(_,now)=>baiduBoard(now),board:true},
  {name:'抖音热搜',load:(_,now)=>douyinBoard(now),board:true},
  {name:'微博热搜',load:(_,now)=>weiboBoard(now),board:true},
  {name:'今日头条热榜',load:(_,now)=>toutiaoBoard(now),board:true},
  {name:'36氪',load:()=>aiFeed('https://www.36kr.com/feed')},
  {name:'开源中国',load:()=>aiFeed('https://www.oschina.net/news/rss')},
  {name:'少数派',load:()=>aiFeed('https://sspai.com/feed')},
  {name:'OpenAI',load:()=>feed('https://openai.com/news/rss.xml')},
  {name:'Anthropic',load:anthropic},
  {name:'Google DeepMind',load:()=>feed('https://deepmind.google/blog/rss.xml')},
  {name:'Hugging Face',load:()=>feed('https://huggingface.co/blog/feed.xml')},
  {name:'IT之家',load:()=>feed('https://www.ithome.com/rss/',item=>aiKeywords.test(item.title+' '+item.description))},
  {name:'Hacker News',load:discussion},
  {name:'GitHub',load:repositories}
];

function normalize(item,source,now) {
  const date=Date.parse(item.date);
  if(!item.title||!Number.isFinite(date)||date<now-week||date>now)return null;
  let url;
  try{url=new URL(item.url);}catch{return null;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
  url.hash='';
  for(const key of [...url.searchParams.keys()])if(key.startsWith('utm_'))url.searchParams.delete(key);
  const category=item.category||(modelRelease.test(item.title)?'模型发布':source==='Hacker News'?'社区讨论':'行业动态');
  return {...item,title:plain(item.title).slice(0,250),description:plain(item.description??'').slice(0,220),
    url:url.href,date:new Date(date).toISOString(),category,source};
}

let cached;
let running;
const historyFile=path.join(__dirname,'data','hotspot-board-history.json');

async function readBoardHistory() {
  try {
    const rows=JSON.parse(await fs.readFile(historyFile,'utf8'));
    return Array.isArray(rows)?rows:[];
  } catch(error) {
    if(error.code!=='ENOENT')console.warn('读取热榜历史失败：',error.message);
    return [];
  }
}

async function saveBoardHistory(items) {
  try {
    await fs.mkdir(path.dirname(historyFile),{recursive:true});
    await fs.writeFile(historyFile+'.tmp',JSON.stringify(items));
    await fs.rename(historyFile+'.tmp',historyFile);
  } catch(error) { console.warn('保存热榜历史失败：',error.message); }
}

async function loadHotspots(refresh=false) {
  const now=Date.now();
  if(running)return running;
  if(cached && now-Date.parse(cached.updatedAt)<(refresh?30000:cacheDuration))return cached;
  running=(async()=>{
    const [results,history]=await Promise.all([
      Promise.allSettled(sources.map(source=>source.load(now-week,now))),readBoardHistory()
    ]);
    const byUrl=new Map(),byTitle=new Set(),unavailable=[];
    const platforms=sources.map(({name,board},index)=>({name,board:!!board,available:results[index].status==='fulfilled'}));
    results.forEach((result,index)=>{
      const {name,board}=sources[index];
      if(result.status==='rejected')unavailable.push(name);
      const rows=result.status==='fulfilled'?result.value:[...(cached?.items.filter(item=>item.source===name)||[])];
      if(board)rows.push(...history.filter(item=>item.source===name));
      for(const row of rows){
        const item=normalize(row,name,now);
        if(!item)continue;
        const key=name+' '+item.url.replace(/\/$/,'');
        const title=name+' '+item.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
        if(byUrl.has(key)||byTitle.has(title))continue;
        byUrl.set(key,item);byTitle.add(title);
      }
    });
    const items=[...byUrl.values()].sort((a,b)=>b.date.localeCompare(a.date));
    if(platforms.some(platform=>platform.board&&platform.available)){
      await saveBoardHistory(items.filter(item=>item.dateKind==='observed'));
    }
    if(unavailable.length===sources.length)return {items,platforms,unavailable,updatedAt:cached?.updatedAt||null};
    cached={items,platforms,unavailable,updatedAt:new Date().toISOString()};
    return cached;
  })().finally(()=>{running=null;});
  return running;
}

module.exports={loadHotspots};
