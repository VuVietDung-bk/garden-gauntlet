const fs=require('node:fs'),assert=require('node:assert/strict'),D=require('../../shared/data'),{createHash}=require('node:crypto');
const {archiveRules}=require('./replay-rules');
const dir='docs/ai/hard/early-control/',read=n=>JSON.parse(fs.readFileSync(dir+n+'.json'));
const control=read('control').source,candidate=read('candidate').source,gaps={snow:6,goopea:6,witch:6,bramble:4};
assert.deepEqual(archiveRules(),candidate);assert.deepEqual(control.rules,candidate.rules);
const mean=a=>a.length?a.reduce((n,v)=>n+v,0)/a.length:null,key=r=>[r.map,r.seed,r.hardSeat,r.mode,r.laps].join(':'),valid=r=>r.durationClass==='accepted'&&!!r.outcome.winnerLevel;
const metric=rows=>({n:rows.length,wins:rows.filter(r=>r.outcome.winnerLevel==='hard').length,accepted:rows.filter(valid).length,winsAccepted:rows.filter(r=>valid(r)&&r.outcome.winnerLevel==='hard').length,short:rows.filter(r=>r.durationClass==='short').length,long:rows.filter(r=>r.durationClass==='long').length,timeouts:rows.filter(r=>!r.outcome.winnerLevel).length});
function compare(name,n,laps){
 const before=read('before-'+name),after=read('after-'+name);assert.deepEqual(before.source,control);assert.deepEqual(after.source,candidate);assert.equal(before.rows.length,n);assert.equal(after.rows.length,n);
 const old=new Map(before.rows.map(r=>[key(r),r]));assert.equal(old.size,n);assert.equal(new Set(after.rows.map(key)).size,n);
 const observations={status:0,snow:0,bramble:0,earlyDelayBefore:0,earlyDelayAfter:0,earlySunBefore:0,earlySunAfter:0,batteries:0,minePea:0,spacingViolations:0,batteryViolations:0,invalidIntents:0,turnActionGuardHits:0};
 for(const r of after.rows){const b=old.get(key(r));assert(b);assert.equal(r.laps,laps);assert.equal(r.mode,'race');assert.equal(r.chance,'native');assert.equal(r.size,4);assert.deepEqual(r.source,candidate);assert.deepEqual(b.source,control);assert.deepEqual(b.window,r.window);
  for(const [which,row]of [['Before',b],['After',r]]){assert.equal(row.outcome.rejections,0);assert.equal(row.outcome.capHits,0);assert.equal(row.constructionRejected,0);
   for(const build of row.builds)if(['snow','bramble'].includes(build.type)){assert(build.delayStage?.applicable);assert.equal(build.delayStage.targetLaps,laps);if(!build.delayStage.enabled){observations['earlyDelay'+which]++;observations['earlySun'+which]+=build.cost;}}
  }
  for(const build of r.builds){if(gaps[build.type]){assert(Object.hasOwn(build,'nearestStatusGap'));assert(build.nearestStatusGap===null||build.nearestStatusGap>=gaps[build.type]);observations.status++;if(['snow','bramble'].includes(build.type))observations[build.type]++;}
   if(typeof build.batteryTallCovered==='boolean'){assert(build.batteryTallCovered);observations.batteries++;}if(build.type==='pea'){assert(build.construction?.mineBlock);observations.minePea++;}}
 }
 assert.equal(observations.earlyDelayAfter,0);
 const paired=after.rows.filter(r=>valid(r)&&valid(old.get(key(r))));
 const plants=D.FORTRESSES.map(d=>({id:d.id,name:d.name,before:mean(paired.map(r=>old.get(key(r)).builds.filter(b=>b.type===d.id).length)),after:mean(paired.map(r=>r.builds.filter(b=>b.type===d.id).length)),before30:mean(paired.map(r=>old.get(key(r)).builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length)),after30:mean(paired.map(r=>r.builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length))}));
 const economy=rows=>({income30:mean(rows.flatMap(r=>r.milestones.filter(m=>m.level==='hard'&&m.ownTurn===30).map(m=>m.income))),shopOpens:rows.reduce((n,r)=>n+r.shops.filter(s=>s.level==='hard').length,0),shopOwnTurn:mean(rows.flatMap(r=>r.shops.filter(s=>s.level==='hard').map(s=>s.ownTurn)))});
 // Formation objects include Medium seats: select the actual Hard seat explicitly.
 const economic=rows=>({...economy(rows),peakCoveredDamage:mean(rows.map(r=>r.formations[r.hardSeat]?.rocketCovered||0))});
 return{before:metric(before.rows),after:metric(after.rows),jointAccepted:paired.length,pairedBefore:metric(paired.map(r=>old.get(key(r)))),pairedAfter:metric(paired),observations,plants,economy:{before:economic(paired.map(r=>old.get(key(r)))),after:economic(paired)}};
}
const race=compare('race',32,2),oneLap=compare('one-lap',8,1);
const historical=JSON.parse(fs.readFileSync('docs/ai/hard/bramble-spacing/after-race.json'));assert.deepEqual(historical.source,control);
const oldRows=read('before-race').rows,archived=new Map(historical.rows.map(r=>[[r.map,r.seed,r.hardSeat].join(':'),r]));
for(const r of oldRows){const old=archived.get([r.map,r.seed,r.hardSeat].join(':'));assert(old);assert.deepEqual(r.outcome,old.outcome);}
const human=read('human-review'),cache=JSON.parse(fs.readFileSync('docs/ai/hard/bramble-spacing/human-comparison.json'));assert.equal(human.transitionsVerified,2008);assert.equal(cache.verifiedTransitions,2008);
const medium=read('after-race').rows.filter(r=>r.map==='medium'&&valid(r));assert(medium.every(r=>Math.ceil((r.outcome.turns-r.hardSeat)/4)>=30));
const humanComparison={source:candidate,games:medium.length,meanOwnTurns:mean(medium.map(r=>Math.ceil((r.outcome.turns-r.hardSeat)/4))),income30:mean(medium.flatMap(r=>r.milestones.filter(m=>m.level==='hard'&&m.ownTurn===30).map(m=>m.income))),humanOwnTurns:64,humanIncome30:185,plants:D.FORTRESSES.map(d=>({id:d.id,name:d.name,human:cache.human.builds.filter(b=>b.type===d.id).length,hard:mean(medium.map(r=>r.builds.filter(b=>b.type===d.id).length)),human30:cache.human.builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length,hard30:mean(medium.map(r=>r.builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length))}))};
for(const file of ['regressions','bramble-regressions','status-regressions','cache-regressions','mine-regressions','core-parity','resume-regressions']){const data=read(file);assert.deepEqual(data.source,candidate);if(file==='mine-regressions')assert.equal(data.transitionsVerified,2008);else assert(data.passed);}
const browser=read('browser-dispatch');assert.deepEqual(browser.errors,[]);for(const [file,hash]of Object.entries(browser.source))assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash);
const report={control,candidate,race,oneLap,observerParity:{games:32,fullOutcomesIdentical:true},humanComparison,
 semantics:'80 games: 32 paired two-lap diagnostic matches and 8 paired one-lap smoke matches. Original RNG, same map/seed/seat/config across policies. Counts include replacements; plant means use joint accepted pairs. One-lap sample is too small for a strength conclusion. Previously viewed seeds are not held-out evidence. The human game has mixed AI opposition; composition comparison is descriptive only. Survival/2v2 strength was not remeasured; regression fixtures cover their gating semantics.'};
