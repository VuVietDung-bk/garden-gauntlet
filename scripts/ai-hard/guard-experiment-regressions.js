const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),E=require('../../shared/engine'),M=require('../../shared/maps'),AI=require('../../shared/ai');
const {archiveRules}=require('./replay-rules');require('../../server/maps-loader').loadMaps(D,M);
const checks=[],rows=[],heavy=new Set(D.FORTRESSES.filter(d=>d.cost>=175&&!d.income&&!d.global&&!d.resetAll&&d.category!=='wall').map(d=>d.id));
function setup(mode='race',types=['repeater','wallnut','tallnut']){
 const s=E.runUpkeep(E.createGame('medium',D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:751364,gameMode:mode}));
 s.phase='action';const p=s.players[0];p.gold=2500;p.shopOwned=true;p.usedItemThisTurn=true;
 p.shopStock=Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{n:0,cd:9}]));s.players.forEach(p=>p.items={});
 p.recharge=Object.fromEntries(D.FORTRESSES.filter(d=>!types.includes(d.id)).map(d=>[d.id,99]));
 for(const t of s.map.tiles)s.tileType[t.id]='blank';return s;
}
function decide(s,trace=true){const before=JSON.stringify(s),stats={trace};const a=AI.decide(s,{stats});assert.equal(JSON.stringify(s),before);assert(stats.engineCalls<=192);assert(!stats.constructionPolicy.rejected,'Final safeguard should never have to repair search');
 assert.notEqual(AI.apply(s,a),s);if(trace)rows.push({mode:s.gameMode,turn:s.turn,action:a,construction:stats.constructionPolicy});return{action:a,stats};}
function check(name,f){f();checks.push(name);}
check('Ordinary Pea is forbidden in Race, 2v2 and Survival even when funded and no other plant is ready',()=>{
 for(const mode of ['race','2v2','survival']){const s=setup(mode,['pea']);assert.notEqual(decide(s).action.typeId,'pea');
  const p=s.map.plots[0];s.mines=[{owner:0,x:p.x,y:p.y,fuse:1,radius:1}];assert.notEqual(decide(s).action.typeId,'pea','Being near an irrelevant Mine does not authorize Pea');}
});
check('Blocked exposure builds a real Nut foundation, then a protected Repeater, in all modes',()=>{
 for(const mode of ['race','2v2','survival']){let s=setup(mode);const a=decide(s);assert(!a.stats.constructionPolicy.allowUnguarded);assert(['wallnut','tallnut'].includes(a.action.typeId));
  assert(a.stats.trace.guardFoundations.some(p=>p.sequence[1].typeId==='repeater'));
  s=AI.apply(s,a.action);const b=decide(s);assert.equal(b.action.typeId,'repeater');s=AI.apply(s,b.action);const f=s.fortresses.find(f=>f.type==='repeater');assert.notEqual(E.rocketImpact(s,f),f);
 }
});
check('Enemy or spent Nuts do not satisfy coverage; teammate Nuts do',()=>{
 let s=setup('2v2');s=AI.apply(s,decide(s).action);const nut=s.fortresses.find(f=>E.fortDef(f.type).category==='wall');
 for(const variant of ['teammate','enemy','spent']){const v=structuredClone(s),w=v.fortresses.find(f=>f.id===nut.id);if(variant==='teammate')w.owner=3;if(variant==='enemy')w.owner=1;if(variant==='spent')w.shieldLeft=0;
  const {stats}=decide(v);const offers=stats.trace.candidates.filter(o=>o.action.typeId==='repeater');
  if(variant==='teammate')assert(offers.length);else assert.equal(offers.length,0);
 }
});
check('Every heavy type respects the closed gate, including emergency/direct build paths',()=>{
 for(const mode of ['race','survival'])for(const type of heavy){const s=setup(mode,[type,'wallnut','tallnut']);const {action,stats}=decide(s);
  if(heavy.has(action.typeId)){const p=s.map.plots.find(p=>p.id===action.plotId),f={...p,type:action.typeId,owner:0};assert.notEqual(E.rocketImpact(s,f),f);}
  assert(!stats.constructionPolicy.allowUnguarded);
 }
});
check('The open 20% branch can plant an unguarded heavy but never bypasses Banana protection',()=>{
 const s=setup('survival',['goopea']);let opened;
 for(let i=0;i<100;i++){s.turn=1+i*4;const r=decide(s,false);if(r.stats.constructionPolicy.allowUnguarded){opened=r;break;}}
 assert(opened);assert.equal(opened.action.typeId,'goopea');
 const banana=setup('survival',['cactus','wallnut','tallnut']);banana.turn=s.turn;const r=decide(banana);assert(r.stats.constructionPolicy.allowUnguarded);assert(['wallnut','tallnut'].includes(r.action.typeId));
});
check('A decision cannot reroll the gate by buying, changing a plot, hidden RNG or config seed',()=>{
 const s=setup();const r=decide(s),n=AI.apply(s,r.action),after=decide(n);assert.equal(after.stats.constructionPolicy.roll,r.stats.constructionPolicy.roll);
 const other=structuredClone(s);other.rng=123456;other.config.seed=88776;other.players[0].gold+=100;const v=decide(other);assert.equal(v.stats.constructionPolicy.roll,r.stats.constructionPolicy.roll);
});
check('Public turn draws have approximately 20% open gates without consuming game RNG',()=>{
 const s=setup('race',['pea']);let open=0;
 for(let i=0;i<1000;i++){s.turn=1+i*4;const r=decide(s,false);open+=Number(r.stats.constructionPolicy.allowUnguarded);}
 assert(open>=150&&open<=250);rows.push({gateSample:1000,open,scope:'distribution check, not a bound on final exposed-build fraction'});
});
fs.writeFileSync('docs/ai/hard/guard-experiment/regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,rows},null,2)+'\n');
console.log('Guard/Pea regressions passed: '+checks.length);
