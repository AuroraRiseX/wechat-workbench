'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {atomicWrite} = require('./markdown-source');

const run = promisify(execFile);
const endpoint = 'https://gitstock.org/api/v1/github/trending';
const timeLimit = 6500;
const refreshInterval = 15 * 60 * 1000;
const repositoryPattern = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i;
const chineseCharacters = /\p{Script=Han}/u;
const text = value => typeof value === 'string' ? value.trim() : '';
const repository = row => text(row?.owner)+'/'+text(row?.repo);

async function fetchSnapshot(language) {
  const url = endpoint+'?'+new URLSearchParams({period:'weekly',description_lang:language});
  const proxy = (process.platform === 'darwin' || process.platform === 'win32') && process.env.RING0_GITSTOCK_PROXY;
  if (proxy) {
    const curlBin = process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl';
    const {stdout} = await run(curlBin,[
      '--disable','--fail','--silent','--show-error','--noproxy','','--max-time','6',url
    ],{env:{...process.env,https_proxy:proxy},timeout:timeLimit,maxBuffer:512*1024,windowsHide:true});
    return JSON.parse(stdout);
  }
  const response = await fetch(url,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(timeLimit)});
  if (!response.ok) throw new Error('GitStock HTTP '+response.status);
  return response.json();
}

function isWeekly(snapshot) {
  return snapshot?.period === 'weekly' && /^\d{4}-\d{2}-\d{2}$/.test(snapshot.date)
    && Array.isArray(snapshot.items) && snapshot.items.length > 0;
}

function prepareWeekly(english, chinese, previous) {
  if (!isWeekly(english)) throw new Error('GitStock 周榜数据不可读');
  const localizations = isWeekly(chinese) && chinese.date === english.date ? chinese.items : [];
  const descriptions = new Map(localizations.map(row=>[repository(row).toLowerCase(),text(row?.description)]));
  const older = new Map((previous?.items||[]).map(item=>[item.title.toLowerCase(),item]));
  const seen = new Set();
  const items = [];
  for (const row of english.items) {
    const title = repository(row);
    const key = title.toLowerCase();
    if (!repositoryPattern.test(title) || title.split('/').some(name=>name==='.'||name==='..') || seen.has(key)) continue;
    const date = new Date(row.captured_at * 1000);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== english.date
      || !Number.isSafeInteger(row.rank) || row.rank < 1
      || !Number.isSafeInteger(row.stars_gained) || row.stars_gained < 0) continue;
    seen.add(key);
    const description = text(row.description);
    const translation = descriptions.get(key);
    const priorItem = older.get(key);
    const inlineTranslation = description.match(/^(.+?[。！？])\s*([A-Za-z][^\p{Script=Han}]+)$/u);
    const originalIsChinese = chineseCharacters.test(description);
    const descriptionEn = originalIsChinese ? inlineTranslation?.[2]||'' : description;
    const descriptionZh = chineseCharacters.test(translation||'') && translation!==description ? translation
      : originalIsChinese ? inlineTranslation?.[1]||description
      : priorItem?.description===description ? text(priorItem.descriptionZh) : '';
    items.push({
      title,url:'https://github.com/'+title,description,descriptionEn,descriptionZh,language:text(row.language),
      stars7d:row.stars_gained,rank:row.rank,date:date.toISOString(),dateKind:'snapshot',
      source:'GitHub',category:'开源项目'
    });
  }
  if (!items.length) throw new Error('GitStock 周榜没有有效项目');
  return {date:english.date,items:items.sort((a,b)=>a.rank-b.rank)};
}

function createGithubTrending({dataDir,requestSnapshot=fetchSnapshot}) {
  const file = path.join(dataDir,'github-trending.json');
  let snapshot;
  let checkedAt = 0;
  let unavailable = false;
  let running;

  return async function loadGithubTrending(refresh=false) {
    if (running) return running;
    if (checkedAt && Date.now()-checkedAt < (refresh ? 30000 : refreshInterval)) return {...snapshot,unavailable};
    running = (async()=>{
      if (!snapshot) {
        try {
          const saved = JSON.parse(await fs.readFile(file,'utf8'));
          if (Array.isArray(saved?.items)&&saved.items.length) snapshot=saved;
        } catch (error) {
          if (error.code!=='ENOENT') console.warn('读取 GitStock 周榜失败：',error.message);
        }
      }
      try {
        const [english,chinese] = await Promise.allSettled([
          requestSnapshot('en'),requestSnapshot('zh')
        ]);
        if (english.status === 'rejected') throw english.reason;
        const next = prepareWeekly(english.value,chinese.value,snapshot);
        if (!snapshot || next.items[0].date >= snapshot.items[0].date) {
          snapshot=next;
          try {
            await fs.mkdir(dataDir,{recursive:true});
            await atomicWrite(file,JSON.stringify(snapshot,null,2)+'\n');
          } catch (error) { console.warn('保存 GitStock 周榜失败：',error.message); }
        }
        unavailable=false;
      } catch {
        unavailable=true;
      }
      checkedAt=Date.now();
      return {...snapshot,unavailable};
    })().finally(()=>{running=null;});
    return running;
  };
}

module.exports = {createGithubTrending};
