// Explain real cheap-plant decisions on two predetermined Work cases, not a strength sample.
const fs=require('node:fs'),assert=require('node:assert/strict');
const AI=require('../../shared/ai'),E=require('../../shared/engine');
const {run}=require('./economy-rework-benchmark'),{archiveRules}=require('./replay-rules');
const measured=JSON.parse(fs.readFileSync('docs/ai/hard/economy-rework/after-race-final.json'));
const original=AI.decide,rows=[];let audit;
AI.decide=function(s,options){
 const watch=s.players[s.current].aiLevel==='hard'&&s.phase==='action';
 if(watch)options.stats.trace=true;
 const a=original(s,options),round=Math.floor((s.turn-1)/s.players.length)+1;
 if(watch&&a.type==='build'&&['pea','snow','puff'].includes(a.typeId)&&round>=30&&audit.length<18){
  const stats=options.stats,p=s.players[s.current],plot=s.map.plots.find(p=>p.id===a.plotId);
  const covered=E.previewCoverage(s,plot,a.typeId,a.facing,p.id);
  const role=stats.mineDenial?'mine-denial':stats.trace.placements.find(o=>JSON.stringify(o.action)===JSON.stringify(a))?.threatClass;
  const strategic=new Map(stats.trace.lanes.flatMap(l=>l.entries.map(e=>[e.tile,{finish:e.finish,checkpoint:e.checkpoint,hazards:e.hazards}])));
  audit.push({turn:s.turn,ownTurn:round,action:a,gold:p.gold,income:stats.income,role,
   economicDecision:stats.economyDecision,freePlots:s.map.plots.length-s.fortresses.length,
   stronger:Object.fromEntries(['repeater','cattail','witch','goopea'].map(type=>[type,{block:E.plantBuildBlock(s,type),recharge:E.rechargeLeft(p,type),cost:E.fortressCost(s,p.id,type)}])),
   coverage:covered.map(id=>({id,type:s.tileType[id],objective:strategic.get(id)})),
   nearby:s.fortresses.filter(f=>Math.max(Math.abs(f.x-plot.x),Math.abs(f.y-plot.y))<=2).map(f=>({type:f.type,owner:f.owner,x:f.x,y:f.y,shield:E.shieldLeftOf(f)})),
   offers:stats.trace.candidates.map(c=>({action:c.action,score:c.score,preference:c.preference,components:c.components}))});
 }
 return a;
};
try{
 for(const spec of [{suite:'work',map:'medium',seed:347216367,hardSeat:0},{suite:'work',map:'large',seed:397134052,hardSeat:0}]){
  audit=[];const r=run({...spec,policy:'after'}),golden=measured.rows.find(m=>m.map===spec.map&&m.seed===spec.seed&&m.hardSeat===spec.hardSeat);
  assert.equal(r.outcome.finalHash,golden.outcome.finalHash,'Tracing changed the actual match');
  rows.push({...spec,outcome:r.outcome,checks:audit});
 }
}finally{AI.decide=original;}
fs.writeFileSync('docs/ai/hard/economy-rework/placement-audit.json',JSON.stringify({source:archiveRules(),passed:true,scope:'Purposeful audit of two predetermined Work cases, replay hashes matched and outcomes reported; not a randomized strength estimate.',rows},null,2)+'\n');
console.log('Placement audit reproduced two exact matches and captured '+rows.reduce((n,r)=>n+r.checks.length,0)+' real decisions.');
