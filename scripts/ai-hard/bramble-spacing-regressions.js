const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),E=require('../../shared/engine'),M=require('../../shared/maps'),AI=require('../../shared/ai');
const {archiveRules}=require('./replay-rules');const rows=[],checks=[];
function check(name,f){f();checks.push(name);}
function fixture({type='bramble',existing=type,x=9,y=1,mode='race',owner=0}={}){
 const map=M.buildMap({id:'bramble-test',name:'Bramble boundary fixture',start:[0,10],checkpoints:[[30,0]],requireCheckpoints:true,paths:[{waypoints:[[0,0],[30,0],[30,10],[0,10],[0,0]]}]});D.MAPS[map.id]=map;
 let s=E.createGame(map.id,D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:75,gameMode:mode});
 for(const [t,px,py,who]of [[existing,5,1,owner],['tallnut',x+1,y,0]]){const plot=map.plots.find(p=>p.x===px&&p.y===py);assert(plot);const stage={...s,current:who,phase:'action',players:s.players.map(p=>({...p,gold:20000,recharge:{}}))};s=E.buildFortress(stage,plot.id,t,'N');assert.notEqual(s,stage);}
 s.current=0;s.phase='action';if(mode!=='survival')s.players[1].laps=1;Object.assign(s.players[0],{gold:5000,items:{},shopOwned:true,usedItemThisTurn:true,shopStock:Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{n:0,cd:9}])),recharge:Object.fromEntries(D.FORTRESSES.filter(d=>d.id!==type).map(d=>[d.id,99]))});
 for(const t of s.map.tiles)s.tileType[t.id]=t.id===s.map.start?'blank':'debuff';const target=map.plots.find(p=>p.x===x&&p.y===y),occupied=new Set(s.fortresses.map(f=>f.plotId));s.map={...s.map,plots:map.plots.filter(p=>p.id===target.id||occupied.has(p.id))};return{s,target};
}
function inspect(s,target,type){const frozen=JSON.stringify(s),stats={trace:true},action=AI.decide(s,{stats});assert.equal(JSON.stringify(s),frozen);assert(stats.engineCalls<=192);assert(!stats.constructionPolicy.rejected);assert.notEqual(AI.apply(s,action),s);const offered=stats.trace.candidates.some(c=>c.action.typeId===type&&c.action.plotId===target.id&&c.action.facing==='N');rows.push({mode:s.gameMode,type,target:target.id,offered,action,gaps:stats.constructionPolicy.minimumRoadGaps});return{offered,stats};}
check('Bramble targets at gap 3 are rejected; exactly 4 and 5 are legal in all three modes',()=>{
 for(const mode of ['race','2v2','survival'])for(const [x,allowed]of [[8,false],[9,true],[10,true]]){const {s,target}=fixture({x,mode});assert.equal(inspect(s,target,'bramble').offered,allowed);}
});
check('Opposite sides of the road still target the same cell and are rejected',()=>{
 const {s,target}=fixture({x:5,y:-1});assert(!inspect(s,target,'bramble').offered);
});
check('The original three species still require six steps, not four',()=>{
 for(const type of ['snow','goopea','witch'])for(const [x,allowed]of [[9,false],[11,true]]){const {s,target}=fixture({type,x});const r=inspect(s,target,type);assert.equal(r.offered,allowed,type+':'+x);assert.equal(r.stats.constructionPolicy.minimumRoadGaps[type],6);assert.equal(r.stats.constructionPolicy.minimumRoadGaps.bramble,4);}
});
check('Bramble spacing includes teammates, excludes opponents and other species',()=>{
 for(const [owner,allowed]of [[3,false],[1,true]]){const {s,target}=fixture({x:8,mode:'2v2',owner});assert.equal(inspect(s,target,'bramble').offered,allowed);}
 for(const existing of ['snow','goopea','witch']){const {s,target}=fixture({x:8,existing});assert(inspect(s,target,'bramble').offered);}
});
check('A recharging or disabled Bramble is still a persistent placement, and Root refreshes rather than stacking turns',()=>{
 const {s,target}=fixture({x:8});const f=s.fortresses.find(f=>f.type==='bramble');f.cooldownLeft=9;f.disabledTurns=3;assert(!inspect(s,target,'bramble').offered);const p=s.players[1];p.effects=[];E.addEffect(s,p,'root',1);E.addEffect(s,p,'root',1);assert.equal(E.hasEffect(p,'root').turns,1);
});
fs.writeFileSync('docs/ai/hard/bramble-spacing/regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,rows},null,2)+'\n');console.log('Bramble spacing regressions passed: '+checks.length);
