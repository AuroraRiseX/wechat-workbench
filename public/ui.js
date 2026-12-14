// Ring0 Studio · 交互增强：抽屉、快捷键、菜单自动收起、手机预览自适应高度。
(()=>{
 const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
 const backdrop=$('#drawerBackdrop');
 const drawers=$$('details.drawer');

 // ---- 抽屉：同一时间只打开一个，遮罩 / Esc / 关闭按钮均可收起 ----
 function syncBackdrop(){
  const open=drawers.some(d=>d.open);
  backdrop.hidden=!open;
  document.body.classList.toggle('drawer-open',open);
 }
 for(const drawer of drawers){
  drawer.addEventListener('toggle',()=>{
   if(drawer.open){
    for(const other of drawers)if(other!==drawer&&other.open)other.open=false;
    const target=drawer.querySelector('.drawer-body input:not([type=hidden]),.drawer-body textarea');
    if(target&&!drawer.contains(document.activeElement))setTimeout(()=>{if(!drawer.contains(document.activeElement))target.focus({preventScroll:true})},60);
   }
   syncBackdrop();
  });
 }
 const closeDrawers=()=>{for(const d of drawers)if(d.open){d.open=false;d.querySelector('summary')?.focus();}};
 backdrop.addEventListener('click',closeDrawers);
 document.addEventListener('click',e=>{if(e.target.closest('[data-drawer-close]'))closeDrawers();});

 // ---- 下拉菜单：点击外部或选择菜单项后收起 ----
 document.addEventListener('click',e=>{
  for(const menu of $$('details.more-menu[open]')){
   if(!menu.contains(e.target)||e.target.closest('.menu-popover button'))menu.open=false;
  }
 });

 // ---- 快捷键 ----
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
   if(drawers.some(d=>d.open)){e.preventDefault();closeDrawers();return;}
   for(const menu of $$('details.more-menu[open]'))menu.open=false;
  }
  const mod=e.metaKey||e.ctrlKey;
  if(!mod||e.altKey)return;
  const key=e.key.toLowerCase();
  if(key==='s'){e.preventDefault();$('#saveBtn')?.click();}
  if(key==='b'&&document.activeElement===$('#content')){e.preventDefault();$('[data-edit="bold"]')?.click();}
 });

 // ---- 手机预览：在宽屏双栏时同时按可视高度缩放，确保“同步”按钮始终可见 ----
 const viewport=$('.phone-viewport');
 const wide=matchMedia('(min-width:1081px)');
 function fitPhone(){
  if(!viewport||viewport.clientWidth<=64)return;
  const width=viewport.clientWidth-32;
  let scale=Math.min(1,width/422);
  if(wide.matches){
   const reserved=(document.querySelector('.sync-area')?.offsetHeight||170)+(document.querySelector('.preview-top')?.offsetHeight||56)+60+60+40;
   scale=Math.min(scale,Math.max(.5,(innerHeight-reserved)/894));
  }
  if(scale>0)viewport.style.setProperty('--phone-scale',scale.toFixed(3));
 }
 if(viewport){
  new ResizeObserver(fitPhone).observe(viewport);
  addEventListener('resize',fitPhone);
  wide.addEventListener?.('change',fitPhone);
  requestAnimationFrame(fitPhone);
 }
})();
