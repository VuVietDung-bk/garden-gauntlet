const fs=require('node:fs'),assert=require('node:assert/strict'),D=require('../../shared/data');
const {archiveRules}=require('./replay-rules');
const requested=process.argv.find(a=>a.startsWith('--dir='))?.slice(6);
const dir=(requested||'docs/ai/hard/guard-experiment').replace(/\/$/,'')+'/';
const aliases=fs.existsSync(dir+'control-reports.json')?JSON.parse(fs.readFileSync(dir+'control-reports.json')):{};
const read=n=>JSON.parse(fs.readFileSync(aliases[n]?require('node:path').resolve(dir,aliases[n]):dir+n+'.json'));
const control=read('control').source,candidate=read('candidate').source;
assert.deepEqual(archiveRules().rules,candidate.rules);assert.deepEqual(control.rules,candidate.rules);
const equivalence=fs.existsSync(dir+'equivalence.json')?read('equivalence'):null;
if(equivalence){
 assert(equivalence.passed);assert.deepEqual(equivalence.source,candidate);assert.deepEqual(equivalence.unchangedModes,['race','2v2']);
 const sourceText=s=>JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('docs/ai/hard/rules/'+s.bundle+'.json.gz'))).files['shared/ai-hard.js'];
 let reduced=sourceText(candidate);for(const chunk of equivalence.removeChunks){assert(reduced.includes(chunk));reduced=reduced.replace(chunk,'');}
 assert.equal(reduced,sourceText(equivalence.previousSource),'Non-Survival equivalence does not match complete archived sources');
}
const evidenceSource=mode=>equivalence&&mode!=='survival'?equivalence.previousSource:candidate;
const heavy=new Set(D.FORTRESSES.filter(d=>d.cost>=175&&!d.income&&!d.global&&!d.resetAll&&d.category!=='wall').map(d=>d.id));
const mean=a=>a.length?a.reduce((n,v)=>n+v,0)/a.length:null;
const med=a=>{const b=a.slice().sort((a,b)=>a-b);return b.length?(b[Math.floor((b.length-1)/2)]+b[Math.ceil((b.length-1)/2)])/2:null;};
const key=r=>[r.map,r.seed,r.hardSeat].join(':');
const accepted=r=>!!r.outcome.winnerLevel&&(r.mode==='survival'||r.durationClass==='accepted');
function metric(rows){
 const builds=rows.flatMap(r=>r.builds),h=builds.filter(b=>heavy.has(b.type)),bananas=builds.filter(b=>b.type==='cactus');
 const good=rows.filter(accepted),shops=rows.flatMap(r=>r.shops.filter(s=>s.level==='hard'));
 const gates=rows.flatMap(r=>r.turnGates),formations=rows.flatMap(r=>r.final.filter(p=>p.level==='hard').map(p=>r.formations[p.seat]));
 const income=rows.flatMap(r=>r.milestones.filter(m=>m.ownTurn===30&&m.level==='hard'));
 const statuses=builds.filter(b=>Object.hasOwn(b,'nearestStatusGap')),batteries=builds.filter(b=>typeof b.batteryTallCovered==='boolean');
 const peas=builds.filter(b=>b.type==='pea'),peaKnown=peas.every(b=>typeof b.construction?.mineBlock==='boolean');
 return{games:rows.length,hardWinsAll:rows.filter(r=>r.outcome.winnerLevel==='hard').length,mediumWinsAll:rows.filter(r=>r.outcome.winnerLevel==='medium').length,
  timeouts:rows.filter(r=>!r.outcome.winnerLevel).length,accepted:good.length,hardWinsAccepted:good.filter(r=>r.outcome.winnerLevel==='hard').length,
  short:rows.filter(r=>r.durationClass==='short').length,long:rows.filter(r=>r.durationClass==='long').length,
  heavy:{total:h.length,guarded:h.filter(b=>b.protectedOnBuild).length,exposed:h.filter(b=>!b.protectedOnBuild).length,guardedFraction:h.length?h.filter(b=>b.protectedOnBuild).length/h.length:null},
  peaTotal:peas.length,statusPlacements:{observed:statuses.length,conflicts:statuses.length?statuses.filter(b=>typeof b.nearestStatusGap==='number'&&b.nearestStatusGap<6).length:null},
  batteryPlacements:{observed:batteries.length,covered:batteries.filter(b=>b.batteryTallCovered).length,violations:batteries.length?batteries.filter(b=>!b.batteryTallCovered).length:null},
  ordinaryPea:peaKnown?peas.filter(b=>!b.construction.mineBlock).length:null,minePea:peaKnown?peas.filter(b=>b.construction.mineBlock).length:null,
  bananas:{total:bananas.length,guarded:bananas.filter(b=>b.protectedOnBuild).length,shots:mean(rows.flatMap(r=>r.launcherLifetimes.filter(l=>l.level==='hard').map(l=>l.shots)))},
  burst:Object.fromEntries(['potential','ready','rocketCovered'].map(k=>[k,mean(formations.map(f=>f[k]))])),
  turnGate:{observations:gates.length,open:gates.filter(g=>g.allowUnguarded).length,fraction:gates.length?gates.filter(g=>g.allowUnguarded).length/gates.length:null},
  income30:{n:income.length,mean:mean(income.map(m=>m.income))},shop:{opened:shops.length,medianOwnTurn:med(shops.map(s=>s.ownTurn))},
  highCashEndTurns:rows.flatMap(r=>r.deliberations.filter(d=>d.gold>=2000&&d.action?.type==='endTurn')).length};
}
function counts(rows){return D.FORTRESSES.map(d=>({id:d.id,name:d.name,mean:mean(rows.map(r=>r.builds.filter(b=>b.type===d.id).length/r.final.filter(p=>p.level==='hard').length))}));}
const modes={};let games=0;
for(const mode of ['race','survival','team']){
 const before=read('before-'+mode),after=read('after-'+mode);assert.deepEqual(before.source,control);assert.deepEqual(after.source,evidenceSource(mode));
 assert.equal(before.rows.length,mode==='race'?32:mode==='survival'?16:8);assert.equal(before.rows.length,after.rows.length);
 const old=new Map(before.rows.map(r=>[key(r),r]));assert(after.rows.every(r=>old.has(key(r))));
 for(const report of [before,after])for(const r of report.rows){assert.deepEqual(r.source,report.source);assert.equal(r.outcome.rejections,0);assert.equal(r.outcome.capHits,0);}
 for(const r of after.rows){assert.equal(r.constructionRejected,0);for(const b of r.builds){if(b.type==='pea')assert(b.construction?.mineBlock);if(heavy.has(b.type)&&!b.protectedOnBuild)assert(b.construction?.allowUnguarded);if(requested){if(['snow','goopea','witch'].includes(b.type)){assert(Object.hasOwn(b,'nearestStatusGap'));assert(b.nearestStatusGap===null||b.nearestStatusGap>=6);}assert.notEqual(b.batteryTallCovered,false);}}}
 const paired=after.rows.filter(r=>accepted(r)&&accepted(old.get(key(r))));
 modes[mode]={measuredAfterSource:after.source,before:metric(before.rows),after:metric(after.rows),jointAccepted:paired.length,
  pairedBefore:metric(paired.map(r=>old.get(key(r)))),pairedAfter:metric(paired),
  plantsBefore:counts(mode==='survival'?before.rows:paired.map(r=>old.get(key(r)))),plantsAfter:counts(mode==='survival'?after.rows:paired),
  cases:after.rows.map(r=>({id:r.id,outcome:r.outcome,duration:r.durationClass}))};
 games+=before.rows.length+after.rows.length;
}
assert.equal(games,112);
let validation;
if(fs.existsSync(dir+'after-validation.json')){
 const b=read('before-validation'),a=read('after-validation');assert.deepEqual(b.source,control);assert.deepEqual(a.source,evidenceSource('race'));assert.equal(b.rows.length,16);assert.equal(a.rows.length,16);
 for(const r of a.rows){assert.deepEqual(r.source,a.source);assert.equal(r.outcome.rejections,0);assert.equal(r.outcome.capHits,0);assert.equal(r.constructionRejected,0);for(const f of r.builds){assert(f.nearestStatusGap==null||f.nearestStatusGap>=6);assert.notEqual(f.batteryTallCovered,false);if(f.type==='pea')assert(f.construction?.mineBlock);}}
 const old=new Map(b.rows.map(r=>[key(r),r])),paired=a.rows.filter(r=>accepted(r)&&accepted(old.get(key(r))));
 validation={measuredAfterSource:a.source,before:metric(b.rows),after:metric(a.rows),jointAccepted:paired.length,pairedBefore:metric(paired.map(r=>old.get(key(r)))),pairedAfter:metric(paired)};
 games+=b.rows.length+a.rows.length;
}
const report={control,candidate,nonSurvivalEquivalence:equivalence?{passed:true,evidenceSource:equivalence.previousSource,method:equivalence.method}:undefined,passed:true,games,validation,spacing:requested?{types:['snow','goopea','witch'],minimumRoadGap:6,batteryRequiresTallnut:true}:undefined,heavyTypes:[...heavy],modes,
 semantics:{chance:'One public deterministic 20% gate per map/seat/turn, stable across plots, buying and search; this is not a quota of 20% of successful heavy builds. Selection and multiple builds per open turn can raise the observed exposed-build fraction.',peashooter:'Only an explicit Mine-denial plan can authorize Pea; no ordinary Pea build offers. The existing Mine-denial planner covers Race/2v2.',plants:'Successful builds per Hard bot including replacements. Race/team plant means use only the same map/seed/seat pairs accepted under both policies; Survival uses all completed games.',burst:'Average per-bot maximum geometric direct-damage burst during each game, excluding global/poison. Ready requires cooldown zero; rocketCovered means individual plants have Nut interception, not immunity to multiple Rockets or Mine.',strength:requested?'Eight previously observed diagnostic groups with archived b6 controls, plus four fresh validation groups registered before this revision. Native RNG, broad built-in maps. Report validation separately; not a new 1000-game acceptance.':'New eight random seed groups, original engine RNG, broad built-in maps. Multiple seats share seeds; small experiment, not a new 1000-game acceptance.'}};
