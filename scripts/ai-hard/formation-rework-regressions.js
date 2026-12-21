const assert=require('node:assert/strict'),fs=require('node:fs');
const D=require('../../shared/data'),E=require('../../shared/engine'),M=require('../../shared/maps'),AI=require('../../shared/ai');
const {archiveRules}=require('./replay-rules');require('../../server/maps-loader').loadMaps(D,M);
const checks=[],rows=[];
function check(name,fn){fn();checks.push(name);}
function setup(mode='survival',types=['cactus','wallnut','tallnut'],size=4){
 let s=E.runUpkeep(E.createGame('medium',D.PLAYERS.slice(0,size).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:751364,gameMode:mode}));
 s.phase='action';s.players[0].gold=2500;s=E.buyShop(s);
 s.players.forEach(p=>p.items={});s.players[0].usedItemThisTurn=true;
 s.players[0].recharge=Object.fromEntries(D.FORTRESSES.filter(d=>!types.includes(d.id)).map(d=>[d.id,50]));
 for(const t of s.map.tiles)s.tileType[t.id]='blank';return s;
}
function decide(s){const before=JSON.stringify(s),stats={trace:true};const action=AI.decide(s,{stats});
 assert.equal(JSON.stringify(s),before);assert(stats.engineCalls<=192);assert.notEqual(AI.apply(s,action),s);
 const alternate=AI.decide({...s,rng:73695,config:{...s.config,seed:32673}});assert.deepEqual(action,alternate);
 rows.push({mode:s.gameMode,action,protection:stats.launcherProtection});return{action,stats};}
function add(s,type,plot,owner=0,facing='E'){
 const stage={...s,current:owner,phase:'action',players:s.players.map((p,i)=>i===owner?{...p,gold:20000,recharge:{}}:p)};
 const n=E.buildFortress(stage,plot.id,type,facing);assert.notEqual(n,stage);n.current=s.current;n.players[0].gold=s.players[0].gold;return n;
}
for(const mode of ['race','survival'])check(mode+': Nut foundation precedes an unguarded Banana, then the actual Launcher survives a Rocket',()=>{
 let s=setup(mode);const first=decide(s);assert(['wallnut','tallnut'].includes(first.action.typeId));s=AI.apply(s,first.action);
 const second=decide(s);assert.equal(second.action.typeId,'cactus');s=AI.apply(s,second.action);
 const launcher=s.fortresses.find(f=>f.type==='cactus');assert.notEqual(E.rocketImpact(s,launcher),launcher);
 const enemy={...s,current:1,players:s.players.map((p,i)=>i===1?{...p,items:{rocket:1},usedItemThisTurn:false}:p)};
 const hit=E.useItem(enemy,'rocket',{fortressId:launcher.id});assert.notEqual(hit,enemy);assert(hit.fortresses.some(f=>f.id===launcher.id));
});
check('Public Mine/multiple Rockets prefer a Tall-nut foundation',()=>{
 const s=setup();s.players[1].items={mine:1,rocket:1};s.players[2].items={rocket:1};assert.equal(decide(s).action.typeId,'tallnut');
});
check('Banana uses a guarded free plot even when unsafe plots precede it in the map array',()=>{
 let s=setup();s=add(s,'tallnut',s.map.plots.at(-3));
 const a=decide(s).action;assert.equal(a.typeId,'cactus');const n=AI.apply(s,a),f=n.fortresses.at(-1);assert.notEqual(E.rocketImpact(n,f),f);
});
check('A blocked Nut cooldown does not cause an exposed Banana or idle with a useful ground alternative',()=>{
 const s=setup('survival',['cactus','goopea']);const a=decide(s).action;assert.equal(a.type,'build');assert.equal(a.typeId,'goopea');
});
check('A genuinely winning last-opponent Banana remains allowed before a counterattack',()=>{
 const s=setup('survival',['cactus'],2);s.players[1].hp=80;const a=decide(s).action;assert.equal(a.typeId,'cactus');
 const n=AI.apply(s,a),f=n.fortresses.at(-1);assert.equal(E.fireSniper(n,f.id,1).winner,0);
});
check('Survival prices poison above slow damage and gives Witch value specifically over Hazard/Mixed approaches',()=>{
 const s=setup('survival',['snow','goopea','witch']);
 for(const t of s.map.tiles)s.tileType[t.id]=t.id===s.map.start?'blank':'debuff';
 const {stats}=decide(s);
 const values=Object.fromEntries(['snow','goopea','witch'].map(type=>[type,Math.max(0,...stats.trace.placements.filter(o=>o.action.typeId===type).map(o=>o.value))]));
 assert(values.goopea>values.snow);assert(values.witch>0);
 const quiet=structuredClone(s);for(const t of quiet.map.tiles)quiet.tileType[t.id]='blank';
 const plain=decide(quiet).stats;const without=Math.max(0,...plain.trace.placements.filter(o=>o.action.typeId==='witch').map(o=>o.value));
 assert(values.witch>without);rows.push({hazard:values,quietWitch:without});
});
check('A well-funded Race core does not replace an expired Puff claim with another Puff when an attacker is ready',()=>{
 const s=setup('race',['puff','repeater','witch','cattail','goopea']);
 s.players[0].usedItemThisTurn=true;const a=decide(s).action;assert.notEqual(a.typeId,'puff');
});
fs.writeFileSync('docs/ai/hard/economy-rework/formation-regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,rows},null,2)+'\n');
console.log('Formation/Survival regressions passed: '+checks.length);
