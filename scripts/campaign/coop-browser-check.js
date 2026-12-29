// CP06–08 integration: three independent Chromium accounts, actual public UI
// and WS runtime. Labelled final-position fixtures accelerate only award checks.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {launch}=require('./test-harness'),Replay=require('../../shared/replay'),{chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
async function main(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-campaign-coop-browser-')),checks=[],errors=[];let server,browser;
 try{
  server=await launch({GG_AI_MS:'80',GG_STEP_MS:'30',GG_CAMPAIGN_TIMING:'true'});browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});
  const contexts=[],pages=[],auths=[];
  for(let i=0;i<3;i++){
   const ctx=await browser.newContext({viewport:{width:i===2?390:1440,height:900},reducedMotion:'reduce',acceptDownloads:true});contexts.push(ctx);
   const response=await ctx.request.post(server.url+'/auth/register',{data:{email:'team'+i+'@example.test',password:'Campaign-123',displayName:['Host Fern','Friend Moss','Friend Willow'][i]}});assert.equal(response.status(),201);const auth=await response.json();auths.push(auth);
   await ctx.addInitScript(({a,loggedIn})=>{if(loggedIn)localStorage.setItem('gg_auth',JSON.stringify(a));localStorage.setItem('gg_seen_guide','1');},{a:auth,loggedIn:i!==1});
   const page=await ctx.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));pages.push(page);
  }
  const [a,b,c]=pages;
  await a.goto(server.url+'/?perf=1');await a.getByRole('button',{name:/^Campaign/}).click();await a.locator('.campaign-stage-details').waitFor();
  assert(await a.getByRole('button',{name:'Play solo',exact:true}).evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
  assert.equal(await a.locator('.campaign-stages button').count(),5);await a.locator('.campaign-challenge input').first().check();await a.getByRole('button',{name:'Play solo',exact:true}).click();await a.locator('.game').waitFor();
  let session=await a.evaluate(()=>JSON.parse(localStorage.gg_session));await server.call('near-win',{code:session.code});await a.getByRole('button',{name:'Move 1',exact:true}).click();await a.getByText('This run: 2 blue stars',{exact:true}).waitFor();await a.getByText('Result saved.',{exact:true}).waitFor();
  await a.getByRole('button',{name:'Change challenges',exact:true}).click();await a.locator('.campaign-stage-details').waitFor();await a.waitForFunction(()=>document.activeElement?.matches('.campaign-stage-details .campaign-challenge input'));
  assert.equal(await a.locator('.campaign-stage[aria-pressed=true] .campaign-star.blue').count(),2);checks.push('Solo with one challenge earns two blue stars; Change challenges returns focus to the selector');
  // Three selected challenges omit the -1 movement rule so the final Move 1
  // fixture still means one real engine step. Scope and income are visible.
  for(const i of [0,2,3])await a.locator('.campaign-challenge input').nth(i).check();await a.getByRole('button',{name:'Invite friends',exact:true}).click();await a.locator('.campaign-lobby').waitFor();
  session=await a.evaluate(()=>JSON.parse(localStorage.gg_session));const code=session.code,link=server.url+'/?campaign='+code;
  await b.goto(link);await b.getByLabel('Email',{exact:true}).fill('team1@example.test');await b.getByLabel('Password',{exact:true}).fill('Campaign-123');await b.locator('form button[type=submit]').click();await b.locator('.campaign-lobby').waitFor();
  await c.goto(server.url);await c.getByRole('button',{name:/^Campaign/}).click();await c.getByRole('textbox',{name:'Campaign room code'}).fill(code);await c.getByRole('button',{name:'Join group',exact:true}).click();await c.locator('.campaign-lobby').waitFor();
  for(const page of pages)await page.waitForFunction(()=>document.querySelectorAll('.campaign-member').length===4);
  assert.equal(await b.getByRole('button',{name:'Edit stage and challenges'}).count(),0);await b.getByRole('button',{name:'Stage rules',exact:true}).click();const rules=b.getByRole('dialog',{name:'Stage rules'});await rules.getByText('Triple starting sun',{exact:true}).waitFor();assert.equal(await rules.locator('input,select').count(),0);await rules.getByRole('button',{name:'Close'}).click();assert.equal(await a.locator('.campaign-lobby input[type=number]').count(),0);assert(await a.getByRole('button',{name:'Start stage',exact:true}).isDisabled());
  assert(await c.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert(await c.getByRole('button',{name:'Ready',exact:true}).isVisible());await c.screenshot({path:path.join(dir,'lobby-narrow.png'),fullPage:true});
  await a.getByRole('button',{name:'Copy invite link',exact:true}).click();await a.getByRole('status').filter({hasText:/Invite link copied|Select the invite/}).waitFor();
  for(const page of pages)await page.getByRole('button',{name:'Ready',exact:true}).click();await a.waitForFunction(()=>Array.from(document.querySelectorAll('.campaign-member small')).filter(e=>e.textContent.startsWith('Ready')).length===3);
  await a.getByRole('button',{name:'Move Friend Moss earlier',exact:true}).click();await a.waitForFunction(()=>Array.from(document.querySelectorAll('.campaign-member small')).filter(e=>e.textContent.startsWith('Not ready')).length===3);assert(await a.getByRole('button',{name:'Start stage',exact:true}).isDisabled());
  for(const page of pages)await page.getByRole('button',{name:'Ready',exact:true}).click();await a.getByRole('button',{name:'Start stage',exact:true}).click();for(const page of pages)await page.locator('.game').waitFor();
  const timing=await a.evaluate(()=>window.ggCampaignTimings);
  const click=timing.find(row=>row.phase==='click'&&row.type==='campaign_start');
  const pending=timing.find(row=>row.phase==='pending.commit'&&row.type==='campaign_start');
  const sent=timing.find(row=>row.phase==='send'&&row.type==='campaign_start');
  assert(click&&pending&&sent&&sent.traceId===pending.traceId);
  assert(pending.ms-click.ms<=100, 'Start pending should commit within 100 ms');
  checks.push({action:'Start acknowledgement',pendingMs:pending.ms-click.ms});

  let snapshot=await server.call('state',{code});assert.equal(snapshot.game.players.length,4);assert.equal(snapshot.game.players[1].aiLevel,'baby');assert.equal(snapshot.game.players[1].gold,150);assert.equal(snapshot.game.players[0].gold,54);assert.equal(snapshot.campaign.plan.selectedChallengeIds.length,3);
  const playerId=uid=>snapshot.campaign.plan.roster.find(p=>p.userId===uid).playerId;
  const hostId=playerId(auths[0].user.id),mossId=playerId(auths[1].user.id),willowId=playerId(auths[2].user.id);assert.equal(mossId,0);assert.equal(hostId,2);assert.equal(willowId,3);
  checks.push('Invite survives the login gate and room code joins a 3-human group; fixed boss, host controls, Ready invalidation and reorder work on desktop/390px');
  const viewerContext=await browser.newContext({viewport:{width:1000,height:800},reducedMotion:'reduce'});const viewerResponse=await viewerContext.request.post(server.url+'/auth/register',{data:{email:'viewer@example.test',password:'Campaign-123',displayName:'Spectator Ivy'}});const viewerAuth=await viewerResponse.json();await viewerContext.addInitScript(auth=>{localStorage.setItem('gg_auth',JSON.stringify(auth));localStorage.setItem('gg_seen_guide','1');},viewerAuth);const viewer=await viewerContext.newPage();viewer.on('pageerror',e=>errors.push(e.message));await viewer.goto(server.url);await viewer.getByRole('button',{name:'Use a room code',exact:true}).click();await viewer.getByPlaceholder('ABCDE').fill(code);await viewer.getByRole('button',{name:'Watch a game',exact:true}).click();await viewer.locator('.game').waitFor();
  // Narrow view, active rules and the after-modifier (+) income agree with Node.
  assert.equal(await b.locator('.players .rival-score[aria-label$="next turn income: 4"]').count(),2);
  assert.equal(await a.locator('.tabbar .tab[data-tool=history]').getAttribute('aria-pressed'),'true');
  await a.locator('.campaign-active-rules summary').click();assert.equal(await a.locator('.campaign-active-rules li').count(),3);await a.locator('.campaign-active-rules summary').click();
  await a.screenshot({path:path.join(dir,'playing-desktop.png')});
  // Current player ends their turn through the existing action UI. A real Baby
  // turn follows, then reaches the host; no policy fixture or AI substitution.
  await b.getByRole('button',{name:/^Roll$/}).click();await b.getByRole('button',{name:/^Move [0-9]+$/}).click();await b.getByRole('button',{name:/^End turn/}).click();const dialog=b.getByRole('dialog');if(await dialog.count())await dialog.getByRole('button',{name:'End turn',exact:true}).click();
  await a.getByRole('button',{name:/^Roll$/}).waitFor();snapshot=await server.call('state',{code});assert.equal(snapshot.game.current,hostId);assert(snapshot.game.campaign.ownedUpkeepTicks[1]>=1);checks.push('Boss takes a real turn against all humans; shared income display/engine and right-hand history remain available');
  const cSession=await c.evaluate(()=>JSON.parse(localStorage.gg_session)),cBefore=snapshot.game.players[willowId];await contexts[2].close();
  for(let n=0;n<100;n++){snapshot=await server.call('state',{code});if(snapshot.game.players[willowId].petrified)break;await new Promise(r=>setTimeout(r,20));}assert(snapshot.game.players[willowId].petrified);await a.getByText(/Petrified · plants active/).waitFor();
  const returning=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});contexts[2]=returning;await returning.addInitScript(({auth,session})=>{localStorage.setItem('gg_auth',JSON.stringify(auth));localStorage.setItem('gg_session',JSON.stringify(session));localStorage.setItem('gg_seen_guide','1');},{auth:auths[2],session:cSession});const cc=await returning.newPage();cc.on('pageerror',e=>errors.push(e.message));pages[2]=cc;await cc.goto(server.url);await cc.locator('.game').waitFor();snapshot=await server.call('state',{code});assert(!snapshot.game.players[willowId].petrified);assert.equal(snapshot.game.players[willowId].hp,cBefore.hp);assert.equal(snapshot.game.current,hostId);checks.push('Closing a teammate tab petrifies only that body; account-bound reconnect preserves HP/items/position and does not steal the current turn');
  // A non-host finishes using real movement. The receipt is account-specific.
  await server.call('near-win',{code,player:willowId});await cc.getByRole('button',{name:'Move 1',exact:true}).click();for(const page of pages)await page.getByText('Result saved.',{exact:true}).waitFor();
  for(const page of pages)await page.getByRole('heading',{name:'Your team wins!',exact:true}).waitFor();
  await viewer.getByRole('heading',{name:'Players win!',exact:true}).waitFor();await viewer.getByText('Stage result saved.',{exact:true}).waitFor();assert.equal(await viewer.getByRole('button',{name:'Restart stage',exact:true}).count(),0);assert.equal(await viewer.getByText('This run: 4 gold stars',{exact:true}).count(),0);const spectatorProgress=await viewerContext.request.get(server.url+'/campaign/progress',{headers:{Authorization:'Bearer '+viewerAuth.accessToken}});assert.deepEqual((await spectatorProgress.json()).progress,[]);checks.push('Spectator sees the finished stage without a personal award, restart control or indefinite saving status');await viewerContext.close();
  const awardA=a.locator('.campaign-award'),awardB=b.locator('.campaign-award');assert((await awardA.innerText()).includes('Record: 2 blue, 2 gold, 1 empty'));assert((await awardB.innerText()).includes('Record: 0 blue, 4 gold, 1 empty'));
  assert.equal(await awardA.locator('.campaign-record-change > div').nth(1).locator('.campaign-star').count(),5);assert.equal(await awardA.getByRole('img',{name:'2 Solo blue stars, 2 Co-op gold stars, 1 Not earned'}).count(),1);
  assert(await b.getByRole('button',{name:'Restart stage',exact:true}).isDisabled());assert(await a.getByRole('button',{name:'Restart stage',exact:true}).isEnabled());
  await a.keyboard.press('Tab');assert(await a.evaluate(()=>!!document.activeElement.closest('dialog[open]')));await a.keyboard.press('Shift+Tab');assert(await a.evaluate(()=>!!document.activeElement.closest('dialog[open]')));
  await a.screenshot({path:path.join(dir,'result-desktop.png')});await cc.screenshot({path:path.join(dir,'result-narrow.png'),fullPage:true});assert(await cc.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const event=a.waitForEvent('download');await a.getByRole('button',{name:'Download match JSON',exact:true}).click();const download=await event,data=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert(data.complete);assert.equal(data.finalState.winner,willowId);let built=data.initialState;for(const e of data.events)built=Replay.applyEvent(built,e);assert.deepEqual(built,data.finalState);assert.equal(data.metadata.campaign.runType,'coop');
  for(const [i,ctx]of contexts.entries()){const res=await ctx.request.get(server.url+'/campaign/progress',{headers:{Authorization:'Bearer '+auths[i].accessToken}});const p=(await res.json()).progress.find(p=>p.stageId==='campaign-baby');assert.equal(p.coopBest,4);assert.equal(p.soloBest,i===0?2:0);}
  checks.push('Non-host win awards all accounts; five accessible star positions show 2 blue + 2 gold + 1 empty versus 4 gold; replay download reconstructs exactly');
  await a.getByRole('button',{name:'Restart stage',exact:true}).click();for(const page of pages)await page.locator('.campaign-lobby').waitFor();assert.equal(await a.getByRole('button',{name:'Ready',exact:true}).count(),1);assert(await a.getByRole('button',{name:'Start stage',exact:true}).isDisabled());checks.push('Group restart creates a fresh lobby and requires everyone to Ready again');
  await b.getByRole('button',{name:'Back to stages',exact:true}).click();await b.locator('.campaign-stage-details').waitFor();
  await a.getByRole('button',{name:'Back to stages',exact:true}).click();await a.locator('.campaign-stage-details').waitFor();for(const checkbox of await a.locator('.campaign-challenge input').all())await checkbox.check();await a.getByRole('button',{name:'Play solo',exact:true}).click();await a.locator('.game').waitFor();const solo=await a.evaluate(()=>JSON.parse(localStorage.gg_session));await server.call('near-win',{code:solo.code,dice:2});await a.getByRole('button',{name:'Move 2',exact:true}).click();await a.getByText('Result saved.',{exact:true}).waitFor();await a.getByText('New personal best. 2 Co-op stars upgraded to Solo blue.',{exact:true}).waitFor();assert.equal(await a.locator('.campaign-record-change > div').nth(1).locator('.campaign-star.blue').count(),5);await a.addStyleTag({content:'.campaign-star{filter:grayscale(1)}'});await a.screenshot({path:path.join(dir,'solo-upgrade-grayscale.png')});checks.push('Solo five-star win upgrades the prior gold slots to blue; star types also use distinct glyphs in grayscale');
  assert.deepEqual(errors,[]);const report={passed:true,checks,errors,artifacts:dir};fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser?.close();await server?.stop();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
