'use strict';
function decode(s) { return String(s||'').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&'); }
function text(s) { return decode(s.replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim(); }
function splitFollow(original) {
  if(typeof original!=='string') throw new Error('微信关注模板内容缺失');
  const card=/<mp-common-profile\b([^>]*)>[\s\S]*?<\/mp-common-profile>\s*(?:<\/section>)?/i.exec(original);
  if(!card) throw new Error('请选择包含公众号名片的引导关注草稿');
  const end=card.index+card[0].length, before=original.slice(0,end), after=original.slice(end);
  const images=[...after.matchAll(/<img\b[^>]*>/gi)];
  const get=(tag,key)=>decode((tag.match(new RegExp('\\b'+key+'=["\\\']([^"\\\']*)["\\\']','i'))||[])[1]);
  const imageTag=images.at(-1)?.[0]||'';
  const accountCard=card[0].replace(/\s*<\/section>$/i,'');
  return {before,after,accountCard,intro:text(original.slice(0,card.index)),account:get(card[0],'data-nickname')||'公众号',footer:text(after),image:get(imageTag,'data-src')||get(imageTag,'src')};
}
function composeFollow(original,body){
  const {before,after,accountCard}=splitFollow(original);
  // Drop the old stack of empty spacer sections between the article and footer.
  const spacer='\\s*<section\\b[^>]*>(?:\\s*<span\\b[^>]*>)*\\s*<br\\s*\\/?>\\s*(?:<\\/span>\\s*)*<\\/section>';
  const emptySections=new RegExp('^(?:'+spacer+')+','i');
  let footer=after.replace(emptySections,'');
  if(!/<(?:a|mp-(?:article|common-link))\b/i.test(footer)){
    footer=footer.replace(/^\s*<section\b[^>]*>(?:\s*<span\b[^>]*>)*\s*往期精选文章回顾[：:]?\s*(?:<\/span>\s*)*<\/section>/i,'').replace(emptySections,'');
  }
  if(/<mp-common-profile\b/i.test(footer))return before+body+footer;
  const bottom='<section style="margin:16px 20px 8px;">'+accountCard+'</section>';
  const metadata=footer.search(/<p\b[^>]*>\s*<mp-style-type\b/i);
  return before+body+(metadata<0?footer+bottom:footer.slice(0,metadata)+bottom+footer.slice(metadata));
}
module.exports={splitFollow,composeFollow};
