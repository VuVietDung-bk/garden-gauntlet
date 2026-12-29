const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {launch}=require('./test-harness'),{chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
async function main(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp05-browser-'));let server,browser;const errors=[],checks=[];
 try{
  server=await launch({GG_DB_FILE:path.join(dir,'db.json'),GG_AI_MS:'10',GG_STEP_MS:'10'});
  browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce',acceptDownloads:true});
  const response=await context.request.post(server.url+'/auth/register',{data:{email:'browser@example.test',password:'Campaign-123',displayName:'Browser Runner'}});assert.equal(response.status(),201);const auth=await response.json();
  await context.addInitScript(a=>{localStorage.setItem('gg_auth',JSON.stringify(a));localStorage.setItem('gg_seen_guide','1');},auth);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(server.url);await page.getByRole('button',{name:/^Campaign/}).click();await page.locator('.campaign-stage-details').waitFor();
  assert(await page.getByRole('button',{name:'Play solo',exact:true}).isEnabled());
  await page.getByRole('button',{name:'Play solo',exact:true}).click();await page.locator('.game').waitFor();
  const session=await page.evaluate(()=>JSON.parse(localStorage.gg_session));assert.equal(session.mode,'campaign');
  const before=await server.call('state',{code:session.code});assert.equal(before.game.targetLaps,5);assert.equal(before.game.players[0].gold,55);assert.equal(before.game.players[1].aiLevel,'baby');
  await page.screenshot({path:path.join(dir,'solo-desktop.png')});checks.push('Home → Campaign → solo starts actual Baby/Tiny/5-lap server game');
  await page.reload();await page.locator('.game').waitFor();
  const resumed=await server.call('state',{code:session.code});assert.deepEqual(resumed.game,before.game);assert.equal(resumed.campaign.plan.attemptId,session.attemptId);checks.push('Browser refresh/resume preserves exact attempt, resources and RNG');
  await server.call('fail-result',{fail:true});await server.call('near-win',{code:session.code});await page.getByRole('button',{name:'Move 1',exact:true}).click();
  await page.getByRole('button',{name:'Retry save',exact:true}).waitFor();assert.equal(await page.getByText('Result saved.',{exact:true}).count(),0);assert(await page.getByRole('button',{name:'Restart stage',exact:true}).isDisabled());
  checks.push('Injected DB outage shows pending/retry; no saved claim or restart before commit');
  await server.call('fail-result',{fail:false});await page.getByRole('button',{name:'Retry save',exact:true}).click();await page.getByText('Result saved.',{exact:true}).waitFor();await page.getByText('This run: 1 blue star',{exact:true}).waitFor();
  assert((await page.locator('.campaign-award').innerText()).includes('Record: 1 blue, 0 gold, 4 empty'));
  const overview=await context.request.get(server.url+'/campaign/progress',{headers:{Authorization:'Bearer '+auth.accessToken}});assert.equal((await overview.json()).progress[0].soloBest,1);checks.push('Committed receipt displays separate this-run/record values, persisted for authenticated account');
  const downloadEvent=page.waitForEvent('download');await page.getByRole('button',{name:'Download match JSON',exact:true}).click();const download=await downloadEvent;const data=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(data.finalState.winner,0);assert.equal(data.metadata.campaign.attemptId,session.attemptId);checks.push('Download uses server replay with Campaign provenance');
  await page.screenshot({path:path.join(dir,'saved-result.png')});
  await page.getByRole('button',{name:'Restart stage',exact:true}).click();await page.getByRole('button',{name:/^Roll$/}).waitFor();
  const restarted=await page.evaluate(()=>JSON.parse(localStorage.gg_session));assert.notEqual(restarted.attemptId,session.attemptId);const fresh=await server.call('state',{code:restarted.code});assert.equal(fresh.game.players[0].gold,55);assert.equal(fresh.game.targetLaps,5);checks.push('Restart creates a fresh attempt/initial economy; reconnect does not');
  await server.call('near-win',{code:restarted.code,player:1});await page.getByText('This run: no stars',{exact:true}).waitFor();assert((await page.locator('.campaign-award').innerText()).includes('Record: 1 blue, 0 gold, 4 empty'));checks.push('Boss win earns zero and preserves prior best');
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(dir,'result-narrow.png'),fullPage:true});
  await page.getByRole('button',{name:'Restart stage',exact:true}).click();await page.getByRole('button',{name:/^Roll$/}).waitFor();
  const interrupted=await page.evaluate(()=>JSON.parse(localStorage.gg_session));await server.call('fail-policy');await server.call('near-win',{code:interrupted.code,player:1});
  await page.getByRole('heading',{name:'Stage interrupted',exact:true}).waitFor();await page.getByText('The boss could not continue with its selected policy. This run cannot award stars.',{exact:true}).waitFor();await page.getByText('Result saved.',{exact:true}).waitFor();assert((await page.locator('.campaign-award').innerText()).includes('Record: 1 blue, 0 gold, 4 empty'));
  const interruptedDownloadEvent=page.waitForEvent('download');await page.getByRole('button',{name:'Download match JSON',exact:true}).click();const interruptedDownload=await interruptedDownloadEvent,interruptedJson=JSON.parse(fs.readFileSync(await interruptedDownload.path(),'utf8'));assert.equal(interruptedJson.metadata.campaignResult.outcome,'interrupted');assert.equal(interruptedJson.metadata.campaignResult.earned,0);await page.screenshot({path:path.join(dir,'interrupted.png'),fullPage:true});checks.push('Policy failure interrupts with an explicit reason and zero award; prior record remains');
  await page.getByRole('button',{name:'Back to stages',exact:true}).click();await page.locator('.campaign-stage-details').waitFor();await page.locator('.campaign-stage[aria-pressed=true]').getByRole('img',{name:'1 Solo blue stars, 0 Co-op gold stars, 4 Not earned'}).waitFor();
  await page.locator('[data-stage="campaign-easy"]').first().click();assert(await page.getByRole('button',{name:'Play solo',exact:true}).isEnabled());checks.push('Catalog refresh shows saved record and unlocks next stage; narrow result readable');
  assert.deepEqual(errors,[]);const report={passed:true,checks,errors,artifacts:dir};fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser?.close();await server?.stop();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
