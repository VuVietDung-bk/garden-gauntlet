// Re-evaluate every retained specialist cash state and audit board congestion.
// A legal action is not automatically a useful one: list gates, actual impact
// and inventory rather than labelling all cash above a threshold a failure.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{gunzipSync}=require('node:zlib');
const E=require('../../shared/engine'),AI=require('../../shared/ai'),Eris=require('../../shared/ai-eris'),D=require('../../shared/data');
const {createHash}=require('node:crypto');
const dir=process.argv[2];if(!dir)throw Error('Usage: node scripts/campaign/audit-eris.js EVIDENCE_DIRECTORY');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),rows=manifest.jobs.map(j=>path.join(dir,'rows',j.id+'.json.gz')).filter(f=>fs.existsSync(f)).map(f=>JSON.parse(gunzipSync(fs.readFileSync(f)))),holds=[],abnormal=[];
for(const row of rows.filter(r=>r.policy==='specialist')){
 for(const held of row.cash.holds){const s=held.state,p=s.players[s.current],before=JSON.stringify(s),stats={},a=AI.decide(s,{stats});assert.equal(JSON.stringify(s),before,'audit thinking mutated the snapshot');assert.equal(a.type,'endTurn',row.id+' no longer reproduces');const c=Eris._test.context(s),ord=Eris._test.ordnance(c);
  const farms=s.fortresses.filter(f=>f.owner===p.id&&(E.fortDef(f.type).income||0)>0),capacity=(s.config.passiveIncome||0)+farms.reduce((n,f)=>n+(E.fortDef(f.type).income||0),0);
  const cooldowns=Object.fromEntries(['wallnut','tallnut','chomper'].map(id=>[id,E.rechargeLeft(p,id)]));
  const spare=D.SUPPORT_ITEMS.filter(d=>!E.itemBuyBlock(s,d.id)).map(d=>({id:d.id,held:p.items[d.id]||0,cost:d.cost,stock:E.shopStockOf(p,d.id)}));
  const guardsReady=!E.plantBuildBlock(s,'wallnut')||!E.plantBuildBlock(s,'tallnut'),trapReady=!E.plantBuildBlock(s,'chomper'),missingHp=p.maxHp-p.hp,healGain=Math.min(60,missingHp);
  const reasons=[];if(!trapReady)reasons.push('Chomper '+E.plantBuildBlock(s,'chomper')+' ('+cooldowns.chomper+' own turns)');if(!guardsReady)reasons.push('Both Nuts unavailable; do not fund an unprotected permanent trap');if(capacity>=395)reasons.push('Producer capacity is at the 400 target; temporary disable can lower displayed income');if(c.horizon<6)reasons.push('Farm cannot recover its investment before the leading runner finishes');if(!E.shopStockOf(p,'rocket')&&!p.items.rocket)reasons.push('Rocket out of stock and inventory');if(!E.shopStockOf(p,'mine')&&!p.items.mine)reasons.push('Mine out of stock and inventory');if(missingHp<75)reasons.push('Missing HP does not meet the spare-cash repeat-heal trigger');else if(!p.items.heal&&!E.shopStockOf(p,'heal'))reasons.push('Useful healing is out of stock and inventory');
  const originalMax=ord.mines[0]?.score||0,ownMines=s.mines.filter(m=>m.owner===p.id);
  holds.push({jobId:row.id,turn:s.turn,gold:p.gold,freePlots:c.free.length,capacity,activeIncome:c.income,horizon:c.horizon,cooldowns,missingHp,healGain,producerCount:farms.length,foeDistances:c.foes.map(q=>({id:q.id,remaining:require('../../shared/ai-hard').remaining(s,q)})),sparePurchases:spare,reasons,inventory:p.items,bestRocket:ord.rockets[0]?{target:ord.rockets[0].f.id,type:ord.rockets[0].f.type,score:ord.rockets[0].score,useBlock:E.itemUseBlock(s,'rocket')}:null,bestMine:{score:originalMax,useBlock:E.itemUseBlock(s,'mine'),alreadyArmed:ownMines.length},offers:stats.offers,sourceState:'rows/'+row.id+'.json.gz → cash.holds turn '+s.turn});
 }
 if(row.auditState){const s=row.auditState;abnormal.push({jobId:row.id,durationClass:row.durationClass,turns:row.turns,status:row.status,freePlots:s.map.plots.length-s.fortresses.length,maxHeld:row.cash.maxHeld,zeroRoadChompers:row.traps.coverage[0],wrongPlants:Object.keys(row.plants).filter(id=>!['sunbud','twinsun','wallnut','tallnut','chomper'].includes(id)),actionCap:row.actionCap,sourceState:'rows/'+row.id+'.json.gz → auditState'});}
}
const totals=policy=>{const rs=rows.filter(r=>r.policy===policy),items={};for(const r of rs)for(const [id,n]of Object.entries(r.itemsUsed))items[id]=(items[id]||0)+n;return{games:rs.length,heldWarnings:rs.filter(r=>r.cash.holds.length).length,maxCash:Math.max(0,...rs.map(r=>r.cash.maxHeld)),plants:Object.fromEntries(['sunbud','twinsun','wallnut','tallnut','chomper'].map(id=>[id,rs.reduce((n,r)=>n+r.plants[id],0)])),itemsUsed:items,guardedTraps:rs.reduce((n,r)=>n+r.traps.guarded,0),trapsPlaced:rs.reduce((n,r)=>n+r.plants.chomper,0),trapsWiped:rs.reduce((n,r)=>n+r.traps.wipes,0),trapsBlocked:rs.reduce((n,r)=>n+r.traps.blocked,0),trapLossBeforeBite:rs.reduce((n,r)=>n+r.traps.removedBeforeFirstBite,0),mineFriendlyPlants:rs.reduce((n,r)=>n+r.mine.alliedLoss,0),mineEnemyPlants:rs.reduce((n,r)=>n+r.mine.enemyLoss,0)};};
const telemetry=[];
for(const row of rows.filter(r=>r.policy==='specialist')){
 const file=path.join(dir,'telemetry',row.id+'.json.gz');if(!fs.existsSync(file))continue;
 const t=JSON.parse(gunzipSync(fs.readFileSync(file)));assert.deepEqual(t.identity,manifest.identity);
 const traps=t.placements.filter(p=>p.type==='chomper'),exposed=traps.filter(p=>!p.guards.length);
 const fundedContinuations=exposed.filter(p=>p.reason.includes('one-use Discount')).map(p=>{
  const end=t.ends.find(e=>e.turn===p.turn),trap=end?.traps.find(f=>f.id===p.id);
  if(trap)assert(trap.guards.length,'Funded guard missing when the enemy gets a turn: '+row.id+' '+p.id);
  return {turn:p.turn,plotId:p.plotId,result:trap?'guarded-before-enemy-turn':end?'trap-no-longer-on-board':'no-End-turn-before-game-finished'};
 });
 telemetry.push({jobId:row.id,plants:Object.fromEntries(['sunbud','twinsun','wallnut','tallnut','chomper'].map(id=>[id,t.placements.filter(p=>p.type===id).length])),
  zeroRoad:traps.filter(p=>!p.roadCells.length).map(p=>({turn:p.turn,plotId:p.plotId})),
  exposed:exposed.map(p=>({turn:p.turn,plotId:p.plotId,reason:p.reason,alternatives:p.alternatives})),fundedContinuations,
  guardedAtFirstEnd:row.traps.guardedAtFirstEnd,exposedAtFirstEnd:row.traps.exposedAtFirstEnd,
  mineFriendlyValue:row.mine.alliedValue,mineEnemyValue:row.mine.enemyValue,
  source:'telemetry/'+row.id+'.json.gz'});
}
const evaluationSource=Object.fromEntries(Object.keys(manifest.identity).map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const report={schema:2,recorded:rows.length,registered:manifest.jobs.length,identity:manifest.identity,evaluationSource,scope:'All captured specialist >=4000-sun end-action states (at most the first two per game) and all retained long/congested audit states; thresholds trigger review, not pass/fail. Original exact snapshots stay in compressed rows. No seed exclusion. Cash decisions are re-evaluated against evaluationSource; primary outcomes belong to identity. Supplemental telemetry lists every exposed placement with its alternatives; first-End-turn protection distinguishes a coupon build order from an exposed battery.',specialist:totals('specialist'),filteredHard:totals('filtered-hard'),holds,abnormal,telemetry};
fs.writeFileSync(path.join(dir,'audit.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({recorded:rows.length,holds:holds.length,abnormal:abnormal.length,specialist:report.specialist},null,2));
