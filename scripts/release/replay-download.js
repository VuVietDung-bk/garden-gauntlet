// Actual browser download + complete live-server replay; no production service is used.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright');
const {launch,client}=require('./runtime'),AI=require('../../shared/ai'),R=require('../../shared/replay');
async function download(page){const wait=page.waitForEvent('download');await page.getByRole('button',{name:'Download match JSON',exact:true}).click();const file=await wait;assert(file.suggestedFilename().endsWith('.json'));const data=JSON.parse(fs.readFileSync(await file.path(),'utf8'));let s=data.initialState;for(const e of data.events)s=R.applyEvent(s,e);assert.deepEqual(s,data.finalState);assert(data.outcome.finished);return data;}
(async()=>{
 let server,browser,control;
 const errors=[],dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-export-'));
 try{
  server=await launch({GG_DB_FILE:path.join(dir,'db.json'),GG_AI_MS:'1',GG_STEP_MS:'1'});
  browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const auth=await context.request.post(server.url+'/auth/register',{data:{email:'export@example.test',password:'Match-export-123',displayName:'Replay collector'}}).then(r=>r.json());
  // Local: normal UI finishes a genuine one-lap match; timers are accelerated only in this test.
  await context.addInitScript(({auth})=>{
   localStorage.setItem('gg_auth',JSON.stringify(auth));localStorage.setItem('gg_seen_guide','1');localStorage.setItem('gg_confirm','0');
   localStorage.setItem('gg_settings',JSON.stringify({defaultTargetLaps:1,startRerolls:0,seed:7714,randomOrder:false,tileWeights:{blank:1,gift:0,debuff:0,mixed:0,shop:0,meta:0}}));
   let engine;Object.defineProperty(window,'GGEngine',{configurable:true,get:()=>engine,set:value=>{engine=value;for(const key of ['runUpkeep','rollDice','commitMove','advanceMove','endTurn']){const apply=value[key];value[key]=function(...args){const next=apply(...args);window.__game=next;return next;};}}});
  },{auth});
  const local=await context.newPage();local.on('pageerror',e=>errors.push(e.message));
  await local.route('**/app.js',async route=>{const r=await route.fetch();await route.fulfill({response:r,body:(await r.text()).replace('var STEP_DELAY = 360;','var STEP_DELAY = 1;').replace('}, 550);','}, 1);')});});
  await local.goto(server.url);await local.getByRole('button',{name:/Local hotseat/}).click();
  await local.getByRole('button',{name:'Change map',exact:true}).click();
  await local.getByRole('radio',{name:'Acorn Patch'}).check();
  await local.getByRole('button',{name:'Apply',exact:true}).click();
  await local.getByRole('combobox',{name:'Seat 2 controller'}).selectOption('human');
  await local.getByRole('button',{name:'Start game',exact:true}).click();await local.locator('.game').waitFor();
  assert.equal(await local.getByRole('button',{name:'Download match JSON',exact:true}).count(),0);
  for(let n=0;n<1000;n++){
   const g=await local.evaluate(()=>window.__game);if(g.winner!==null)break;
   if(g.phase==='roll')await local.getByRole('button',{name:/Roll/}).click();
   else if(g.phase==='rolled'&&g.players[g.current].rerolls>0)await local.getByRole('button',{name:/^Move /}).click();
   else if(g.phase==='action')await local.getByRole('button',{name:/End turn/}).click();
   else if(g.phase==='fork'){await local.locator('.branch-choice').first().click();await local.locator('.selection-actions .btn-primary').click();}
   else await local.waitForTimeout(5);
  }
  await local.locator('.win-card').waitFor();const data=await download(local);assert(data.complete);assert.equal(data.metadata.runtime,'local');assert(data.events.some(e=>e.controller==='human'));assert(data.events.some(e=>e.controller==='automatic'));await local.getByRole('button',{name:'View final board',exact:true}).click();await local.getByRole('button',{name:'Match result',exact:true}).click();assert.deepEqual((await download(local)).events,data.events);
  console.log('Local: real finish, complete JSON, exact reconstruction, reopen and repeat download');
  // Online: every state comes from the real WS server, including actual Medium bot actions.
  control=await client(server.url);control.send({t:'create_room',name:'Collector',mapId:'tiny',config:{targetLaps:1,randomOrder:false}});
  let room=await control.next('room');const session={code:room.code,token:room.youToken};
  control.send({t:'lobby_set',targetSlot:1,seatKind:'ai',slot:{aiLevel:'medium'},aiLevelVersion:2,clientAiLevelVersion:2});
  control.send({t:'lobby_set',slot:{ready:true}});await control.next(m=>m.t==='room'&&m.seats[0].ready&&m.seats[1].kind==='ai');control.send({t:'start'});
  let frame=await control.next('state'),g=frame.game,seq=frame.seq;
  for(let n=0;n<8000&&g.winner===null;n++){
   if(g.current===0&&g.phase!=='move'){
    const a=AI.decide(g,{level:'medium',random:()=>0.37}),intent={...a,a:a.type==='fork'?'advance':a.type};if(a.type==='fork')intent.tile=a.tileId;
    control.send({t:'intent',...intent});
   }
   frame=await control.next(m=>((m.t==='state'||m.t==='step')&&m.seq>seq)||m.t==='error');assert.notEqual(frame.t,'error',JSON.stringify(frame));g=frame.game;seq=frame.seq;
  }
  assert.notEqual(g.winner,null);control.send({t:'export_match'});const expected=(await control.next('match_export')).data;assert(expected.complete);assert(expected.events.some(e=>e.controller==='ai'));
  const onlineContext=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});await onlineContext.addInitScript(({auth,session})=>{localStorage.setItem('gg_auth',JSON.stringify(auth));localStorage.setItem('gg_seen_guide','1');localStorage.setItem('gg_session',JSON.stringify(session));},{auth,session});
  const online=await onlineContext.newPage();online.on('pageerror',e=>errors.push(e.message));await online.goto(server.url);await online.locator('.win-card').waitFor();
  const exported=await download(online);assert.deepEqual(exported.events,expected.events);assert.deepEqual(exported.finalState,expected.finalState);assert(exported.complete);
  await online.reload();await online.locator('.win-card').waitFor();assert.deepEqual((await download(online)).events,expected.events);
  await online.screenshot({path:path.join(dir,'result-download.png')});assert.deepEqual(errors,[]);
  console.log('Online: full human + bot recording from server; browser refresh and exact JSON download');console.log('BROWSER REPLAY PASS; screenshot '+path.join(dir,'result-download.png'));
 }finally{control?.ws.close();await browser?.close();await server?.stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
