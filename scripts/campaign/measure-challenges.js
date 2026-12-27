// Functional completion/length experiment, not an AI strength benchmark.
// Freeze every random seed before playing. Retain every result, including those
// outside the human-reference duration window; never retry a losing/long seed.
const {randomUUID,randomInt}=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {loadCampaign}=require('../../server/campaign-loader'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Rules=require('../../shared/campaign-rules');
const {REFERENCE,lapDistance,classify}=require('../ai-hard/evaluation-protocol'),rulesVersion=require('../rules-version');
async function main(){const service=await loadCampaign(),results=[],started=Date.now(),jobs=[];
 for(const stage of service.catalog.listStages().filter(s=>!process.env.GG_CAMPAIGN_STAGE||s.id===process.env.GG_CAMPAIGN_STAGE))for(let mask=0;mask<16;mask++)for(const humans of [1,2,3])jobs.push({stageId:stage.id,mask,humans,seed:randomInt(1,0x7fffffff)});
 const replay=process.env.GG_CAMPAIGN_MEASUREMENT_INPUT;
 if(replay){const previous=JSON.parse(fs.readFileSync(replay,'utf8')).results;assert.equal(previous.length,jobs.length);for(const job of jobs){const old=previous.find(r=>r.stageId===job.stageId&&r.mask===job.mask&&r.humans===job.humans);assert(old&&Number.isInteger(old.seed)&&old.seed>0&&old.seed<0x80000000);job.seed=old.seed;}}
 for(const job of jobs){const {stageId,mask,humans:size,seed}=job,stage=service.catalog.getStage(stageId),ids=stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id),plan=await service.catalog.prepareAttempt({attemptId:randomUUID(),createdAt:Date.now(),stageId,challengeIds:ids,runType:size===1?'solo':'coop',participants:Array.from({length:size},()=>({userId:randomUUID()})),seed},service.runtime);
  let g=E.runUpkeep(Rules.initialize(E.createGame(stage.mapId,plan.roster.map(r=>({name:r.side+r.playerId,kind:r.kind,aiLevel:r.aiLevel||'medium',profileId:r.profileId,profileVersion:r.profileVersion})),stage.settings.targetLaps,{...stage.settings,seed},plan.mapSnapshot),plan));
  let policy=seed,transitions=0,reason=null,ownTurn=-1,acts=0,decisionCount=0,decisionTotalMs=0,maxDecisionMs=0;const random=()=>{policy=(Math.imul(1664525,policy)+1013904223)>>>0;return policy/4294967296;};const began=Date.now();
  while(g.winner===null&&g.turn<=1500*g.players.length&&transitions<60000){
   if(g.turn!==ownTurn){ownTurn=g.turn;acts=0;}
   if(g.phase!=='move'&&g.players[g.current].kind==='ai'&&acts++>=40){reason='boss-turn-cap';break;}
   let next;try{if(g.phase==='move')next=E.advanceMove(g);else{const beganDecision=performance.now(),action=AI.decide(g,{level:g.players[g.current].kind==='ai'?stage.boss.aiLevel:'medium',random}),elapsed=performance.now()-beganDecision;decisionCount++;decisionTotalMs+=elapsed;maxDecisionMs=Math.max(maxDecisionMs,elapsed);next=AI.apply(g,action);}}catch(error){reason=error.name+': '+error.message;break;}
   if(next===g){reason='engine-rejected-'+g.players[g.current].kind+'-'+g.phase;break;}g=next;transitions++;
  }
  const lapSteps=lapDistance(plan.mapSnapshot),center=REFERENCE.turns*(size+1)/REFERENCE.seats*lapSteps/lapDistance(service.catalog.maps[REFERENCE.map])*stage.settings.targetLaps/REFERENCE.laps;
  const durationWindow={center,min:center*REFERENCE.minRatio,max:center*REFERENCE.maxRatio};
  results.push({...job,status:reason?'interrupted':g.winner===null?'timeout':'finished',reason,winner:g.winner,turns:g.turn,ownRounds:g.turn/(size+1),transitions,decisionCount,meanDecisionMs:decisionCount?decisionTotalMs/decisionCount:0,maxDecisionMs,ms:Date.now()-began,lapSteps,durationWindow,durationClass:classify(g.turn,durationWindow)});
  if(results.length%8===0)console.log(JSON.stringify({completed:results.length,of:jobs.length,last:results.at(-1),elapsedMs:Date.now()-started}));
 }
 assert.equal(rulesVersion().id,service.catalog.rules.id,'Gameplay source changed during the experiment; do not certify mixed versions');
 const sorted=values=>values.slice().sort((a,b)=>a-b),quantile=(v,p)=>sorted(v)[Math.ceil(v.length*p)-1];
 const groups=service.catalog.listStages().filter(s=>jobs.some(j=>j.stageId===s.id)).flatMap(stage=>[1,2,3].map(humans=>{const runs=results.filter(r=>r.stageId===stage.id&&r.humans===humans),turns=runs.map(r=>r.turns);return{stageId:stage.id,humans,n:runs.length,finished:runs.filter(r=>r.status==='finished').length,humanWins:runs.filter(r=>r.status==='finished'&&r.winner!==1).length,bossWins:runs.filter(r=>r.winner===1).length,minTurns:Math.min(...turns),medianTurns:quantile(turns,.5),p95Turns:quantile(turns,.95),maxTurns:Math.max(...turns),durationClasses:Object.fromEntries(['short','accepted','long'].map(k=>[k,runs.filter(r=>r.durationClass===k).length]))};}));
 const report={schemaVersion:1,rulesId:service.catalog.rules.id,identity:service.catalog.identity,seedSource:replay?{kind:'replay-input',file:replay,additionalIndependentSamples:0}:{kind:'OS-random',frozenBeforePlay:true},scope:(jobs.length/3)+' challenge subsets × solo/2-human/3-human ('+jobs.length+' games)'+(process.env.GG_CAMPAIGN_STAGE?' for '+process.env.GG_CAMPAIGN_STAGE:' across all five stages')+'; real engine and existing bot policies, Medium controllers for humans. Random seeds frozen before outcomes; no fixture wins.',durationReference:REFERENCE,durationNote:'0.5–2× reference scaled by seats, shortest complete lap and authored laps. Informational on these Campaign maps/challenges; no results are discarded and no strength claim is made for cramped maps.',elapsedMs:Date.now()-started,groups,results};
 const file=process.env.GG_CAMPAIGN_REPORT||path.join(os.tmpdir(),'gg-campaign-challenges-'+Date.now()+'.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({total:results.length,finished:results.filter(r=>r.status==='finished').length,interrupted:results.filter(r=>r.status==='interrupted').length,timeouts:results.filter(r=>r.status==='timeout').length,maxTurns:Math.max(...results.map(r=>r.turns)),groups,file},null,2));
 if(results.some(r=>r.status!=='finished'))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
