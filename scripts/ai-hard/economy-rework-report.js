const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),{archiveRules}=require('./replay-rules');
const dir='docs/ai/hard/economy-rework/';
const read=name=>JSON.parse(fs.readFileSync(dir+name+'.json'));
const beforeSource=read('before').source,current=archiveRules();
const before=[...read('before-work-composition').rows,...read('before-holdout-shared-ffa-full').rows];
const afterReport=read('after-race-final'),after=afterReport.rows;
assert.deepEqual(afterReport.source,current);assert.equal(before.length,64);assert.equal(after.length,64);
assert.deepEqual(current.rules,beforeSource.rules);
for(const r of after)assert.deepEqual(r.source,current);
const key=r=>[r.suite,r.map,r.seed,r.hardSeat].join(':');
const oldMap=new Map(before.map(r=>[key(r),r]));
assert.equal(oldMap.size,64);assert(after.every(r=>oldMap.has(key(r))));
const complete=r=>r.outcome.winnerLevel&&r.durationClass==='accepted';
const paired=after.filter(r=>complete(r)&&complete(oldMap.get(key(r))));
const raceOld=paired.map(r=>oldMap.get(key(r))),raceNew=paired;
const survivalOld=read('before-survival-final').rows,survivalNew=read('after-survival-final').rows;
for(const r of survivalNew)assert.deepEqual(r.source,current);
const mean=a=>a.length?a.reduce((a,b)=>a+b,0)/a.length:null;
const median=a=>{if(!a.length)return null;const s=a.slice().sort((a,b)=>a-b);return(s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2;};
function count(rows,type,level){
 if(level==='hard')return mean(rows.map(r=>r.builds.filter(b=>b.type===type).length));
 return mean(rows.map(r=>Object.entries(r.counts).filter(([k])=>Number(k.split(':')[0])!==r.hardSeat&&k.split(':')[1]===type).reduce((n,[,v])=>n+v,0)/3));
}
function outcomes(rows){const good=rows.filter(complete);return{total:rows.length,hardWinsAll:rows.filter(r=>r.outcome.winnerLevel==='hard').length,mediumWinsAll:rows.filter(r=>r.outcome.winnerLevel==='medium').length,timeouts:rows.filter(r=>!r.outcome.winnerLevel).length,accepted:good.length,hardWins:good.filter(r=>r.outcome.winnerLevel==='hard').length,mediumWins:good.filter(r=>r.outcome.winnerLevel==='medium').length,long:rows.filter(r=>r.durationClass==='long').length,short:rows.filter(r=>r.durationClass==='short').length};}
function survivalOutcomes(rows){return{total:rows.length,hardWins:rows.filter(r=>r.outcome.winnerLevel==='hard').length,mediumWins:rows.filter(r=>r.outcome.winnerLevel==='medium').length,timeouts:rows.filter(r=>!r.outcome.winnerLevel).length};}
function economy(rows){
 const milestones={};for(const turn of [10,20,30,40,60,100]){
  const a=rows.flatMap(r=>r.milestones.filter(m=>m.ownTurn===turn&&m.level==='hard'));
  milestones[turn]={n:a.length,meanIncome:mean(a.map(m=>m.income)),medianIncome:median(a.map(m=>m.income))};
 }
 const shops=rows.flatMap(r=>r.shops.filter(s=>s.level==='hard'));
 return{milestones,shopsOpened:shops.length,total:rows.length,medianShopOwnTurn:median(shops.map(s=>s.ownTurn)),meanIncomeAtShop:mean(shops.map(s=>s.income)),highCashPasses:rows.flatMap(r=>r.deliberations.filter(d=>d.gold>=2000&&d.action?.type==='endTurn')).length};
}
function launchers(rows){const b=rows.flatMap(r=>r.builds.filter(b=>b.type==='cactus')),lost=rows.flatMap(r=>(r.launcherLosses||[]).filter(b=>b.level==='hard'));
 const observed=rows.every(r=>r.launcherLosses),shielded=b.every(x=>typeof x.protectedOnBuild==='boolean');
 return{built:b.length,protectedOnBuild:shielded?b.filter(b=>b.protectedOnBuild).length:null,removed:observed||!b.length?lost.length:null,lostBeforeOneOwnRound:observed||!b.length?lost.filter(b=>b.rounds<1).length:null,meanShotsOfDestroyed:observed?mean(lost.map(b=>b.shots)):null};}
const plants=D.FORTRESSES.map(d=>({id:d.id,name:d.name,raceBefore:count(raceOld,d.id,'hard'),raceAfter:count(raceNew,d.id,'hard'),raceMedium:count(raceNew,d.id,'medium'),survivalBefore:count(survivalOld,d.id,'hard'),survivalAfter:count(survivalNew,d.id,'hard'),survivalMedium:count(survivalNew,d.id,'medium')}));
const quality={};for(const name of ['before-validation-final','after-validation-final','before-survival-final','after-survival-final']){
 const d=read(name),rows=d.rows;assert(rows.every(r=>r.formations),'Formation instrumentation required: '+name);
 quality[name]={n:rows.length,hard:{},medium:{}};
 for(const level of ['hard','medium'])for(const metric of ['potential','ready','rocketCovered']){
  quality[name][level][metric]=mean(rows.flatMap(r=>Object.entries(r.formations).filter(([s])=>(Number(s)===r.hardSeat)===(level==='hard')).map(([,v])=>v[metric])));
 }
 quality[name].puffSameOwnerRebuilds=rows.flatMap(r=>r.puffRenewals.filter(p=>p.level==='hard')).reduce((a,p)=>(a[p.now]=(a[p.now]||0)+1,a),{});
 quality[name].launcherShots=mean(rows.flatMap(r=>(r.launcherLifetimes||[]).filter(l=>l.level==='hard').map(l=>l.shots)));
}
const nativeOldReport=read('before-validation-final'),nativeNewReport=read('after-validation-final');
const nativeOld=nativeOldReport.rows,nativeNew=nativeNewReport.rows;
assert.equal(nativeOld.length,32);assert.equal(nativeNew.length,32);
assert.deepEqual(nativeOldReport.source,beforeSource);assert.deepEqual(nativeNewReport.source,current);
const nativeMap=new Map(nativeOld.map(r=>[key(r),r]));
const registered=read('seeds').seeds,fresh=read('validation-seeds').seeds;
assert.equal(registered.length,16);assert.equal(fresh.length,8);
assert(fresh.every(s=>!registered.some(r=>r.seed===s.seed)),'Validation seeds must be disjoint');
const nativePairs=nativeNew.filter(r=>complete(r)&&complete(nativeMap.get(key(r))));
const comparableCash={before:0,after:0,commonOwnerUpkeeps:0};
for(const n of after){const b=oldMap.get(key(n)),turn=Math.floor(Math.min(b.outcome.turns,n.outcome.turns)/4);comparableCash.commonOwnerUpkeeps+=turn;
 for(const [policy,row] of [['before',b],['after',n]])comparableCash[policy]+=row.deliberations.filter(d=>d.ownTurn<=turn&&d.gold>=2000&&d.action?.type==='endTurn').length;
}
const checks={};for(const name of ['regressions','formation-regressions','cache-regressions','core-parity']){const r=read(name);assert.deepEqual(r.source,current);checks[name]={passed:r.passed,checks:Array.isArray(r.checks)?r.checks.length:r.checks};}
const secondary={};for(const name of ['before-2v2-final','after-2v2-final','after-duel-final','after-abnormal'])if(fs.existsSync(dir+name+'.json')){
 const d=read(name);assert.deepEqual(d.source,name.startsWith('before')?beforeSource:current);
 secondary[name]={total:d.rows.length,hardWins:d.rows.filter(r=>r.outcome.winnerLevel==='hard').length,timeouts:d.rows.filter(r=>!r.outcome.winnerLevel).length,
 outcomes:d.rows.map(r=>({id:r.id,turns:r.outcome.turns,winner:r.outcome.winnerLevel,duration:r.durationClass,rejections:r.outcome.rejections,capHits:r.outcome.capHits,final:r.final})),economy:economy(d.rows)};
}
const report={source:current,control:beforeSource,protocol:afterReport.protocol,randomSeedGroups:16,
 race:{before:outcomes(before),after:outcomes(after),jointAccepted:paired.length,pairedBefore:outcomes(raceOld),pairedAfter:outcomes(raceNew),bySuite:Object.fromEntries(['work','holdout'].map(s=>[s,{before:outcomes(before.filter(r=>r.suite===s)),after:outcomes(after.filter(r=>r.suite===s))}]))},
 economy:{before:economy(before),after:economy(after),commonPrefixHighCashPasses:comparableCash},survival:{before:survivalOutcomes(survivalOld),after:survivalOutcomes(survivalNew)},
 launchers:{raceBefore:launchers(raceOld),raceAfter:launchers(raceNew),survivalBefore:launchers(survivalOld),survivalAfter:launchers(survivalNew)},
 plants,quality,checks,secondary,
 validation:{before:outcomes(nativeOld),after:outcomes(nativeNew),jointAccepted:nativePairs.length,pairedBefore:outcomes(nativePairs.map(r=>nativeMap.get(key(r)))),pairedAfter:outcomes(nativePairs)},
 semantics:{racePlants:'Only the SAME map/seed/seat games accepted in BOTH policies. Successful builds, including replacements; one Hard per game.',mediumPlants:'Per individual Medium in the after-policy games: divide each game total by three; not the three-bot sum.',survivalPlants:'All sixteen completed 1-Hard/3-Medium Survival games per policy. No lap-duration strength filter applied to Survival.',quality:'Matched native-RNG validation (32 per policy) and matched shared-chance Survival (16 per policy). Average of each individual bot maximum geometric burst during its turns: potential ignores cooldown, ready requires cooldown zero, rocketCovered uses engine shield interception. Excludes global shots and poison-over-time; does not guarantee all guns fire against an arbitrary route.',timeouts:'Primary Race stops immediately outside the allowed map-scaled human duration window. Long games are kept in counts and require behavioral audit, not silently discarded.',puff:'Final formation instrumentation starts only after owner upkeep actually expires a Puff, then records the first later rebuild by that same owner on the plot. An opponent may occupy it in between. Counts do not establish immediate renewal on the next decision; read the contextual placement audit. Older primary puffRenewals fields are not used as exact-expiry evidence.'}};
fs.writeFileSync(dir+'summary.json',JSON.stringify(report,null,2)+'\n');
const f=x=>x===null?'—':x.toFixed(2);
let table='| Cây | Race cũ | Race mới | Medium/bot | Survival cũ | Survival mới | Medium/bot |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |\n';
for(const p of plants)table+='| '+p.name+' | '+['raceBefore','raceAfter','raceMedium','survivalBefore','survivalAfter','survivalMedium'].map(k=>f(p[k])).join(' | ')+' |\n';
fs.writeFileSync(dir+'plant-means.md','# Trung bình số lần trồng thành công mỗi bot trong một ván\n\nRace: '+paired.length+' cặp cùng map/seed/ghế, đều kết thúc trong khoảng thời lượng chấp nhận được ở cả hai policy. Survival: 16 ván mỗi policy. Medium là **một bot**, không cộng cả ba. Tính cả trồng bù và cây dùng một lần; số lượng chưa tự nó chứng minh hiệu quả.\n\n'+table+'\n[Dữ liệu và định nghĩa](summary.json).\n');
console.log(JSON.stringify({race:report.race,economy:report.economy,validation:report.validation,survival:report.survival,launchers:report.launchers,quality:report.quality},null,2));
