const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),E=require('../../shared/engine'),M=require('../../shared/maps'),AI=require('../../shared/ai');
const {archiveRules}=require('./replay-rules');const rows=[],checks=[];
function check(name,f){f();checks.push(name);}
function setup({type='snow',laps=2,mode='race'}={}){
 const map=M.buildMap({id:'delay-stage-test',name:'Eighty-step lap',start:[0,10],checkpoints:[[30,0]],requireCheckpoints:true,paths:[{waypoints:[[0,0],[30,0],[30,10],[0,10],[0,0]]}]});D.MAPS[map.id]=map;
 let s=E.createGame(map.id,D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),laps,{seed:87,gameMode:mode});
 const guard=map.plots.find(p=>p.x===5&&p.y===9),target=map.plots.find(p=>p.x===4&&p.y===9);s.phase='action';s.players[0].gold=20000;s=E.buildFortress(s,guard.id,'tallnut','N');
 Object.assign(s.players[0],{gold:5000,shopOwned:true,usedItemThisTurn:true,items:{},shopStock:Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{n:0,cd:9}])),recharge:Object.fromEntries(D.FORTRESSES.filter(d=>d.id!==type).map(d=>[d.id,99]))});
 for(const t of s.map.tiles)s.tileType[t.id]=t.id===s.map.start?'blank':'debuff';s.map={...s.map,plots:map.plots.filter(p=>[guard.id,target.id].includes(p.id))};return{s,target};
}
function inspect(s,type){const frozen=JSON.stringify(s),stats={trace:true},action=AI.decide(s,{stats});assert.equal(JSON.stringify(s),frozen);assert(stats.engineCalls<=192);assert(!stats.constructionPolicy.rejected);assert.notEqual(AI.apply(s,action),s);const offers=stats.trace.candidates.filter(c=>c.action.typeId===type);rows.push({mode:s.gameMode,laps:s.targetLaps,type,stage:stats.constructionPolicy.delayStage,offers:offers.map(c=>c.action),action});return{stats,offers,stage:stats.constructionPolicy.delayStage};}
function place(s,id,x,y,completed=0,checkpoint=true){const p=s.players[id];p.tile=s.map.tiles.find(t=>t.x===x&&t.y===y).id;p.laps=completed;p.cpVisited=checkpoint?{[s.map.checkpoints[0]]:true}:{};}
check('Two-or-more laps block Snow and Bramble until an opponent completes the first, including eight-lap games',()=>{
 for(const type of ['snow','bramble'])for(const laps of [2,3,8]){const {s}=setup({type,laps});let r=inspect(s,type);assert(!r.stage.enabled);assert.equal(r.offers.length,0);place(s,1,0,10,1,false);r=inspect(s,type);assert(r.stage.enabled);assert(r.offers.length);}
});
check('One lap rejects 47/80 route steps and admits exactly 48/80 (three fifths)',()=>{
 for(const type of ['snow','bramble']){const {s}=setup({type,laps:1});place(s,1,30,7);let r=inspect(s,type);assert.equal(r.stage.lapSteps,80);assert.equal(r.stage.opponents.find(p=>p.playerId===1).remainingLap,33);assert(!r.stage.enabled);assert.equal(r.offers.length,0);
  place(s,1,30,8);r=inspect(s,type);assert.equal(r.stage.opponents.find(p=>p.playerId===1).remainingLap,32);assert(r.stage.enabled);assert(r.offers.length);
 }
});
check('Missing checkpoints prevent a false 60% signal from the tile coordinate',()=>{
 const {s}=setup({type:'snow',laps:1});place(s,1,30,8,0,false);const r=inspect(s,'snow');assert(!r.stage.enabled);assert.equal(r.offers.length,0);assert(r.stage.opponents.find(p=>p.playerId===1).remainingLap>32);
});
check('Own or teammate lap completion does not unlock delay against early opponents',()=>{
 for(const mode of ['race','2v2']){const {s}=setup({mode,type:'bramble'});s.players[0].laps=1;if(mode==='2v2')s.players[3].laps=1;const r=inspect(s,'bramble');assert(!r.stage.enabled);assert.equal(r.offers.length,0);s.players[1].laps=1;assert(inspect(s,'bramble').stage.enabled);}
});
check('Bamboo and Witch remain eligible early when their cost/guard/plot conditions are satisfied',()=>{
 for(const type of ['cattail','witch']){const {s}=setup({type});const r=inspect(s,type);assert(!r.stage.enabled);assert(r.offers.length);}
});
check('The Race phase restriction does not apply to Survival',()=>{
 for(const type of ['snow','bramble']){const {s}=setup({type,mode:'survival'});const r=inspect(s,type);assert.equal(r.stage.applicable,false);assert(r.stage.enabled);assert(r.offers.length);}
});
fs.mkdirSync('docs/ai/hard/early-control',{recursive:true});fs.writeFileSync('docs/ai/hard/early-control/regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,rows},null,2)+'\n');console.log('Early control regressions passed: '+checks.length);
