const assert=require('node:assert/strict'),fs=require('node:fs');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),M=require('../../shared/maps');
const {hashState}=require('../ai-baseline/runtime');
const {archiveRules,loadReplayRules}=require('./replay-rules');
require('../../server/maps-loader').loadMaps(D,M);
const checks=[],decisions=[];
function check(name,fn){fn();checks.push(name);}
function setup(mode='race',size=4){
 const s=E.runUpkeep(E.createGame('medium',D.PLAYERS.slice(0,size).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:741391,gameMode:mode}));
 s.phase='action';s.players.forEach(p=>p.items={});s.players[0].gold=1000;
 for(const tile of s.map.tiles)s.tileType[tile.id]='blank';return s;
}
const distance=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));
function add(s,type,plot){
 const stage={...s,phase:'action',players:s.players.map((p,i)=>i===0?{...p,gold:10000,recharge:{}}:p)};
 const n=E.buildFortress(stage,plot.id,type,'N');assert.notEqual(n,stage);return n;
}
function farms(s,income){
 while(income>5){
  const free=s.map.plots.find(p=>s.fortresses.every(f=>distance(f,p)>2));assert(free);
  const type=income-5>=20?'twinsun':'sunbud';s=add(s,type,free);income-=E.fortDef(type).income;
 }
 s.players[0].recharge={};return s;
}
function decide(s){const prior=JSON.stringify(s),stats={trace:true};const a=AI.decide(s,{stats});
 assert.equal(JSON.stringify(s),prior);assert(stats.engineCalls<=192);assert.notEqual(AI.apply(s,a),s);
 decisions.push({mode:s.gameMode,income:stats.income,gold:s.players[0].gold,action:a,economy:stats.economy,reason:stats.economyDecision});return a;}
check('Low-income opening buys production before a discretionary attack, in Race and 2v2',()=>{
 for(const mode of ['race','2v2']){const s=setup(mode);s.players[0].gold=300;assert.equal(decide(s).typeId,'twinsun');}
});
check('Saving for a Twin next upkeep cannot be undone by the ordinary Sun proposal or build shortlist',()=>{
 const s=farms(setup(),35);s.players[0].gold=100;const a=decide(s);assert.equal(a.type,'endTurn');
 assert(s.players[0].gold+35>=125);assert(s.players[0].gold-50+35+10<125);
});
check('A Sun is bought immediately when it does not delay an affordable-next-turn Twin',()=>{
 const s=farms(setup(),15);s.players[0].gold=50;assert.equal(decide(s).typeId,'sunbud');
});
check('The unlock is funded once the farm can replenish its cost in three upkeeps',()=>{
 for(const mode of ['race','2v2']){const s=farms(setup(mode),185);s.players[0].gold=500;assert.deepEqual(decide(s),{type:'buyShop'});}
});
check('A scheduled shop unlock cannot be spent on another attack while one upkeep away',()=>{
 const s=farms(setup(),185);s.players[0].gold=400;s.players[0].recharge={sunbud:3,twinsun:5};assert.equal(decide(s).type,'endTurn');
});
check('Ordinary Sunflowers spread beyond a single radius-one Mine, independently of player position',()=>{
 let s=setup();s.players[0].gold=1000;s.players[0].recharge={twinsun:50};
 for(let i=0;i<10;i++){
  s.players[0].gold=1000;s.players[0].recharge={twinsun:50};const a=decide(s);assert.equal(a.typeId,'sunbud');
  const plot=s.map.plots.find(p=>p.id===a.plotId);assert(s.fortresses.every(f=>distance(plot,f)>2));
  const moved=structuredClone(s);moved.players.slice(1).forEach((p,j)=>p.tile=moved.map.tiles[25+j*13].id);
  assert.equal(decide(moved).plotId,a.plotId,'Farm sites must not chase runners');s=AI.apply(s,a);
 }
});
check('Two Twin producers get a Nut during recharge without forming a normal-Sun cluster',()=>{
 let s=setup();const a=s.map.plots.find(p=>s.map.plots.some(q=>distance(p,q)===1));
 const b=s.map.plots.find(p=>distance(p,a)===1);s=add(s,'twinsun',a);s=add(s,'twinsun',b);
 Object.assign(s.players[0],{gold:1000,recharge:{sunbud:3,twinsun:5},shopOwned:true});
 const action=decide(s);assert.equal(action.typeId,'wallnut');const n=AI.apply(s,action);
 assert(n.fortresses.filter(f=>f.type==='twinsun').every(f=>E.rocketImpact(n,f)!==f));
});
check('Income cap counts passive sun; destruction allows a replacement without a permanent latch',()=>{
 const s=farms(setup(),395);Object.assign(s.players[0],{gold:1000,shopOwned:true,recharge:{},usedItemThisTurn:true});
 const a=decide(s);assert(!E.fortDef(a.typeId||'pea').income);
 const damaged={...s,fortresses:s.fortresses.slice(1)};const b=decide(damaged);assert.equal(b.typeId,'twinsun');
});
check('Actual human replay is hash-verified, shop timing preserved and the funded Chard window remains executable',()=>{
 const [header,...events]=fs.readFileSync('server/.data/study/nguyenlong-20261217T132936Z.jsonl','utf8').trim().split('\n').map(JSON.parse);
 const historic=loadReplayRules(header,{preferArchive:true});let s=header.initial,shop,chard;
 for(const event of events){
  if(event.kind==='human'&&event.action.a==='buyShop')shop=structuredClone(s);
  if(event.kind==='human'&&event.action.a==='build'&&event.action.typeId==='chard')chard=E.normalizeFortressIds(structuredClone(s));
  s=event.kind==='human'?historic.G.applyIntent(s,event.action):event.kind==='walk'?historic.E.advanceMove(s,null):historic.AI.apply(s,event.action);
  assert.equal(hashState(s),event.hash);
 }
 assert.equal(events.length,2008);assert.equal(shop.turn,117);shop.players[shop.current].aiLevel='hard';assert.equal(decide(shop).type,'buyShop');
 chard.players[chard.current].aiLevel='hard';const selected=decide(chard);assert.equal(selected.typeId,'chard');
 const built=AI.apply(chard,selected);let next=E.endTurn(built);assert.equal(next.current,1);
 let observed=[];E.observeCombat(e=>observed.push(e),()=>{
  next=E.commitMove(E.rollDice(next,1));for(let i=0;['move','fork'].includes(next.phase);i++){assert(i<30);next=E.advanceMove(next,next.phase==='fork'?next.pending.forkOptions[0]:null);}
 });assert(observed.some(e=>e.kind==='knockback'&&e.source==='chard'&&e.amount===5));
 const poor=structuredClone(chard);poor.players[0].shopOwned=false;const conservative=decide(poor);assert.notEqual(conservative.typeId,'chard');
});
fs.writeFileSync('docs/ai/hard/economy-rework/regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,decisions},null,2)+'\n');
console.log('Economy/placement regressions passed: '+checks.length);
