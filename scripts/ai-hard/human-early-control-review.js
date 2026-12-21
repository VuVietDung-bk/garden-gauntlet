// Verify the full historical replay before describing early/late control purchases.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {loadReplayRules,archiveRules}=require('./replay-rules'),{hashState}=require('../ai-baseline/runtime');
const E=require('../../shared/engine'),AI=require('../../shared/ai');
const file='server/.data/study/nguyenlong-20261217T132936Z.jsonl',raw=fs.readFileSync(file,'utf8');
const [header,...events]=raw.trim().split('\n').map(JSON.parse),rules=loadReplayRules(header,{preferArchive:true});
let state=header.initial,bambooState;const rows=[];
const income=(s)=>s.fortresses.reduce((n,f)=>n+(f.owner===0&&!f.disabledTurns?(rules.E.fortDef(f.type).income||0):0),s.config.passiveIncome||0);
for(const event of events){const before=state;state=event.kind==='human'?rules.G.applyIntent(before,event.action):event.kind==='walk'?rules.E.advanceMove(before,null):rules.AI.apply(before,event.action);assert.equal(hashState(state),event.hash,'Replay '+event.seq);
 if(event.kind!=='human'||before.current!==0)continue;
 const a=event.action;if(a.a==='buyShop'||a.a==='build'&&['cattail','witch','bramble','snow','goopea'].includes(a.typeId)){
  const added=a.a==='build'?state.fortresses.find(f=>f.owner===0&&f.plotId===a.plotId):null;
  const guards=added?before.fortresses.filter(w=>w.owner===0&&rules.E.fortDef(w.type).shieldAll&&rules.E.shieldLeftOf(w)>0&&rules.E.shieldCovers(w,added)):[];
  rows.push({seq:event.seq,turn:before.turn,ownTurn:Math.floor((before.turn-1)/4)+1,completedLaps:before.players[0].laps,gold:before.players[0].gold,income:income(before),action:a,
   coverage:added?rules.E.previewCoverage(before,before.map.plots.find(p=>p.id===a.plotId),a.typeId,a.facing,0):null,
   tallGuards:guards.map(w=>({id:w.id,plot:w.plotId})),opponents:before.players.slice(1).map(p=>({id:p.id,laps:p.laps,tile:p.tile}))});
  if(a.typeId==='cattail'&&!bambooState)bambooState=before;
 }
}
assert.equal(events.length,2008);assert.equal(state.turn,253);assert.equal(state.winner,0);
assert.deepEqual(rows.filter(r=>r.action.typeId==='cattail').map(r=>[r.turn,r.completedLaps]),[[97,0],[137,1],[193,1]]);
assert.deepEqual(rows.filter(r=>r.action.typeId==='bramble').map(r=>[r.turn,r.completedLaps]),[[141,1]]);
const probe=E.normalizeFortressIds(structuredClone(bambooState));probe.players[0].kind='ai';probe.players[0].aiLevel='hard';
const stats={trace:true},unchanged=JSON.stringify(probe),action=AI.decide(probe,{level:'hard',stats});assert.equal(JSON.stringify(probe),unchanged);assert(!stats.constructionPolicy.delayStage.enabled);
assert(!stats.trace.candidates.some(c=>['snow','bramble'].includes(c.action.typeId)));assert.notEqual(AI.apply(probe,action),probe);
const out={source:archiveRules(),sourceReplay:hashState(raw),historicalRules:{rules:header.rules,hard:header.hard},transitionsVerified:events.length,rows,
 counterfactual:{turn:probe.turn,change:'Normalized duplicate historical fortress IDs and marked the human seat Hard; no economic or positional changes',action,stage:stats.constructionPolicy.delayStage,engineCalls:stats.engineCalls,economy:stats.economy,candidates:stats.trace.candidates},
 scope:'Recorded actions are historical verified facts. The current-policy probe is counterfactual, not a replay of the human intention and not a forced Bamboo imitation.'};
fs.writeFileSync('docs/ai/hard/early-control/human-review.json',JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({verified:events.length,builds:rows.map(r=>({turn:r.turn,ownTurn:r.ownTurn,laps:r.completedLaps,type:r.action.typeId||r.action.a,gold:r.gold,income:r.income,guards:r.tallGuards})),probe:action},null,2));
