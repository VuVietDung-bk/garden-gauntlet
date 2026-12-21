const artifact=require('./artifact');
// Actual Chrome tab zoom through a disposable local extension; no emulated CSS zoom.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
async function main(){
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'gg-u07-zoom-')),ext=path.join(temporary,'extension');fs.mkdirSync(ext);
 fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify({manifest_version:3,name:'Local Garden zoom check',version:'1.0',permissions:['tabs'],host_permissions:['http://127.0.0.1/*'],background:{service_worker:'worker.js'}}));
 fs.writeFileSync(path.join(ext,'worker.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
 const fixture=spawn(process.execPath,['scripts/ui-fixtures/serve.js','--u07'],{env:{...process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0'},stdio:['ignore','pipe','pipe']});let context;
 try{
  const url=await once(fixture.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);assert(url);
  context=await chromium.launchPersistentContext(path.join(temporary,'profile'),{headless:true,viewport:null,reducedMotion:'reduce',ignoreDefaultArgs:['--disable-extensions'],args:['--window-size=1440,900','--disable-extensions-except='+ext,'--load-extension='+ext],executablePath:process.env.GG_CHROMIUM});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const page=context.pages()[0]||await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'/_ui/u07-fork/seat-0');await page.locator('.game').waitFor();await page.evaluate(()=>document.fonts.ready);
  const lower=page.getByRole('button',{name:/Lower lane/});await lower.focus();await page.keyboard.press('Enter');assert.equal(await lower.getAttribute('aria-pressed'),'true');
  const read=()=>page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollWidth:document.documentElement.scrollWidth,board:document.querySelector('.board-viewport').getBoundingClientRect().toJSON(),primary:document.querySelector('.selection-actions .btn-primary').getBoundingClientRect().toJSON()}));
  const before=await read();const tabs=await worker.evaluate(()=>new Promise(r=>chrome.tabs.query({},r)));const tab=tabs.find(t=>t.url?.startsWith(url));assert(tab);
  async function zoom(factor){return worker.evaluate(([id,factor])=>new Promise((resolve,reject)=>chrome.tabs.setZoom(id,factor,()=>chrome.runtime.lastError?reject(Error(chrome.runtime.lastError.message)):chrome.tabs.getZoom(id,resolve))),[tab.id,factor]);}
  assert.equal(await zoom(2),2);await page.waitForFunction(width=>Math.abs(innerWidth*2-width)<3,before.width);
  const at200=await read();assert.equal(at200.scrollWidth,at200.width);assert.equal(await lower.getAttribute('aria-pressed'),'true');assert(at200.primary.height>=43.9);assert(at200.primary.y>=0&&at200.primary.bottom<=at200.height+.1);
  // Older Playwright clips a real tab-zoom screenshot using its original DPR.
  // Capture the full compositor surface directly, retaining the actual 200% view.
  const cdp=await context.newCDPSession(page);
  const zoomImage=Buffer.from((await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false})).data,'base64');
  fs.writeFileSync(artifact('docs/design/U07/references/zoom-200.png'),zoomImage);
  assert.equal(await zoom(1),1);await page.waitForFunction(width=>innerWidth===width,before.width);assert.equal(await lower.getAttribute('aria-pressed'),'true');
  // Arrow/Home/End navigation changes branch selection without submitting an intent.
  await lower.focus();await page.keyboard.press('Home');assert.equal(await page.getByRole('button',{name:/Upper lane/}).getAttribute('aria-pressed'),'true');await page.keyboard.press('End');assert.equal(await lower.getAttribute('aria-pressed'),'true');
  const almanac=page.getByRole('button',{name:'Almanac',exact:true});await almanac.focus();await page.keyboard.press('Enter');await page.locator('dialog[open]').waitFor();
  const controls=page.locator('dialog[open] button');await controls.last().focus();await page.keyboard.press('Tab');assert(await controls.first().evaluate(e=>e===document.activeElement));await page.keyboard.press('Shift+Tab');assert(await controls.last().evaluate(e=>e===document.activeElement));await page.keyboard.press('Escape');await page.locator('dialog[open]').waitFor({state:'hidden'});assert(await almanac.evaluate(e=>e===document.activeElement));
  const motion=await page.locator('.fortress').first().evaluate(e=>({animation:getComputedStyle(e).animationName,transition:getComputedStyle(e).transitionDuration}));assert.equal(motion.animation,'none');
  await page.locator('.branch-choice').first().focus();const focus=await page.locator('.branch-choice').first().evaluate(e=>({outline:getComputedStyle(e).outlineStyle,color:getComputedStyle(e).outlineColor}));assert.notEqual(focus.outline,'none');assert.deepEqual(errors,[]);
  const browserVersion=await (await context.newCDPSession(page)).send('Browser.getVersion');
  const fonts=await page.evaluate(()=>[...document.fonts].map(f=>({family:f.family,status:f.status})));for(const family of ['Source Sans 3','Bricolage Grotesque'])assert(fonts.some(f=>f.family.includes(family)&&f.status==='loaded'),family);
  const source=Object.fromEntries(['public/app.js','public/styles.css','public/index.html','shared/appearance.js'].map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  const report={passed:true,browser:browserVersion.product,fonts,source,actualTabZoomFactors:[1,2,1],before,at200,screenshotPixels:[zoomImage.readUInt32BE(16),zoomImage.readUInt32BE(20)],keyboardBranchAndSelectionPreserved:true,dialogTabWrapAndEscapeRestore:true,reducedMotion:motion,focus,errors,scope:'Real chrome.tabs.setZoom in a disposable extension/profile, not device scale or CSS zoom. No external account or production state.'};
  fs.writeFileSync(artifact('docs/design/U07/accessibility.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:true,before:[before.width,before.height],at200:[at200.width,at200.height],dpr:[before.dpr,at200.dpr]}));
 }finally{await context?.close();fixture.kill('SIGTERM');fs.rmSync(temporary,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
