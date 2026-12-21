const artifact=require('./artifact');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
const E=require('../../shared/engine');
const manifest=require('../../public/art/manifest.json');
async function main(){
 const fixture=spawn(process.execPath,['scripts/ui-fixtures/serve.js','--u07'],{env:{...process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0'},stdio:['ignore','pipe','inherit']});let browser;
 try{
  const url=await once(fixture.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);assert(url);
  browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const states=[],intents=[],errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('websocket',ws=>{ws.on('framereceived',({payload})=>{const m=JSON.parse(payload);if(m.game)states.push(m.game);});ws.on('framesent',({payload})=>{const m=JSON.parse(payload);if(m.t==='intent')intents.push(m);});});
  await page.goto(url+'/_ui/u07-placement/seat-0');await page.locator('.game').waitFor();
  const loaded=await page.evaluate(async assets=>Promise.all(assets.map(asset=>new Promise((resolve,reject)=>{
   const image=new Image();image.onload=()=>{try{const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;const context=canvas.getContext('2d');context.drawImage(image,0,0,128,128);const alpha=[[0,0],[127,0],[0,127],[127,127]].map(([x,y])=>context.getImageData(x,y,1,1).data[3]);resolve({id:asset.kind+'/'+asset.id,width:image.naturalWidth,height:image.naturalHeight,cornerAlpha:alpha});}catch(e){reject(e);}};image.onerror=()=>reject(Error(asset.src));image.src=asset.src;
  }))),manifest.assets);
  for(const image of loaded){assert.equal(image.width,128);assert.equal(image.height,128);assert(image.cornerAlpha.every(a=>a===0),image.id+' transparent corners');}
  await page.locator('.fort-btn').filter({has:page.getByText('Peashooter',{exact:true})}).click();await page.getByRole('combobox',{name:'Plot',exact:true}).selectOption('p105');await page.getByRole('button',{name:'Choose plot',exact:true}).click();
  const state=states.at(-1),plot=state.map.plots.find(p=>p.id==='p105'),directions=[];
  for(const [facing,name,rotation] of [['N','North','rotate(-90deg)'],['E','East',''],['S','South','rotate(90deg)'],['W','West','rotate(180deg)']]){
   await page.getByRole('button',{name,exact:true}).click();assert.equal(await page.locator('.plant-preview [data-art="plants/pea"] img').evaluate(e=>e.style.transform),rotation);
   const coverage=await page.locator('[data-coverage]').evaluateAll(x=>x.map(e=>e.dataset.coverage));assert.deepEqual(coverage,E.previewCoverage(state,plot,'pea',facing,state.current));
   await page.locator('.plant-preview').screenshot({path:artifact('docs/design/U08/facing-'+facing+'.png')});directions.push({facing,rotation,coverage});
  }
  const upright=await page.locator('.cd-badge,.facing-arrow').evaluateAll(x=>x.every(e=>getComputedStyle(e).transform==='none'));assert(upright);assert.deepEqual(intents,[]);assert.deepEqual(errors,[]);
  const assets=Object.fromEntries(manifest.assets.map(a=>{const bytes=fs.readFileSync('public'+a.src);assert.equal(bytes.length,a.bytes);return[a.kind+'/'+a.id,{bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}];}));
  const report={passed:true,browser:browser.version(),loaded,directions,badgesStayUpright:upright,previewDoesNotSendIntents:true,assets,errors};fs.writeFileSync(artifact('docs/design/U08/asset-checks.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:true,svgImages:loaded.length,directions:directions.length}));
 }finally{await browser?.close();fixture.kill('SIGTERM');}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
