const artifact=require('./artifact');
// Ownership stays readable when tokens overlap, a player is out, or art is missing.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createHash}=require('node:crypto');
const browsers=require(process.env.GG_PLAYWRIGHT||'playwright');
const engine=process.argv.find(x=>x.startsWith('--browser='))?.slice(10)||'chromium';
async function main(){
 const fixture=spawn(process.execPath,['scripts/ui-fixtures/serve.js','--u07'],{env:{...process.env,GG_FIXTURE_HOST:'127.0.0.1',GG_FIXTURE_PORT:'0'},stdio:['ignore','pipe','pipe']});
 let browser;const errors=[],checks=[];fixture.stderr.on('data',x=>errors.push(x.toString()));
 try{
  const url=await once(fixture.stdout,'data').then(([x])=>x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);assert(url);
  browser=await browsers[engine].launch(engine==='chromium'?{executablePath:process.env.GG_CHROMIUM}:{});
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});let game;const intents=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('websocket',ws=>{
   ws.on('framereceived',({payload})=>{const m=JSON.parse(payload);if(m.game)game=m.game;if(m.t==='error')errors.push(m.msg);});
   ws.on('framesent',({payload})=>{const m=JSON.parse(payload);if(m.t==='intent')intents.push(m);});
  });
  async function visit(id){game=null;await page.goto(url+'/_ui/'+id+'/seat-0');await page.locator('.game').waitFor();assert(game);await page.evaluate(()=>document.fonts.ready);}
  async function assertOwners(){
   for(const p of game.players.filter(p=>p.kind==='ai')){
    const card=page.locator('.pcard').filter({has:page.locator('.pname').filter({hasText:p.name})});
    const art='bots/'+p.avatar.slice(4);assert.equal(await card.locator('[data-art="'+art+'"]').count(),1);
    const token=page.locator('[data-token="'+p.id+'"]');
    if(p.alive===false){assert.equal(await token.count(),0);assert.equal(await card.locator('.rival-score').innerText(),'Out');}
    else{assert.equal(await token.locator('[data-art="'+art+'"]').count(),1);assert.equal(await token.locator('.token-seat').innerText(),String(p.id+1));assert((await token.getAttribute('title')).includes(p.name));}
   }
  }
  await visit('u09-team-stack');assert.equal(game.gameMode,'2v2');assert.equal(new Set(game.players.map(p=>p.tile)).size,1);await assertOwners();
  assert.equal(await page.locator('.token').count(),4);
  const boxes=await page.locator('.token').evaluateAll(es=>es.map(e=>{const b=e.getBoundingClientRect();return[b.x,b.y];}));assert.equal(new Set(boxes.map(JSON.stringify)).size,4);
  for(const p of game.players.filter(p=>p.kind==='ai'))assert((await page.locator('.pcard').filter({hasText:p.name}).innerText()).includes('Team '+(p.team===0?'A':'B')));
  await page.screenshot({path:artifact('docs/design/U09/team-stack-'+engine+'.png')});checks.push('2v2: all four co-located tokens retain distinct positions, portraits, seat numbers and team text; long Vietnamese bot name remains present');
  await visit('u09-eliminated');await assertOwners();assert.equal(game.players[3].alive,false);assert.equal(await page.locator('.pcard.eliminated').count(),1);
  await page.screenshot({path:artifact('docs/design/U09/eliminated-'+engine+'.png')});checks.push('Survival: eliminated bot retains correct portrait/name and Out label in roster and has no live board token');
  await page.route('**/art/bots/reed.svg',route=>route.fulfill({status:404,body:''}));await visit('u09-team-stack');await page.locator('[data-token="2"] .art-fallback').waitFor();await assertOwners();
  assert.equal(await page.locator('.pcard').filter({hasText:game.players[2].name}).locator('.art-fallback').count(),1);
  checks.push('Bot portrait 404: drawn fallback keeps correct owner, full name and seat; no gameplay intent emitted');
  assert.deepEqual(intents,[]);assert.deepEqual(errors,[]);
  const source=Object.fromEntries(['public/app.js','public/styles.css','shared/appearance.js','server/rooms.js','public/art/manifest.json'].map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  fs.writeFileSync(artifact('docs/design/U09/edges-'+engine+'.json'),JSON.stringify({passed:true,browser:engine,version:browser.version(),checks,errors,source},null,2)+'\n');console.log(engine+': ownership edge checks passed');
 }finally{await browser?.close();fixture.kill('SIGTERM');}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
