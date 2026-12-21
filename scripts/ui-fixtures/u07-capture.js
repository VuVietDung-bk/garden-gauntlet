const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const browsers=require(process.env.GG_PLAYWRIGHT||'playwright');
const baseline=process.argv.includes('--baseline');
const artOnly=process.argv.includes('--art');
const project=path.resolve(__dirname,'../..');
const root=baseline?require('./u07-baseline')():project;
const label=baseline?'before':'after';
const dimensions=[[1440,900],[1024,768],[768,900],[390,844],[360,780]];
async function main(){
 const destination=path.join(project,'docs/design/U07/references');fs.mkdirSync(destination,{recursive:true});
 const fixture=spawn(process.execPath,['scripts/ui-fixtures/serve.js','--u07'],{cwd:root,env:{...process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0'},stdio:['ignore','pipe','pipe']});
 let browser;const errors=[];
 fixture.stderr.on('data',x=>errors.push(x.toString()));
 try{
  const url=await Promise.race([once(fixture.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),once(fixture,'exit').then(([code])=>{throw Error('Fixture exited '+code+' '+errors.join(''));})]);assert(url);
  browser=await browsers.chromium.launch({executablePath:process.env.GG_CHROMIUM});
  const page=await browser.newPage({reducedMotion:'reduce'});const pageErrors=[];page.on('pageerror',e=>pageErrors.push(e.message));
  const measurements={browser:browser.version(),source:label,sameStateFixture:'scripts/ui-fixtures/u07.js',screens:[]};
  if(!artOnly)for(const [width,height] of dimensions)for(const phase of ['fork','placement']){
   await page.setViewportSize({width,height});await page.goto(url+'/_ui/u07-'+phase+'/seat-0');await page.locator('.game').waitFor();await page.evaluate(()=>document.fonts.ready);
   if(phase==='placement'){
    if(width<841)await page.locator('.sheet-switch[data-tool="build"]').click();
    await page.locator('.fort-btn').filter({has:page.getByText('Peashooter',{exact:true})}).click();
    const plot=page.getByRole('combobox',{name:'Plot',exact:true});await plot.selectOption('p105');await page.getByRole('button',{name:'Choose plot',exact:true}).click();
    await page.getByRole('button',{name:'East',exact:true}).click();
   }
   await page.waitForTimeout(120);
   const output=path.join(destination,`${label}-${phase}-${width}.png`);await page.screenshot({path:output});
   measurements.screens.push({phase,width,height,...await page.evaluate(()=>{
    const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
    return{viewport:[innerWidth,innerHeight],scrollWidth:document.documentElement.scrollWidth,header:box('.game-header'),roster:box('.match-info'),hud:box('.game-hud'),board:box('.board-viewport'),surface:box('.board-surface'),tools:box('.match-tools'),dock:box('.game-dock'),camera:document.querySelector('.board-canvas')?.style.transform,fonts:document.fonts.check('16px "Source Sans 3"'),fontStyles:{name:getComputedStyle(document.querySelector('.tb-turn')).fontFamily,map:getComputedStyle(document.querySelector('#board-title')||document.querySelector('.tb-turn')).fontFamily},controls:[...document.querySelectorAll('.game-header button,.game-dock button,.board-camera button')].map(e=>{const r=e.getBoundingClientRect();return{name:e.getAttribute('aria-label')||e.textContent.trim(),width:r.width,height:r.height,x:r.x,y:r.y};}).filter(r=>r.width&&r.height)};
   })});
  }
  if(!baseline && !artOnly)for(const screen of measurements.screens){
   assert.equal(screen.scrollWidth,screen.width,'No horizontal overflow '+screen.phase+' '+screen.width);
   assert(screen.board.width>0&&screen.board.height>0);
   for(const control of screen.controls){assert(control.width>=43.9&&control.height>=43.9,'44px control '+JSON.stringify(control));assert(control.y>=-.1&&control.y+control.height<=screen.height+.1,'Control stays in viewport '+control.name);}
  }
  if(!baseline && !artOnly){
   measurements.references=[];
   for(const [width,height] of dimensions)for(const phase of ['fork','placement']){
    await page.setViewportSize({width,height});await page.goto('file://'+path.join(project,'docs/design/U01/index.html')+'?phase='+phase);await page.locator('#board-canvas').waitFor();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(60);
    await page.screenshot({path:path.join(destination,`reference-${phase}-${width}.png`)});
    measurements.references.push({phase,width,height,...await page.evaluate(()=>{
     const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
     return{header:box('.site-header'),roster:box('.players'),board:box('.board-surface'),tools:box('.action'),scrollWidth:document.documentElement.scrollWidth};
    })});
   }
  }
  measurements.assets=Object.fromEntries(['public/index.html','public/app.js','public/styles.css','public/game/data.js','public/game/maps.js','public/game/engine.js','public/game/ai.js','public/game/ai-hard.js'].map(file=>{const bytes=fs.readFileSync(path.join(root,file));return[file,{sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length}];}));
  if(!baseline){
   const art=require('../../public/art/manifest.json');const cards=art.assets.filter(x=>x.kind!=='ui').map(x=>`<article><div class="sizes"><img width="24" height="24" src="${url+x.src}"><img width="48" height="48" src="${url+x.src}"><img width="112" height="112" src="${url+x.src}"></div><b>${x.name}</b><small>${x.kind}/${x.id}</small></article>`).join('');
   await page.setViewportSize({width:1280,height:1000});await page.setContent(`<style>body{margin:0;padding:28px;background:#f7f2e7;color:#294537;font:15px sans-serif}h1{margin:0 0 6px}p{margin:0 0 24px}main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}article{background:#fcf9f1;border:1px solid #c9c5b4;padding:14px}.sizes{display:flex;align-items:end;gap:12px;min-height:120px}b,small{display:block}small{opacity:.65;margin-top:6px}</style><h1>Garden Gauntlet · Original botanical art</h1><p>20 plants · 8 items · 4 bot portraits · 24 / 48 / 112 px</p><main>${cards}</main>`);
   await page.waitForFunction(()=>Array.from(document.images).every(x=>x.complete&&x.naturalWidth>0));await page.screenshot({path:path.join(project,'docs/design/U08/contact-sheet.png'),fullPage:true});
   await page.addStyleTag({content:'main{filter:grayscale(1)}'});await page.screenshot({path:path.join(project,'docs/design/U08/contact-sheet-grayscale.png'),fullPage:true});
  }
  assert.deepEqual(pageErrors,[]);assert.deepEqual(errors,[]);measurements.errors=pageErrors;
  fs.writeFileSync(path.join(project,'docs/design/U07',`${label}-measurements.json`),JSON.stringify(measurements,null,2)+'\n');console.log(JSON.stringify({source:label,screens:measurements.screens.length,errors:pageErrors}));
 }finally{await browser?.close();fixture.kill('SIGTERM');}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