fs.writeFileSync(dir+'summary.json',JSON.stringify(report,null,2)+'\n');
let table='| Cây | Trước | Sau | Trước, 30 lượt đầu | Sau, 30 lượt đầu |\n| --- | ---: | ---: | ---: | ---: |\n';for(const p of race.plants)table+='| '+p.name+' | '+[p.before,p.after,p.before30,p.after30].map(n=>n.toFixed(2)).join(' | ')+' |\n';
fs.writeFileSync(dir+'plant-means.md','# Số lần trồng trung bình mỗi Hard/ván Race\n\n'+race.jointAccepted+' cặp hai lap cùng trong khoảng thời lượng; gồm cả trồng bù, Medium/Large cùng tám nhóm seed. Cột 30 lượt đầu dùng cùng mẫu. Không dùng bảng này làm quota.\n\n'+table+'\n[Phương pháp và so với người chơi](README.md).\n');
let humanTable='| Cây | NguyenLong | Hard/ván | NguyenLong, 30 lượt đầu | Hard, 30 lượt đầu |\n| --- | ---: | ---: | ---: | ---: |\n';for(const p of humanComparison.plants)humanTable+='| '+p.name+' | '+p.human+' | '+p.hard.toFixed(2)+' | '+p.human30+' | '+p.hard30.toFixed(2)+' |\n';
fs.writeFileSync(dir+'human-comparison.md','# So cách phân bổ cây trên cùng map Medium\n\nMột ván NguyenLong 64 lượt cá nhân, '+medium.length+' ván Hard hợp lệ trung bình '+humanComparison.meanOwnTurns.toFixed(2)+' lượt. Người chơi đấu ba cấp AI khác nhau; Hard đấu ba Medium. Không quy chênh số cây thành thắng/thua cùng điều kiện.\n\n'+humanTable+'\n[Replay đã xác minh và probe tách riêng](human-review.json).\n');
fs.writeFileSync(dir+'verification.json',JSON.stringify({source:candidate,passed:true,games:80,observerParity:32,timingViolations:0,spacingViolations:0,batteryViolations:0,invalidIntents:0,turnActionGuardHits:0,checks:['regressions','bramble-regressions','status-regressions','cache-regressions','mine-regressions','core-parity','browser-dispatch','resume-regressions']},null,2)+'\n');
console.log(JSON.stringify({race:{before:race.before,after:race.after,jointAccepted:race.jointAccepted,observations:race.observations,economy:race.economy},oneLap:{before:oneLap.before,after:oneLap.after,observations:oneLap.observations},plants:race.plants.filter(p=>['snow','bramble','witch','cattail','repeater','torch'].includes(p.id)),humanComparison},null,2));
