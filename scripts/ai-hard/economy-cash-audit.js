// Replay both long observations and explain EVERY high-cash pass, without policy edits.
const fs=require('node:fs'),assert=require('node:assert/strict');
const AI=require('../../shared/ai'),E=require('../../shared/engine'),D=require('../../shared/data');
const {run}=require('./economy-rework-benchmark'),{archiveRules}=require('./replay-rules');
const directory='docs/ai/hard/economy-rework/';
const scope=process.argv.find(a=>a.startsWith('--scope='))?.slice(8)||'abnormal';
assert(['normal','abnormal','team'].includes(scope));
const normal=scope!=='abnormal',report=scope==='normal'?'after-race-final':scope==='team'?'after-2v2-final':'after-abnormal';
const measured=JSON.parse(fs.readFileSync(directory+report+'.json'));
const references=normal?measured.rows.filter(r=>r.deliberations.some(d=>d.gold>=2000&&d.action?.type==='endTurn')):measured.rows;
assert.deepEqual(measured.source,archiveRules());
const original=AI.decide,rows=[],snapshots=[];let checks;
AI.decide=function(s,options){
 const p=s.players[s.current],watch=p.aiLevel==='hard'&&s.phase==='action'&&p.gold>=2000;
 if(watch)options.stats.trace=true;
 const action=original(s,options);
 if(watch&&action.type==='endTurn'){
  const owned=s.fortresses.filter(f=>f.owner===p.id),stats=options.stats;
  if(normal)snapshots.push(structuredClone(s));
  checks.push({actor:p.id,players:s.players.map(q=>({id:q.id,tile:q.tile,laps:q.laps,checkpoints:q.cpVisited,hp:q.hp,gold:q.gold})),turn:s.turn,gold:p.gold,hp:p.hp,effects:p.effects,shop:p.shopOwned,items:p.items,usedItem:p.usedItemThisTurn,
   freePlots:s.map.plots.filter(v=>!s.fortresses.some(f=>f.plotId===v.id)).length,
   ownedComposition:owned.reduce((a,f)=>(a[f.type]=(a[f.type]||0)+1,a),{}),
   plantAvailability:Object.fromEntries(D.FORTRESSES.map(d=>[d.id,E.plantBuildBlock(s,d.id)])),
   shelves:Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{stock:E.shopStockOf(p,d.id),restock:E.shopRestockIn(p,d.id),buyBlock:E.itemBuyBlock(s,d.id)}])),
   economy:stats.economy,engineCalls:stats.engineCalls,capped:stats.capped,
   reason:stats.economyDecision,trace:stats.trace});
 }
 return action;
};
try{
 for(const reference of references){checks=[];
  const r=run({suite:reference.suite,map:reference.map,seed:reference.seed,hardSeat:reference.hardSeat,...(scope==='team'?{mode:'2v2',swapped:reference.hardSeat===1}:{}),policy:'after',chance:reference.chance,laps:normal?2:8,turnLimit:normal?undefined:900});
  assert.equal(r.outcome.finalHash,reference.outcome.finalHash,'Tracing changed a long match');
  assert.equal(checks.length,reference.deliberations.filter(d=>d.gold>=2000&&d.action?.type==='endTurn').length);
  rows.push({id:r.id,outcome:r.outcome,checks});console.log(r.id+': '+checks.length+' high-cash passes reproduced');
 }
}finally{AI.decide=original;}
fs.writeFileSync(directory+(normal?scope+'-cash-audit.json':'cash-audit.json'),JSON.stringify({source:archiveRules(),passed:true,scope:normal?'All >=2000-sun endTurn decisions in the final '+report+' report; exact match hashes reproduced.':'All >=2000-sun endTurn decisions in the two 900-turn, eight-lap abnormal observations; exact match hashes reproduced. This is behavioral review, not a strength gate.',rows},null,2)+'\n');

if(normal)fs.writeFileSync(directory+scope+'-cash-states.json.gz',require('node:zlib').gzipSync(JSON.stringify({source:archiveRules(),states:snapshots})));
