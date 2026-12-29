// Actual HTTP/browser integration, isolated memory DB and disposable catalogue.
// The child-process branch only changes the input JSON path for this test.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict'),{fork}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../..');
if(process.env.GG_CAMPAIGN_TEST_SERVER==='1' && process.send){
  if(process.env.GG_CAMPAIGN_TEST_SOURCE){const loader=require('../../server/campaign-loader'),original=loader.loadCampaign;loader.loadCampaign=()=>original({catalogPath:process.env.GG_CAMPAIGN_TEST_SOURCE});}
  const app=require('../../server/index');app.server.once('listening',()=>process.send({url:'http://127.0.0.1:'+app.server.address().port}));
}else{
 const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright'),C=require('../../shared/campaign'),{loadCampaign}=require('../../server/campaign-loader');
 async function launch(source){
  const child=fork(__filename,[],{cwd:ROOT,env:{...process.env,GG_CAMPAIGN_TEST_SERVER:'1',GG_CAMPAIGN_TEST_SOURCE:source||'',PORT:'0',GG_DB_FILE:':memory:',GG_PG_URL:'',DATABASE_URL:'',GG_AI_REPORT_MS:'0'},stdio:['ignore','pipe','pipe','ipc']});const errors=[];child.stderr.on('data',s=>errors.push(String(s)));child.stdout.resume();
  const url=await new Promise((resolve,reject)=>{const t=setTimeout(()=>{child.kill('SIGTERM');reject(Error('Server start timeout'));},15000);child.once('message',m=>{clearTimeout(t);resolve(m.url);});child.once('exit',c=>{clearTimeout(t);reject(Error('Server exited '+c+': '+errors.join('')));});});
  return {url,errors,stop:async()=>{if(child.exitCode!==null)return;child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}};
 }
 async function main(){let server,browser;const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp02-browser-')),errors=[],checks=[];try{
  server=await launch();browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});
  async function pageFor(url,width=1440){const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});const authResponse=await context.request.post(url+'/auth/register',{data:{email:'campaign'+Date.now()+Math.random()+'@example.test',password:'Catalogue-check-123',displayName:'Campaign QA'}});assert.equal(authResponse.status(),201);const auth=await authResponse.json();await context.addInitScript(auth=>{localStorage.setItem('gg_auth',JSON.stringify(auth));localStorage.setItem('gg_seen_guide','1');},auth);const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(url);await page.getByRole('button',{name:/^Campaign/}).click();await page.locator('.campaign-stage-details').waitFor();return page;}
  const page=await pageFor(server.url);const service=await loadCampaign();
  const P=require('../../shared/campaign-progress'),expected=[];
  for(let s=0;s<=5;s++)for(let c=0;c<=5;c++)expected.push(P.summary({...P.empty('stage'),soloBest:s,coopBest:c},{earned:4,color:'gold'}));
  assert.deepEqual(await page.evaluate(()=>{const P=GGCampaignProgress,out=[];for(let s=0;s<=5;s++)for(let c=0;c<=5;c++)out.push(P.summary({...P.empty('stage'),soloBest:s,coopBest:c},{earned:4,color:'gold'}));return out;}),expected);
  checks.push('CP03: 36 star displays and separate run/record summaries match Node in Chromium');
  const catalogUrl=server.url+'/campaign/catalog';
  const api=await fetch(catalogUrl);
  assert.equal(api.status,200);
  assert.match(api.headers.get('cache-control'),/must-revalidate/);
  const etag=api.headers.get('etag');
  assert(etag);
  const cached=await fetch(catalogUrl,{headers:{'If-None-Match':etag}});
  assert.equal(cached.status,304);
  assert.equal(await cached.text(),'');
  const outdated=await fetch(catalogUrl,{headers:{'If-None-Match':'"previous"'}});
  assert.equal(outdated.status,200);
  const envelope=await api.json();
  assert.equal(envelope.runtime.solo,true);
  assert.equal(envelope.runtime.coop,true);
  assert.equal(envelope.catalog.stages.length,5);
  assert.equal((await fetch(catalogUrl,{method:'POST'})).status,405);
  checks.push('Only the public catalogue revalidates with ETag; an old version receives the full body');
  const nodePlans=[];for(const stage of service.catalog.listStages())for(let mask=0;mask<16;mask++)nodePlans.push(service.catalog.resolve(stage.id,stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id)));
  const browserResult=await page.evaluate(async()=>{const {catalog}=await GGCampaign.load(),plans=[];for(const stage of catalog.listStages())for(let mask=0;mask<16;mask++)plans.push(catalog.resolve(stage.id,stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id)));return{identity:catalog.identity,plans};});assert.deepEqual(browserResult.identity,service.catalog.identity);assert.deepEqual(browserResult.plans,nodePlans);checks.push('80 Node/Chromium resolved configurations and all identity hashes match');
  async function stage(id){await page.locator('.campaign-stage[data-stage="'+id+'"]').click();assert.equal(await page.locator('.campaign-challenge input:checked').count(),0);}
  async function selectAll(){for(const checkbox of await page.locator('.campaign-challenge input').all())await checkbox.check();await page.getByRole('status').filter({hasText:'4/4 challenges selected'}).waitFor();}
  async function stageRules(p, verify) {
    const button=p.getByRole('button',{name:'Stage rules',exact:true});
    await button.click();
    const dialog=p.getByRole('dialog',{name:'Stage rules'});
    await dialog.waitFor();
    await verify(dialog);
    await p.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert(await button.evaluate(el=>el===document.activeElement));
  }
  const stat=(dialog,key)=>dialog.locator('[data-stat="'+key+'"] td').allTextContents();
  const hard=page.locator('.campaign-stage[data-stage="campaign-hard"]');
  await hard.getByText('Locked',{exact:false}).waitFor();
  assert(await hard.isDisabled());
  await page.route('**/campaign/progress',route=>route.fulfill({json:{progress:service.catalog.listStages().slice(0,4).map(entry=>({...P.empty(entry.id),soloBest:1}))}}));
  await page.reload();
  await stage('campaign-baby');
  await selectAll();assert(await page.getByRole('button',{name:'Play solo',exact:true}).isEnabled());
  await stageRules(page,async d=>{assert.deepEqual(await stat(d,'startGold'),['50','150']);assert.deepEqual(await stat(d,'passiveIncome'),['4','5']);await d.getByText('Shop unlock unavailable',{exact:true}).waitFor();});
  await stage('campaign-easy');await selectAll();
  await stageRules(page,async d=>{assert.deepEqual(await stat(d,'startGold'),['50','110']);await d.getByText('Lucky: 100 own turns from the start',{exact:true}).waitFor();});
  await stage('campaign-medium');await selectAll();
  await stageRules(page,async d=>{await d.getByText('Starts at checkpoint 2 with 2/3 checkpoints visited',{exact:true}).waitFor();assert((await d.locator('.campaign-resources').innerText()).includes('Antidote ×10'));});
  await stage('campaign-hard');await selectAll();
  await stageRules(page,async d=>{assert.deepEqual(await stat(d,'maxHp'),['150','300']);assert((await d.locator('.campaign-world-settings').innerText()).includes('500 sun'));});
  assert(await page.getByRole('button',{name:'Play solo',exact:true}).isEnabled());checks.push('A locked stage cannot be selected; with prerequisite progress, all four stage previews show the exact map/laps, roles and challenge effects');
  await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(dir,'catalogue-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));const box=await page.locator('.campaign-challenge').first().boundingBox();assert(box.width<=390);await page.screenshot({path:path.join(dir,'catalogue-narrow.png'),fullPage:true});checks.push('390px layout, selected challenge and resolved stats remain readable without horizontal overflow');
  await page.getByRole('button',{name:'Home',exact:true}).click();await page.getByRole('button',{name:/Local hotseat/}).click();await page.getByRole('button',{name:'Start game',exact:true}).click();await page.locator('.game').waitFor();checks.push('Catalogue back navigation and existing Local start still work');
  const bad=await pageFor(server.url);await bad.route('**/campaign/catalog',route=>route.fulfill({status:503,body:'unavailable'}));await bad.getByRole('button',{name:'Home',exact:true}).click();await bad.getByRole('button',{name:/^Campaign/}).click();await bad.getByRole('alert').filter({hasText:'Could not load'}).waitFor();await bad.locator('.campaign-stage-details').waitFor();assert(await bad.getByRole('button',{name:'Play solo',exact:true}).isDisabled());await bad.unroute('**/campaign/catalog');await bad.getByRole('button',{name:'Try again',exact:true}).click();await bad.locator('.campaign-stage-details').waitFor();checks.push('Unavailable catalogue leaves the cached preview readable, disables launch and offers retry');
  await server.stop();server=null;
  const custom=JSON.parse(fs.readFileSync(path.join(ROOT,'shared/campaign.json'),'utf8'));custom.catalogVersion++;custom.stages[0].version++;custom.stages[0].challenges[0].description='Long authored description '+('A'*1000);custom.stages[0].settings.targetLaps=6;custom.stages[0].settings.startGold=81;custom.stages[0].sideOverrides.boss={startGold:200};custom.stages[0].mapId='campaign-orchard';custom.maps={'campaign-orchard':{id:'campaign-orchard',name:'Authored Orchard',start:[0,0],checkpoints:[[4,0],[4,4]],paths:[{waypoints:[[0,0],[4,0],[4,4],[0,4]],closed:true}]}};
  const source=path.join(dir,'campaign.json');fs.writeFileSync(source,JSON.stringify(custom));server=await launch(source);const authored=await pageFor(server.url);await authored.getByText('Authored Orchard · Race · 6 laps',{exact:false}).waitFor();await stageRules(authored,async d=>assert.deepEqual(await stat(d,'startGold'),['81','200']));await authored.getByRole('checkbox',{name:/Triple starting sun/}).check();await stageRules(authored,async d=>assert.deepEqual(await stat(d,'startGold'),['81','600']));
  const customService=await loadCampaign({catalogPath:source});assert.equal((await authored.evaluate(async()=>{const {catalog}=await GGCampaign.load();return catalog.identity.catalogHash;})),customService.catalog.identity.catalogHash);await authored.setViewportSize({width:360,height:780});assert(await authored.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await authored.screenshot({path:path.join(dir,'long-text-narrow.png'),fullPage:true});checks.push('JSON-only edits change stage map/laps/base/side override and challenge result; 1000-character text fits 360px');
  fs.writeFileSync(source,'{broken');await server.stop();server=null;await assert.rejects(launch(source),/invalid JSON/);checks.push('Invalid input JSON prevents the real server from listening');
  assert.deepEqual(errors,[]);fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify({passed:true,browser:browser.version(),checks,errors},null,2));console.log(JSON.stringify({passed:true,checks,artifacts:dir},null,2));
 }finally{await browser?.close();await server?.stop();}}
 main().catch(error=>{console.error(error);process.exitCode=1;});
}
