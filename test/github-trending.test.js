'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createGithubTrending} = require('../github-trending');

const date = '2026-11-19';
const row = (repo,rank,description)=>({
  owner:'Example',repo,rank,description,stars_gained:456,
  language:'TypeScript',captured_at:Date.parse(date)/1000
});
const weekly = items=>({date,period:'weekly',items});

test('GitStock joins languages by repository and uses the last snapshot when upstream fails',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'ring0-gitstock-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const english=weekly([
    row('inline',2,'项目原始简介。 English description.'),
    row('widget',1,'A widget.'),
    row('untranslated',3,'Original only.')
  ]);
  const chinese=weekly([
    row('untranslated',1,'Original only.'),
    row('WIDGET',2,'一个小组件。'),
    row('inline',3,'项目原始简介。')
  ]);
  const calls=[];
  const load=createGithubTrending({dataDir,requestSnapshot:async language=>{
    calls.push(language);
    return language==='en'?english:chinese;
  }});
  const [result,duplicate]=await Promise.all([load(),load(true)]);
  assert.deepEqual(duplicate,result);
  assert.deepEqual(calls,['en','zh']);
  assert.deepEqual(result.items.map(item=>[item.title,item.descriptionZh,item.descriptionEn]),[
    ['Example/widget','一个小组件。','A widget.'],
    ['Example/inline','项目原始简介。','English description.'],
    ['Example/untranslated','','Original only.']
  ]);
  assert.equal(result.items[0].stars7d,456);
  assert.equal(result.unavailable,false);

  const offline=createGithubTrending({dataDir,requestSnapshot:async()=>{throw Error('Offline');}});
  assert.deepEqual(await offline(),{...result,unavailable:true});
});
