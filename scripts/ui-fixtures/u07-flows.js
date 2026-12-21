const artifact=require('./artifact');
// Live UI actions are compared to independent engine applications of the sent intents.
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const browsers=require(process.env.GG_PLAYWRIGHT||'playwright');
const {applyIntent}=require('../../server/gameloop');
const E=require('../../shared/engine');
const engine=process.argv.find(x=>x.startsWith('--browser='))?.slice(10)||'chromium';
const output=artifact('docs/design/U07/flows-'+engine+'.json');
const normalized=x=>JSON.parse(JSON.stringify(x));
async function until(predicate){for(let n=0;n<150;n++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}assert.fail('No state received after action');}
async function main(){
 const fixture=spawn(process.execPath,['scripts/ui-fixtures/serve.js','--u07','--live'],{env:{...process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0',GG_STEP_MS:'8',GG_AI_MS:'600000'},stdio:['ignore','pipe','pipe']});
 let browser,page;const serverErrors=[];fixture.stderr.on('data',x=>serverErrors.push(x.toString()));
 try{
  const url=await Promise.race([once(fixture.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),once(fixture,'exit').then(([c])=>{throw Error('Fixture exited '+c);})]);assert(url);
  browser=await browsers[engine].launch(engine==='chromium'?{executablePath:process.env.GG_CHROMIUM}:{});
  page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  await page.addInitScript(()=>{const Original=window.WebSocket;window.__u07Sockets=[];window.WebSocket=class extends Original{constructor(...args){super(...args);window.__u07Sockets.push(this);}};});
  const states=[],intents=[],errors=[],checks=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('websocket',ws=>{
   ws.on('framesent',({payload})=>{const m=JSON.parse(payload);if(m.t==='intent')intents.push(m);});
   ws.on('framereceived',({payload})=>{const m=JSON.parse(payload);if(m.game)states.push(m.game);if(m.t==='error')errors.push(m.msg);});
  });
  async function scene(id){await page.goto(url+'/_ui/'+id+'/seat-0');await page.locator('.game').waitFor();await until(()=>states.length&&states.at(-1).phase);}
  async function action(name,run){const previous=structuredClone(states.at(-1)),count=states.length,number=intents.length;await run();await until(()=>states.length>count);assert.equal(intents.length,number+1,name+' sends one intent');const message=intents.at(-1);const expected=applyIntent(previous,message);assert.notEqual(expected,previous,name+' accepted by engine');assert.deepEqual(normalized(states.at(-1)),normalized(expected),name+' state matches engine');checks.push({name,intent:message.a,item:message.itemId});}
  const tab=name=>page.locator('.tab[data-tool="'+name+'"]');
  const owned=name=>page.locator('.item-btn').filter({hasText:name});
  async function use(name){await owned(name).click();}
  const confirm=name=>page.getByRole('button',{name,exact:true}).click();
  await scene('u07-tools');
  await page.getByRole('button',{name:'Almanac',exact:true}).click();
  assert.equal(await page.locator('.book-card .bc-sprite [data-art^="plants/"]').count(),20);
  assert.equal(await page.locator('.book-card .bc-sprite [data-art^="items/"]').count(),8);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.book .art img')).every(i=>i.complete&&i.naturalWidth>0));
  await page.getByRole('button',{name:'Close ✕',exact:true}).click();checks.push({name:'All twenty plant and eight item illustrations load in Almanac'});
  await tab('items').click();
  assert.equal(await owned('Aegis Charm').getAttribute('aria-disabled'),'true');
  assert.equal(await owned('Calculated Gamble').getAttribute('aria-disabled'),'true');
  await action('Berry heals through the item dialog',async()=>{await use('First-Aid Berry');assert.equal(await page.locator('.confirm-icon [data-art="items/heal"]').count(),1);await confirm('Use');});
  assert.equal(states.at(-1).players[0].hp,160);
  await action('Buy stock from the shop',async()=>{await page.locator('.shop-item').filter({hasText:'First-Aid Berry'}).click();await confirm('Buy');});
  await action('Antidote chooses one actual effect',async()=>{await use('Antidote');await page.getByRole('button',{name:/Slowed/}).click();});
  await action('Rocket targets an enemy plant',async()=>{await use('Seeker Rocket');await page.getByRole('button',{name:'Choose plant',exact:true}).click();await confirm('Use');});
  assert.equal(states.at(-1).fortresses.some(f=>f.type==='wallnut'),false);
  assert.equal(await owned('Spore Mine').getAttribute('aria-disabled'),'true');checks.push({name:'Expensive-item slot remains enforced after Rocket'});
  await scene('u07-tools-mine');await tab('items').click();
  await action('Mine targeting and fuse',async()=>{await use('Spore Mine');await page.getByRole('combobox',{name:'Cell',exact:true}).selectOption('t26');await page.getByRole('button',{name:'Choose cell',exact:true}).click();await confirm('Use');});
  assert.equal(await page.locator('.mine [data-art="items/mine"]').count(),1);assert.equal(await page.locator('.mine-fuse').innerText(),'2');
  await scene('u07-tools-warp');await tab('items').click();
  await action('Warp chooses an opponent',async()=>{await use('Warp Whistle');await page.getByRole('combobox',{name:'Opponent',exact:true}).selectOption('player-1');await page.getByRole('button',{name:'Choose opponent',exact:true}).click();await confirm('Use');});
  await scene('u07-tools-banana');await tab('snipe').click();
  await action('Banana fires on an opponent',async()=>{await page.getByRole('button',{name:'Fire Banana Launcher',exact:true}).click();await page.getByRole('combobox',{name:'Opponent',exact:true}).selectOption('player-1');await page.getByRole('button',{name:'Choose opponent',exact:true}).click();await confirm('Fire');});
  assert.equal(states.at(-1).players[1].hp,180);
  await scene('u07-tools-shovel');await tab('shovel').click();
  await action('Shovel removes an owned plant with the right refund',async()=>{await page.getByRole('button',{name:/Dig up \(50%\)/}).click();await page.getByRole('button',{name:'Choose plant',exact:true}).click();await confirm('Dig up');});
  await scene('u07-tools-pre-roll');await tab('items').click();
  for(let i=0;i<2;i++)await action('Aegis pre-roll stack '+(i+1),async()=>{await use('Aegis Charm');await confirm('Use');});
  assert.equal(states.at(-1).players[0].aegisStacks,2);
  await scene('u07-tools-gamble');await tab('items').click();
  await action('Calculated Gamble chooses a die face before rolling',async()=>{await use('Calculated Gamble');await page.getByRole('button',{name:'Move 6',exact:true}).click();});
  assert.equal(states.at(-1).dice,6);assert.equal(states.at(-1).chosenRoll,true);
  await page.setViewportSize({width:360,height:780});await scene('u07-three-routes');
  assert.equal(await page.locator('.branch-choice').count(),3);
  for(const button of await page.locator('.branch-choice').all()){const box=await button.boundingBox();assert(box.width>=44&&box.height>=44);}
  const third=page.getByRole('button',{name:/Branch C/});await third.focus();await page.keyboard.press('Enter');assert.equal(await third.getAttribute('aria-pressed'),'true');await page.screenshot({path:artifact('docs/design/U07/references/three-branches-'+engine+'.png')});
  const beforeReconnect=normalized(states.at(-1)),intentCount=intents.length;
  await page.evaluate(()=>window.__u07Sockets.at(-1).close());await page.locator('.match-status').filter({hasText:'Reconnecting'}).waitFor();assert.equal(await page.locator('.selection-actions .btn-primary').count(),0);
  await third.waitFor();assert.deepEqual(normalized(states.at(-1)),beforeReconnect);assert.equal(intents.length,intentCount);await third.click();checks.push({name:'Socket reconnect restores exact game and portrait state; actions stay unavailable while disconnected'});
  await action('Three branches remain selectable on a narrow viewport',async()=>{await page.getByRole('button',{name:'Take branch C',exact:true}).click();});
  await page.setViewportSize({width:1440,height:900});
  // Image failure cannot disable the matching action or remove its text label.
  await page.route('**/art/plants/pea.svg',route=>route.fulfill({status:404,body:''}));
  await scene('u07-placement');const pea=page.locator('.fort-btn').filter({has:page.getByText('Peashooter',{exact:true})});await pea.locator('.art-fallback').waitFor();assert.equal(await pea.getAttribute('aria-disabled'),'false');await pea.click();await page.getByRole('combobox',{name:'Plot',exact:true}).waitFor();await confirm('Cancel');await page.unroute('**/art/plants/pea.svg');checks.push({name:'Missing image keeps drawn fallback, name, and build action'});
  // An observer and a refreshed player see the same authoritative appearance/state.
  const observer=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  await observer.goto(url+'/_ui/u07-bots/spectator');await observer.getByRole('button',{name:'Watch a game',exact:true}).click();await observer.locator('.code-input').fill('UF005');await observer.getByRole('button',{name:'👁 Watch',exact:true}).click();await observer.locator('.game').waitFor();
  const botIds=await observer.locator('.players [data-art^="bots/"], .game-hud [data-art^="bots/"]').evaluateAll(x=>x.map(e=>e.dataset.art));assert.equal(new Set(botIds).size,4);
  assert.equal(await observer.locator('.game-dock .btn-primary').count(),0);
  assert.equal(await observer.locator('.branch-choice, .fort-btn, .item-btn').count(),0);
  await observer.screenshot({path:artifact('docs/design/U09/bots-'+engine+'.png')});await observer.addStyleTag({content:'.game{filter:grayscale(1)}'});await observer.screenshot({path:artifact('docs/design/U09/bots-grayscale-'+engine+'.png')});checks.push({name:'Four same-level portraits remain distinct in spectator and grayscale',portraits:botIds});
  await observer.getByRole('button',{name:'Stop watching',exact:true}).click();await observer.locator('dialog[open]').getByRole('button',{name:'Stop watching',exact:true}).click();await observer.getByRole('button',{name:'Watch a game',exact:true}).click();await observer.locator('.code-input').fill('UF007');await observer.getByRole('button',{name:'👁 Watch',exact:true}).click();await observer.locator('.win-card').waitFor();
  assert.equal(await observer.locator('.win-avatar [data-art="bots/sprout"]').count(),1);assert.equal(await observer.locator('.game-hud [data-art="bots/sprout"]').count(),1);assert.equal(await observer.locator('[data-token="0"] [data-art="bots/sprout"]').count(),1);
  await observer.addStyleTag({content:'.game{filter:none}'});await observer.screenshot({path:artifact('docs/design/U09/bot-result-'+engine+'.png')});await observer.close();checks.push({name:'Bot winner uses the same character in HUD, board token and result portrait'});
  await page.reload();await page.locator('.game').waitFor();assert.equal(await page.locator('.game-hud .tb-turn').innerText(),'AlexandriaSunflowerScout');checks.push({name:'Reload resumes the same seat after the art failure check'});
  await scene('u07-tools-finish');await tab('items').click();
  await action('Choose a finishing move',async()=>{await use('Calculated Gamble');await page.getByRole('button',{name:'Move 1',exact:true}).click();});
  const finalBefore=structuredClone(states.at(-1)),expectedFinish=E.advanceMove(E.commitMove(finalBefore),null);
  await page.getByRole('button',{name:'Move 1',exact:true}).click();await page.locator('.win-card').waitFor();await until(()=>states.at(-1).winner===0);assert.deepEqual(normalized(states.at(-1)),normalized(expectedFinish));
  await page.getByRole('button',{name:'View final board',exact:true}).click();await page.getByRole('button',{name:'Match result',exact:true}).click();await page.getByRole('button',{name:'Play again',exact:true}).click();await page.locator('.home').waitFor();checks.push({name:'Actual finishing move, gameover, final board, reopened result and Home'});
  assert.deepEqual(errors,[]);assert.deepEqual(serverErrors,[]);
  const source=Object.fromEntries(['public/app.js','public/styles.css','public/index.html','shared/appearance.js','server/rooms.js','public/art/manifest.json'].map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  const report={browser:engine,version:browser.version(),passed:true,checks,errors,source,harnessSha256:createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({browser:engine,checks:checks.length,passed:true}));
 }catch(error){if(page&&!page.isClosed()){await page.screenshot({path:output.replace('.json','.failure.png')}).catch(()=>{});fs.writeFileSync(output.replace('.json','.failure.txt'),error.stack);}throw error;}
 finally{await browser?.close();fixture.kill('SIGTERM');}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
