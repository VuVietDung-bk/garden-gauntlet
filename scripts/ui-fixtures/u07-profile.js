// Alternating warm render probes. TaskDuration is CPU time, not user-visible turn latency.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {createHash}=require('node:crypto');const os=require('node:os');const {gzipSync}=require('node:zlib');
const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
const project=path.resolve(__dirname,'../..');
async function main(){
 const roots={before:require('./u07-baseline')(),after:project};const fixtures={},errors=[];let browser;
 try{
  for(const [label,root] of Object.entries(roots)){
   const process=spawn(global.process.execPath,['scripts/ui-fixtures/serve.js'],{cwd:root,env:{...global.process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0'},stdio:['ignore','pipe','pipe']});
   fixtures[label]={process};process.stderr.on('data',x=>errors.push(x.toString()));
   fixtures[label].url=await Promise.race([once(process.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),once(process,'exit').then(([c])=>{throw Error('Fixture stopped '+c);})]);
  }
  browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});
  const runs=[];
  for(let repeat=0;repeat<3;repeat++)for(const label of (repeat%2?['after','before']:['before','after'])){
   const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});const states=[],intents=[];
   page.on('pageerror',e=>errors.push(e.message));page.on('websocket',ws=>{ws.on('framereceived',({payload})=>{const m=JSON.parse(payload);if(m.game)states.push(m.game);});ws.on('framesent',({payload})=>{const m=JSON.parse(payload);if(m.t==='intent')intents.push(m);});});
   const started=Date.now();await page.goto(fixtures[label].url+'/_ui/large-dense/seat-0');await page.locator('.game').waitFor();await page.evaluate(()=>document.fonts.ready);
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('.art img')).every(i=>i.complete&&i.naturalWidth>0));assert.equal(await page.locator('.fortress').count(),80);
   const loadedMs=Date.now()-started,beforeState=JSON.stringify(states.at(-1));
   const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');
   async function metrics(){return Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));}
   async function measure(run){const a=await metrics(),time=Date.now();await run();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const b=await metrics();return{taskMs:(b.TaskDuration-a.TaskDuration)*1000,scriptMs:(b.ScriptDuration-a.ScriptDuration)*1000,layoutMs:(b.LayoutDuration-a.LayoutDuration)*1000,wallMs:Date.now()-time};}
   const box=await page.locator('.board-viewport').boundingBox();
   const pan=await measure(async()=>{await page.mouse.move(box.x+box.width*.45,box.y+40);await page.mouse.down();await page.mouse.move(box.x+box.width*.45-120,box.y+100,{steps:14});await page.mouse.up();});
   const zoom=await measure(async()=>{await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);await page.mouse.wheel(0,-160);});
   const panel=await measure(async()=>{await page.locator('.tab[data-tool="items"]').click();});
   assert.deepEqual(intents,[]);assert.equal(JSON.stringify(states.at(-1)),beforeState);
   const geometry=await page.evaluate(()=>{const a=document.querySelector('.board-viewport').getBoundingClientRect(),d=document.querySelector('.game-dock').getBoundingClientRect();return{board:{width:a.width,height:a.height},dock:{width:d.width,height:d.height},scrollWidth:document.documentElement.scrollWidth};});
   const artResources=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname.startsWith('/art/')).map(e=>({path:new URL(e.name).pathname,transferBytes:e.transferSize,encodedBytes:e.encodedBodySize,decodedBytes:e.decodedBodySize,durationMs:e.duration})));
   runs.push({label,repeat,loadedMs,pan,zoom,panel,geometry,artResources,gameplayUnchanged:true});await page.close();
  }
  const assets=Object.fromEntries(['public/index.html','public/app.js','public/styles.css','public/game/appearance.js','public/art/manifest.json',...require('../../public/art/manifest.json').assets.map(a=>'public'+a.src)].map(file=>{const bytes=fs.readFileSync(path.join(project,file));return[file,{bytes:bytes.length,gzipBytes:gzipSync(bytes).length,sha256:createHash('sha256').update(bytes).digest('hex')}];}));
  assert.deepEqual(errors,[]);const report={runtime:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0].model},browser:browser.version(),map:'Large',plants:80,viewport:[1440,900],runs,assets,errors,scope:'Three alternating warm pan/zoom/panel probes per UI. CPU TaskDuration is not full bot-turn latency. Gzip counts are diagnostic sizes, not actual Content-Encoding. No real Android/iOS measurement.'};
  fs.writeFileSync('docs/design/U07/large-profile.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({runs:runs.length,errors,artRawBytes:Object.entries(assets).filter(([p])=>p.endsWith('.svg')).reduce((n,[,v])=>n+v.bytes,0)}));
 }finally{await browser?.close();for(const fixture of Object.values(fixtures))fixture.process.kill('SIGTERM');}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
