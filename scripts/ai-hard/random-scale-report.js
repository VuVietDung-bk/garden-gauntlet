// Reporting only: never changes a policy or resamples the registered engine seeds.
const fs=require('node:fs'),assert=require('node:assert/strict'),{gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const {directory,identity}=require('./random-scale'),{randomStream,hashState}=require('../ai-baseline/runtime'),D=require('../../shared/data'),P=require('./evaluation-protocol');
const partial=process.argv.includes('--partial'),manifest=JSON.parse(fs.readFileSync(directory+'/manifest.json'));
assert.deepEqual(identity(),{source:manifest.source,harness:manifest.harness,runtime:manifest.runtime});
const archived=JSON.parse(gunzipSync(fs.readFileSync(directory+'/source-inputs.json.gz')));assert.deepEqual(archived.source,manifest.source);
for(const [file,hash]of Object.entries({...manifest.harness,...manifest.runtime}))assert.equal(createHash('sha256').update(archived.files[file]).digest('hex'),hash,'Archived input '+file);
for(const [file,hash]of Object.entries(manifest.source.rules))assert.equal(hashState(archived.files[file]),hash);assert.equal(hashState(archived.files['shared/ai-hard.js']),manifest.source.hard);
const records=[],missing=[],violations=[],gaps={snow:6,goopea:6,witch:6,bramble:4};
const observations={statusBuilds:0,delayBuilds:0,batteryBuilds:0,minePea:0,bananaBuilds:0,exposedBananaBuilds:0,spacingViolations:0,timingViolations:0,batteryViolations:0,peaViolations:0,constructionRejected:0};
const mean=a=>a.length?a.reduce((n,v)=>n+v,0)/a.length:null;
for(const job of manifest.jobs){
 const file=directory+'/rows/'+job.id+'.json.gz';if(!fs.existsSync(file)){missing.push(job.id);continue;}
 const record=JSON.parse(gunzipSync(fs.readFileSync(file)));assert.equal(record.jobId,job.id);assert.deepEqual(record.job,job);records.push(record);
 if(record.status==='error'){assert(record.error);continue;}assert.equal(record.status,'recorded');const r=record.row;
 assert.deepEqual(r.source,manifest.source);for(const k of ['map','seed','mode','size','hardSeat','laps','chance'])assert.equal(r[k],job[k],job.id+':'+k);
 const hardSeats=job.mode==='2v2'?(job.swapped?[1,2]:[0,3]):[job.hardSeat];assert.deepEqual(r.final.filter(p=>p.level==='hard').map(p=>p.seat),hardSeats);assert.equal(r.final.length,4);
 assert.equal(r.outcome.rejections,0);assert.equal(r.outcome.capHits,0);assert(r.outcome.turns<=job.turnLimit);assert(r.outcome.steps<=60000);
 if(r.outcome.winnerLevel){assert.equal(r.final.find(p=>p.seat===r.outcome.winnerSeat).level,r.outcome.winnerLevel);if(job.mode==='2v2')assert.equal(r.outcome.winnerTeam,[0,3].includes(r.outcome.winnerSeat)?0:1);}
 if(job.mode!=='survival'){assert.deepEqual(r.window,manifest.windows[job.map]);assert.equal(r.durationClass,P.classify(r.outcome.turns,r.window));}else assert.equal(r.durationClass,'not-applicable');
 observations.constructionRejected+=r.constructionRejected;
 for(const b of r.builds){
  const bad=type=>{observations[type]++;violations.push({job:job.id,type,build:b});};
  if(gaps[b.type]){observations.statusBuilds++;assert(Object.hasOwn(b,'nearestStatusGap'));if(b.nearestStatusGap!==null&&b.nearestStatusGap<gaps[b.type])bad('spacingViolations');}
  if(['snow','bramble'].includes(b.type)){observations.delayBuilds++;assert(b.delayStage);if(job.mode==='survival'){assert.equal(b.delayStage.applicable,false);assert.equal(b.delayStage.enabled,true);}else if(!b.delayStage.enabled)bad('timingViolations');}
  if(typeof b.batteryTallCovered==='boolean'){observations.batteryBuilds++;if(!b.batteryTallCovered)bad('batteryViolations');}
  if(b.type==='pea'){observations.minePea++;if(!b.construction?.mineBlock)bad('peaViolations');}
  if(b.type==='cactus'){observations.bananaBuilds++;if(!b.protectedOnBuild)observations.exposedBananaBuilds++;}
 }
}
assert(partial||missing.length===0,'Incomplete registered experiment: '+missing.length+' missing games');
const resolved=r=>!!r.row?.outcome.winnerLevel,inWindow=r=>r.row?.durationClass==='accepted';
function counts(rows){const recorded=rows.filter(r=>r.status==='recorded'),wins=rows.filter(r=>r.row?.outcome.winnerLevel==='hard').length,medium=rows.filter(r=>r.row?.outcome.winnerLevel==='medium').length;return{games:rows.length,hardWins:wins,mediumWins:medium,unresolved:rows.length-wins-medium,timeouts:recorded.filter(r=>r.row.outcome.status==='timeout').length,errors:rows.filter(r=>r.status==='error'||['ai-error','stalled'].includes(r.row?.outcome.status)).length,hardWinRate:rows.length?wins/rows.length:null,meanTurns:mean(recorded.map(r=>r.row.outcome.turns))};}
function interval(rows,eligible){
 const rng=randomStream(manifest.bootstrap.seed),groups=manifest.groups.map(g=>({map:g.map,hard:0,n:0}));
 for(const r of rows)if(eligible(r)){const g=groups[manifest.groups.findIndex(g=>g.id===r.job.group)];g.n++;if(r.row?.outcome.winnerLevel==='hard')g.hard++;}
 const strata=['medium','large'].map(map=>groups.filter(g=>g.map===map)),draws=[];
 for(let i=0;i<manifest.bootstrap.samples;i++){let wins=0,n=0;for(const stratum of strata)for(let j=0;j<stratum.length;j++){const g=stratum[Math.floor(rng()*stratum.length)];wins+=g.hard;n+=g.n;}if(n)draws.push(wins/n);}
 if(!draws.length)return null;draws.sort((a,b)=>a-b);return[draws[Math.floor(draws.length*.025)],draws[Math.ceil(draws.length*.975)-1]];
}
function composition(rows){return D.FORTRESSES.map(d=>{const levelMean=level=>mean(rows.map(({row:r})=>{const seats=r.final.filter(p=>p.level===level).map(p=>p.seat);return seats.reduce((n,seat)=>n+(r.counts[seat+':'+d.id]||0),0)/seats.length;}));return{id:d.id,name:d.name,hard:levelMean('hard'),medium:levelMean('medium')};});}
const modes={};
for(const mode of ['race','2v2','survival']){
 const rows=records.filter(r=>r.job.mode===mode),all=counts(rows),within=mode==='survival'?null:counts(rows.filter(inWindow));
 const qualified=rows.filter(r=>resolved(r)&&(mode==='survival'||inWindow(r)));
 const hardRecords=qualified.flatMap(r=>r.row.final.filter(p=>p.level==='hard').map(p=>({r:r.row,p}))),shops=qualified.flatMap(r=>r.row.shops.filter(s=>s.level==='hard'));
 const bananaLives=qualified.flatMap(r=>(r.row.launcherLifetimes||[]).filter(b=>b.level==='hard')),earlyBananaLosses=qualified.flatMap(r=>r.row.launcherLosses.filter(b=>b.level==='hard'&&b.removed-b.built<=8&&!b.shots)),puffRebuilds=qualified.flatMap(r=>r.row.puffRenewals.filter(b=>b.level==='hard'));
 const cash=rows.filter(r=>r.row?.largestCashPass).map(r=>({job:r.jobId,map:r.job.map,seed:r.job.seed,hardSeat:r.job.hardSeat,gold:r.row.largestCashPass.gold,turn:r.row.largestCashPass.state.turn,owner:r.row.largestCashPass.state.current})).sort((a,b)=>b.gold-a.gold);
 modes[mode]={registered:manifest.jobs.filter(j=>j.mode===mode).length,groups:100,all,fullRateCI95:partial?null:interval(rows,()=>true),within,withinRateCI95:partial||mode==='survival'?null:interval(rows,inWindow),
  short:counts(rows.filter(r=>r.row?.durationClass==='short')),long:counts(rows.filter(r=>r.row?.durationClass==='long')),
  byMap:Object.fromEntries(['medium','large'].map(map=>{const r=rows.filter(r=>r.job.map===map);return[map,{all:counts(r),within:mode==='survival'?null:counts(r.filter(inWindow))}];})),
  byHardSeatOrTeam:Object.fromEntries(Array.from({length:mode==='2v2'?2:4},(_,seat)=>{const r=rows.filter(r=>r.job.hardSeat===seat);return[seat,{all:counts(r),within:mode==='survival'?null:counts(r.filter(inWindow))}];})),
  compositionSample:{games:qualified.length,hardBots:hardRecords.length,definition:mode==='survival'?'Every resolved survival game':'Resolved games inside preregistered duration window; full-sample counts also provided'},plants:composition(qualified),plantsAll:composition(rows.filter(r=>r.status==='recorded')),
  economy:{shopOwners:shops.length,hardBotsInSample:hardRecords.length,meanShopGlobalTurn:mean(shops.map(s=>s.turn)),meanShopRound:mode==='survival'?null:mean(shops.map(s=>s.ownTurn)),incomeAtRound30:mode==='survival'?null:mean(qualified.flatMap(r=>r.row.milestones.filter(m=>m.level==='hard'&&m.ownTurn===30).map(m=>m.income)))},
  formation:{peakPotential:mean(hardRecords.map(({r,p})=>r.formations[p.seat]?.potential||0)),peakReady:mean(hardRecords.map(({r,p})=>r.formations[p.seat]?.ready||0)),peakRocketCovered:mean(hardRecords.map(({r,p})=>r.formations[p.seat]?.rocketCovered||0))},
  banana:{builds:bananaLives.length,protectedOnBuild:bananaLives.filter(b=>b.protectedOnBuild).length,removedWithin8GlobalTurnsBeforeFiring:earlyBananaLosses.length,rocketAmongThose:earlyBananaLosses.filter(b=>b.action?.type==='useItem'&&b.action.itemId==='rocket').length},
  puffRebuilds:{events:puffRebuilds.length,puffAgain:puffRebuilds.filter(b=>b.now==='puff').length,upgraded:puffRebuilds.filter(b=>b.now!=='puff').length,semantics:'Later same-owner construction on an expired Puff plot, not necessarily the immediately following action or proof of a poor choice'},
  highestCashPasses:cash.slice(0,10),highestQualifiedCashPass:cash.find(c=>qualified.some(r=>r.jobId===c.job))||null,maxObservedDecisionMs:Math.max(0,...rows.map(r=>r.row?.maxDecisionMs||0))};
}
const report={source:manifest.source,complete:missing.length===0,registered:manifest.jobs.length,recorded:records.length,missing:missing.length,bootstrap:manifest.bootstrap,modes,observations,violations,
 errors:records.filter(r=>r.status==='error'||['ai-error','stalled'].includes(r.row?.outcome.status)).map(r=>({job:r.jobId,error:r.error,outcome:r.row?.outcome})),
 semantics:['Current frozen policy only, not a before/after experiment','Native engine RNG; same seed does not imply identical random events after different actions','Confidence intervals resample whole seed groups within maps; never treat seat rotations as independent seeds','Full-sample win rates include timeout/error outcomes in denominators; conditional window rates are reported separately','Survival has no lap-duration filter','Plant means are builds including replacements, per bot rather than per team; sample and full-sample results kept separately','Peak Rocket-covered damage is geometric direct damage per bot, excluding global plants such as Banana and poison ticks; not guaranteed combat damage or Mine immunity','Cash snapshots are diagnostic flags, not proof of a suboptimal pass','Observed latency under parallel benchmark load is not browser-response latency']};
fs.writeFileSync(directory+(partial?'/progress.json':'/summary.json'),JSON.stringify(report,null,2)+'\n');
if(!partial){
 fs.writeFileSync(directory+'/outcomes.json',JSON.stringify({source:manifest.source,rows:records.map(r=>({job:r.jobId,group:r.job.group,map:r.job.map,seed:r.job.seed,mode:r.job.mode,hardSeat:r.job.hardSeat,swapped:r.job.swapped,status:r.status,outcome:r.row?.outcome,durationClass:r.row?.durationClass,error:r.error,file:'rows/'+r.jobId+'.json.gz'}))},null,2)+'\n');
 const percent=n=>n===null?'—':(n*100).toFixed(1)+'%',ci=a=>a?a.map(percent).join('–'):'—',names={race:'Race FFA 1 Hard/3 Normal','2v2':'2 Hard/2 Normal','survival':'Survival FFA 1 Hard/3 Normal'};
 let result='# Kết quả 1.000 ván bản Hard hiện tại\n\nNguồn `'+manifest.source.hard+'`, 100 nhóm seed mới, 50 Medium/50 Large. RNG gốc; cùng nhóm seed dùng bốn lần đổi ghế hoặc hai lần đổi đội. CI 95% bootstrap 10.000 lần theo nguyên nhóm, phân tầng map. Không phải so trước/sau.\n\n';
 result+='| Mode | Hard thắng toàn lô | Tỷ lệ | CI 95% theo seed | Normal thắng | Timeout | Lỗi |\n| --- | ---: | ---: | --- | ---: | ---: | ---: |\n';
 for(const [mode,m]of Object.entries(modes))result+='| '+names[mode]+' | '+m.all.hardWins+'/'+m.all.games+' | '+percent(m.all.hardWinRate)+' | '+ci(m.fullRateCI95)+' | '+m.all.mediumWins+' | '+m.all.timeouts+' | '+m.all.errors+' |\n';
 result+='\nTỷ lệ toàn lô giữ timeout/lỗi trong mẫu số, không tính chúng là thắng cho bên nào. Survival là loại người, không dùng bộ lọc thời lượng Race.\n\n| Mode đua | Thắng trong khoảng | Tỷ lệ | CI 95% theo seed | Ngắn (Hard thắng) | Dài (Hard thắng) |\n| --- | ---: | ---: | --- | ---: | ---: |\n';
 for(const mode of ['race','2v2']){const m=modes[mode];result+='| '+names[mode]+' | '+m.within.hardWins+'/'+m.within.games+' | '+percent(m.within.hardWinRate)+' | '+ci(m.withinRateCI95)+' | '+m.short.games+' ('+m.short.hardWins+') | '+m.long.games+' ('+m.long.hardWins+') |\n';}
 result+='\nKhoảng theo ván người chơi 253 lượt, 0,5–2 lần sau quy đổi tuyến/checkpoint/ghế/lap; Race/2v2 hai lap. Ngoài khoảng vẫn chạy tới kết quả hoặc 1.200 lượt toàn bàn. Survival cap 600. Tỷ lệ trong khoảng là kết quả có điều kiện theo thời lượng; đọc cùng toàn lô để thấy ảnh hưởng lọc mẫu.\n\n';
 for(const [mode,m]of Object.entries(modes)){
  result+='## '+names[mode]+'\n\n| Map | Toàn lô | Trong khoảng |\n| --- | ---: | ---: |\n';for(const [map,b]of Object.entries(m.byMap))result+='| '+map+' | '+b.all.hardWins+'/'+b.all.games+' ('+percent(b.all.hardWinRate)+') | '+(b.within?b.within.hardWins+'/'+b.within.games+' ('+percent(b.within.hardWinRate)+')':'Không áp dụng')+' |\n';
  result+='\n| Ghế Hard / vị trí đội | Toàn lô | Trong khoảng |\n| --- | ---: | ---: |\n';for(const [seat,b]of Object.entries(m.byHardSeatOrTeam))result+='| '+(mode==='2v2'?(seat==='0'?'Hard ở 1+4':'Hard ở 2+3'):Number(seat)+1)+' | '+b.all.hardWins+'/'+b.all.games+' ('+percent(b.all.hardWinRate)+') | '+(b.within?b.within.hardWins+'/'+b.within.games+' ('+percent(b.within.hardWinRate)+')':'Không áp dụng')+' |\n';
  result+='\nSố liệu cây/đội hình dùng '+m.compositionSample.games+' ván, '+m.compositionSample.hardBots+' bot Hard; chia theo bot, có trồng bù. Hỏa lực hình học cao nhất trung bình: tiềm năng '+(m.formation.peakPotential?.toFixed(2)||'—')+', sẵn sàng '+(m.formation.peakReady?.toFixed(2)||'—')+', được Nut che '+(m.formation.peakRocketCovered?.toFixed(2)||'—')+'. Không gồm cây global như Banana hoặc tick Poison; không phải damage chắc chắn gây ra hoặc miễn nhiễm Mine.\n\n';
 }
 result+='[Đủ 20 cây Hard/Normal](plant-means.md) · [Toàn bộ số đo](summary.json) · [1.000 kết quả và file từng ván](outcomes.json) · [Phương pháp](README.md).\n';fs.writeFileSync(directory+'/results.md',result);
 fs.writeFileSync(directory+'/verification.json',JSON.stringify({source:manifest.source,complete:true,registered:1000,recorded:records.length,uniqueJobs:new Set(records.map(r=>r.jobId)).size,modeCounts:Object.fromEntries(Object.entries(modes).map(([mode,m])=>[mode,m.all.games])),policyOrRulesChanged:false,registeredJobsChanged:false,errors:report.errors.length,observations,passed:report.errors.length===0&&violations.length===0&&observations.constructionRejected===0,scope:'Functional/source/protocol checks only; not a win-rate acceptance gate.'},null,2)+'\n');
 let table='| Cây | Race Hard | Race Normal | 2v2 Hard/bot | 2v2 Normal/bot | Survival Hard | Survival Normal |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |\n';for(const d of D.FORTRESSES){const values=[];for(const mode of ['race','2v2','survival']){const p=modes[mode].plants.find(p=>p.id===d.id);values.push(p.hard,p.medium);}table+='| '+d.name+' | '+values.map(n=>n===null?'—':n.toFixed(2)).join(' | ')+' |\n';}
 fs.writeFileSync(directory+'/plant-means.md','# Trung bình số lần trồng mỗi bot/ván\n\nRace/2v2 dùng ván đã phân xử trong khoảng đã chốt; Survival dùng mọi ván đã phân xử. Gồm trồng bù/cây dùng một lần; hai bot cùng đội được chia hai. Xem summary.json để lấy thêm số liệu toàn lô, mẫu từng mode và phân bổ map/ghế.\n\n'+table+'\n[Phương pháp và kết quả](README.md).\n');
}
console.log(JSON.stringify({complete:report.complete,recorded:report.recorded,missing:report.missing,modes:Object.fromEntries(Object.entries(modes).map(([k,v])=>[k,{registered:v.registered,all:v.all,within:v.within,short:v.short.games,long:v.long.games,CI95:v.fullRateCI95}])),observations,errors:report.errors.slice(0,5)},null,2));