fs.writeFileSync(dir+'summary.json',JSON.stringify(report,null,2)+'\n');
let table='| Cây | Race nền | Race thử | Survival nền | Survival thử | 2v2 nền/bot | 2v2 thử/bot |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |\n';
for(const d of D.FORTRESSES){const vals=[];for(const mode of ['race','survival','team'])for(const policy of ['Before','After'])vals.push(modes[mode]['plants'+policy].find(p=>p.id===d.id).mean);table+='| '+d.name+' | '+vals.map(v=>v===null?'—':v.toFixed(2)).join(' | ')+' |\n';}
fs.writeFileSync(dir+'plant-means.md','# Số lần trồng thành công trung bình mỗi Hard/ván\n\nRace: '+modes.race.jointAccepted+' cặp cùng hợp lệ. Survival: 16 ván mỗi bản. 2v2: '+modes.team.jointAccepted+' cặp cùng hợp lệ; mỗi bot, không cộng hai đồng đội. Tính cả trồng bù và cây dùng một lần.\n\n'+table+'\n[Phương pháp và giới hạn](README.md) · [Dữ liệu tổng hợp](summary.json).\n');
console.log(JSON.stringify(Object.fromEntries(Object.entries(modes).map(([k,v])=>[k,{before:v.before,after:v.after,jointAccepted:v.jointAccepted}])),null,2));
