// CP11: preregister every cell/seed, retain every outcome, resume completed rows.
// This is completion/balance evidence with Medium controlling humans, not a
// human skill estimate or an attempt to tune bosses to selected winning seeds.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomInt,randomUUID,createHash}=require('node:crypto'),{gzipSync,gunzipSync}=require('node:zlib');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const E=require('../../shared/engine'),AI=require('../../shared/ai'),Progress=require('../../shared/campaign-progress');
const Records=require('../../server/campaign-records'),{loadCampaign}=require('../../server/campaign-loader'),rulesVersion=require('../rules-version');
const {REFERENCE,lapDistance,classify}=require('../ai-hard/evaluation-protocol'),{randomStream}=require('../ai-baseline/runtime');
const sourceFiles=()=>[...Object.keys(rulesVersion().files),'shared/replay.js','shared/campaign.json','server/campaign-loader.js','server/campaign-export.js','server/rooms.js','scripts/campaign/measure-acceptance.js',...['tiny','mini','small','medium','eris-map'].map(id=>'public/maps/'+id+'.json')];
const identity=()=>Object.fromEntries(sourceFiles().map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const read=file=>JSON.parse(gunzipSync(fs.readFileSync(file)));
async function register(dir,repetitions=5){
 assert(Number.isSafeInteger(repetitions)&&repetitions>=2);const service=await loadCampaign(),jobs=[],seen=new Set();
 for(const stage of service.catalog.listStages())for(let mask=0;mask<16;mask++)for(const humans of [1,2,3])for(let rep=0;rep<repetitions;rep++){
  let seed;do{seed=randomInt(1,0x7fffffff);}while(seen.has(seed));seen.add(seed);
  jobs.push({id:stage.id+'-m'+String(mask).padStart(2,'0')+'-h'+humans+'-r'+rep,stageId:stage.id,mask,humans,rep,seed});
 }
 const manifest={schemaVersion:1,createdAt:new Date().toISOString(),node:process.version,repetitions,jobs,identity:identity(),campaignIdentity:service.catalog.identity,
  limits:{ownTurns:1500,transitions:60000,decisionsPerTurn:40},reference:REFERENCE,
  method:'Independent OS-random seeds for all five stages × 16 challenge subsets × solo/2-human/3-human × repetitions, frozen before playing. Real native engine RNG; separate policy stream. Humans controlled by existing Medium policy; actual stage boss/profile. Every short/long/error/timeout remains. No win-rate target, seed-based tuning, runtime buff, mobile or human playtest.'};
 fs.mkdirSync(path.join(dir,'rows'),{recursive:true});fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
 fs.writeFileSync(path.join(dir,'source.json.gz'),gzipSync(JSON.stringify({identity:manifest.identity,files:Object.fromEntries(sourceFiles().map(file=>[file,fs.readFileSync(file,'utf8')]))})));console.log('Registered',jobs.length,'games',dir);
}
async function runOne(job,manifest){
 assert.deepEqual(identity(),manifest.identity,'Frozen source changed');const service=await loadCampaign(),stage=service.catalog.getStage(job.stageId);
 const plan=await service.prepareAttempt({attemptId:randomUUID(),createdAt:1,stageId:stage.id,challengeIds:stage.challenges.filter((_,i)=>job.mask&(1<<i)).map(c=>c.id),runType:job.humans===1?'solo':'coop',participants:Array.from({length:job.humans},()=>({userId:randomUUID()})),seed:job.seed});
 const Rules=require('../../shared/campaign-rules');let g=E.runUpkeep(Rules.initialize(E.createGame(stage.mapId,plan.roster.map(r=>({name:r.side+r.playerId,kind:r.kind,aiLevel:r.aiLevel||'medium',profileId:r.profileId,profileVersion:r.profileVersion})),stage.settings.targetLaps,{...stage.settings,seed:job.seed},plan.mapSnapshot),plan));
 const random=randomStream(job.seed^0x37ae19c1),started=Date.now(),bossPlants={},bossItems={};let actions=0,turn=-1,transitions=0,reason=null,attempted=null,count=0,totalMs=0,maxMs=0,maxGold=0,maxForts=0;
 while(g.winner===null&&g.turn<=manifest.limits.ownTurns*g.players.length&&transitions<manifest.limits.transitions){
  if(g.turn!==turn){turn=g.turn;actions=0;}maxGold=Math.max(maxGold,...g.players.map(p=>p.gold));maxForts=Math.max(maxForts,g.fortresses.length);
  let next;try{
   if(g.phase==='move')next=E.advanceMove(g);else{
    if(++actions>manifest.limits.decisionsPerTurn){reason='decision-cap';break;}
    const t=performance.now(),a=AI.decide(g,{level:g.players[g.current].kind==='ai'?stage.boss.aiLevel:'medium',random});const ms=performance.now()-t;count++;totalMs+=ms;maxMs=Math.max(maxMs,ms);attempted=a;next=AI.apply(g,a);
    if(next!==g&&g.current===1){if(a.type==='build')bossPlants[a.typeId]=(bossPlants[a.typeId]||0)+1;if(a.type==='useItem')bossItems[a.itemId]=(bossItems[a.itemId]||0)+1;}
   }
  }catch(error){reason=error.stack;break;}
  if(next===g){reason='engine-rejected';break;}g=next;transitions++;
 }
 const status=reason?'interrupted':g.winner===null?'timeout':'finished',terminal=status==='finished'?Records.resultForGame(plan,g):{outcome:'interrupted',winnerPlayerId:null,finishedAt:Date.now(),reason:reason||'test-transition-or-turn-limit'};
 const reward=Progress.reward(Records.attemptData(plan),terminal);assert.equal(reward.earned,status==='finished'&&g.winner!==1?plan.selectedChallengeIds.length+1:0);
 const center=REFERENCE.turns*g.players.length/REFERENCE.seats*lapDistance(plan.mapSnapshot)/lapDistance(service.catalog.maps[REFERENCE.map])*stage.settings.targetLaps/REFERENCE.laps,window={center,min:center*REFERENCE.minRatio,max:center*REFERENCE.maxRatio};
 const result={...job,status,reason,winner:g.winner,humanWin:g.winner!==null&&g.winner!==1,earned:reward.earned,turns:g.turn,transitions,decisionCount:count,decisionMeanMs:count?totalMs/count:0,decisionMaxMs:maxMs,elapsedMs:Date.now()-started,window,durationClass:classify(g.turn,window),bossPlants,bossItems,maxGold,maxForts};
 if(status!=='finished'||result.durationClass!=='accepted')result.audit={state:g,attemptedAction:status==='finished'?null:attempted,challengeIds:plan.selectedChallengeIds};
 assert.deepEqual(identity(),manifest.identity,'Frozen source changed during game');return result;
}
async function run(dir,workers=2){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));assert.deepEqual(identity(),manifest.identity);const jobs=manifest.jobs.filter(j=>!fs.existsSync(path.join(dir,'rows',j.id+'.json.gz')));let i=0,done=manifest.jobs.length-jobs.length;
 async function worker(){while(i<jobs.length){const job=jobs[i++],row=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{job,manifest}});w.once('message',resolve);w.once('error',reject);w.once('exit',code=>{if(code)reject(Error('worker exit '+code));});});const file=path.join(dir,'rows',job.id+'.json.gz');fs.writeFileSync(file+'.tmp',gzipSync(JSON.stringify(row)));fs.renameSync(file+'.tmp',file);if(++done%40===0||row.status!=='finished')console.log(JSON.stringify({done,total:manifest.jobs.length,id:job.id,status:row.status,turns:row.turns,reason:row.reason}));}}
 await Promise.all(Array.from({length:Math.min(workers,jobs.length)},worker));summarize(dir);
}
function summarize(dir){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),rows=manifest.jobs.flatMap(j=>{const file=path.join(dir,'rows',j.id+'.json.gz');return fs.existsSync(file)?[read(file)]:[];});
 const quantile=(v,p)=>{v=v.slice().sort((a,b)=>a-b);return v[Math.max(0,Math.ceil(v.length*p)-1)]??null;};
 function group(runs){return{n:runs.length,finished:runs.filter(r=>r.status==='finished').length,humanWins:runs.filter(r=>r.humanWin).length,bossWins:runs.filter(r=>r.winner===1).length,interrupted:runs.filter(r=>r.status==='interrupted').length,timeouts:runs.filter(r=>r.status==='timeout').length,minTurns:quantile(runs.map(r=>r.turns),0),medianTurns:quantile(runs.map(r=>r.turns),.5),p95Turns:quantile(runs.map(r=>r.turns),.95),maxTurns:quantile(runs.map(r=>r.turns),1),durationClasses:Object.fromEntries(['short','accepted','long'].map(k=>[k,runs.filter(r=>r.durationClass===k).length])),meanDecisionMs:runs.reduce((s,r)=>s+r.decisionMeanMs*r.decisionCount,0)/Math.max(1,runs.reduce((s,r)=>s+r.decisionCount,0)),maxDecisionMs:Math.max(0,...runs.map(r=>r.decisionMaxMs))};}
 const stages=[...new Set(manifest.jobs.map(j=>j.stageId))],groups=stages.flatMap(stageId=>[1,2,3].map(humans=>({stageId,humans,...group(rows.filter(r=>r.stageId===stageId&&r.humans===humans))}))),cells=stages.flatMap(stageId=>[1,2,3].flatMap(humans=>Array.from({length:16},(_,mask)=>({stageId,humans,mask,...group(rows.filter(r=>r.stageId===stageId&&r.humans===humans&&r.mask===mask))}))));
 const report={complete:rows.length===manifest.jobs.length,registered:manifest.jobs.length,recorded:rows.length,identity:manifest.identity,campaignIdentity:manifest.campaignIdentity,method:manifest.method,totals:group(rows),groups,cells,failures:rows.filter(r=>r.status!=='finished').map(r=>({id:r.id,status:r.status,reason:r.reason})),outliers:rows.filter(r=>r.durationClass!=='accepted').map(r=>({id:r.id,status:r.status,turns:r.turns,durationClass:r.durationClass,source:'rows/'+r.id+'.json.gz'}))};
 fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({complete:report.complete,recorded:rows.length,totals:report.totals},null,2));return report;
}
if(!isMainThread)runOne(workerData.job,workerData.manifest).then(row=>parentPort.postMessage(row)).catch(e=>{console.error(e);process.exitCode=1;});
else if(require.main===module){const [command,dir,n]=process.argv.slice(2);if(!dir)throw Error('Usage: measure-acceptance.js register|run|summary DIRECTORY [repetitions=5|workers=2]');Promise.resolve(command==='register'?register(dir,Number(n)||5):command==='run'?run(dir,Number(n)||2):command==='summary'?summarize(dir):Promise.reject(Error('Unknown command'))).catch(e=>{console.error(e);process.exitCode=1;});}
module.exports={runOne,identity,summarize};
