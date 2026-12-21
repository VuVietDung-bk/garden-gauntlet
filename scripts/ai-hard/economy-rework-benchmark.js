// Economy/placement review: one Hard versus THREE Medium, with every starting seat.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {withRuntime,hashState}=require('../ai-baseline/runtime');
const {runMatch}=require('../ai-baseline/matches');
const {archiveRules,loadReplayRules}=require('./replay-rules');
const P=require('./evaluation-protocol');
const directory='docs/ai/hard/economy-rework';
const income=(E,s,p)=>s.fortresses.reduce((n,f)=>n+(f.owner===p.id&&!f.disabledTurns?(E.fortDef(f.type).income||0):0),s.config.passiveIncome||0);
function run(input){return withRuntime(true,runtime=>{
 const {D,E}=runtime,before=JSON.parse(fs.readFileSync(input.controlFile||directory+'/before.json'));
 const source=input.policy==='before'?before.source:archiveRules();
 assert.deepEqual(archiveRules().rules,before.source.rules,'This experiment changes Hard only');
 const policy=input.policy==='before'?loadReplayRules({schema:1,...before.source},{preferArchive:true}).AI:require('../../shared/ai');
 const mode=input.mode||'race',size=input.size||4;
 const levels=Array.from({length:size},(_,i)=>mode==='2v2'?([0,3].includes(i)!==!!input.swapped)?'hard':'medium':i===input.hardSeat?'hard':'medium');
 const seats=levels.map((level,seat)=>({seat,side:level==='hard'?'H':'M',level,aiSeed:input.seed+451+seat,
  team:mode==='2v2'?([0,3].includes(seat)?0:1):null,player:{...D.PLAYERS[seat],name:level+' '+seat,kind:'ai',aiLevel:level}}));
 const window=P.durationWindow(D,input.map,size,input.referenceLaps||input.laps||2);
 const setup={...input,id:[input.suite,input.map,input.seed,size,input.hardSeat,input.chance||'shared',mode].join('-'),size,seats,engineSeed:input.seed,targetLaps:input.laps||2,
  config:{seed:input.seed,gameMode:mode},limits:{turns:input.turnLimit||(input.laps>2?1200:mode==='survival'?600:Math.ceil(window.max)+1),steps:60000,actionsPerTurn:40}};
 const chance=P.chanceController(E,setup),milestones=[],builds=[],shops=[],deliberations=[],counts={},launcherLosses=[],puffRenewals=[];
 const lifetimes=new Map(),expiredPuffs=new Map(),formations={},turnGates=new Map();let last,largestCashPass,constructionRejected=0;
 let roadGeometry,lapGeometry;
 const friendly=(s,a,b)=>a===b||s.gameMode==='2v2'&&s.players[a].team!=null&&s.players[a].team===s.players[b].team;
 function delayStage(s,added){
  if(!['snow','bramble'].includes(added.type))return;
  if(s.gameMode==='survival')return{applicable:false,enabled:true};
  if(!lapGeometry){
   const index=new Map(s.map.tiles.map((t,i)=>[t.id,i])),checkpoints=s.map.requireCheckpoints?s.map.checkpoints:[];
   lapGeometry={index,edges:s.map.tiles.map(t=>t.out.map(id=>index.get(id))),bits:new Map(checkpoints.map((id,i)=>[index.get(id),1<<i])),full:(1<<checkpoints.length)-1,start:index.get(s.map.start),lap:P.lapDistance(s.map),cache:new Map()};
  }
  function remaining(p){
   const g=lapGeometry,from=g.index.get(p.tile);let mask=0;for(const [i,bit]of g.bits)if(p.cpVisited[s.map.tiles[i].id])mask|=bit;
   const key=from+':'+mask;if(g.cache.has(key))return g.cache.get(key);
   const queue=[[from,mask,0]],seen=new Set([key]);
   for(let k=0;k<queue.length;k++){const [i,m,d]=queue[k];for(const j of g.edges[i]){const next=m|(g.bits.get(j)||0);if(j===g.start&&next===g.full){g.cache.set(key,d+1);return d+1;}const token=j+':'+next;if(!seen.has(token)){seen.add(token);queue.push([j,next,d+1]);}}}
   return Infinity;
  }
  const opponents=s.players.filter(p=>p.alive!==false&&!friendly(s,p.id,added.owner)).map(p=>{
   const distance=s.targetLaps===1?remaining(p):null;
   return{playerId:p.id,completedLaps:p.laps,remainingLap:distance,eligible:s.targetLaps>1?p.laps>=1:distance*5<=lapGeometry.lap*2};
  });
  return{applicable:true,enabled:opponents.some(p=>p.eligible),targetLaps:s.targetLaps,lapSteps:lapGeometry.lap,opponents};
 }
 function statusGap(s,n,added){
  if(!['snow','goopea','witch','bramble'].includes(added.type))return;
  if(!roadGeometry){
   const index=new Map(s.map.tiles.map((t,i)=>[t.id,i])),edges=s.map.tiles.map(t=>t.out.map(id=>index.get(id)));
   const distances=edges.map((_,start)=>{const d=new Int32Array(edges.length).fill(-1),queue=[start];d[start]=0;for(let i=0;i<queue.length;i++)for(const next of edges[queue[i]])if(d[next]<0){d[next]=d[queue[i]]+1;queue.push(next);}return d;});
   roadGeometry={distances};
  }
  const cells=(state,f)=>state.map.tiles.flatMap((t,i)=>E.coversTile(f,t.x,t.y,E.effRange(state,f))?[i]:[]);
  const proposed=cells(n,added);let gap=Infinity;
  for(const f of s.fortresses)if(f.type===added.type&&friendly(s,f.owner,added.owner))for(const a of cells(s,f))for(const b of proposed){
   const forward=roadGeometry.distances[a][b],reverse=roadGeometry.distances[b][a];
   if(forward>=0)gap=Math.min(gap,forward);if(reverse>=0)gap=Math.min(gap,reverse);
  }
  return Number.isFinite(gap)?gap:null;
 }
 function batteryCover(s,f){
  if(!['repeater','torch'].includes(f.type))return;
  const near=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=1;
  const torches=f.type==='torch'?[f]:s.fortresses.filter(t=>t.type==='torch'&&friendly(s,t.owner,f.owner)&&near(t,f));
  const guns=s.fortresses.filter(g=>g.type==='repeater'&&friendly(s,g.owner,f.owner)&&torches.some(t=>near(t,g)));
  if(!torches.length||!guns.length)return null;
  return [...torches,...guns].every(g=>s.fortresses.some(w=>E.fortDef(w.type).shieldAll&&E.shieldLeftOf(w)>0&&friendly(s,w.owner,g.owner)&&E.shieldCovers(w,g)));
 }
 function measureFormation(s,p){
  const guns=s.fortresses.filter(f=>f.owner===p.id&&!f.disabledTurns&&!E.fortDef(f.type).global&&E.fortDef(f.type).damage)
   .map(f=>({fort:f,range:E.effRange(s,f),damage:E.effDamage(s,f),guarded:E.rocketImpact(s,f)!==f}));
  const quality=formations[p.id]||={potential:0,ready:0,rocketCovered:0};
  for(const tile of s.map.tiles){let potential=0,ready=0,guarded=0;
   for(const gun of guns)if(E.coversTile(gun.fort,tile.x,tile.y,gun.range)){
    potential+=gun.damage;if(!gun.fort.cooldownLeft)ready+=gun.damage;if(gun.guarded)guarded+=gun.damage;
   }
   quality.potential=Math.max(quality.potential,potential);quality.ready=Math.max(quality.ready,ready);quality.rocketCovered=Math.max(quality.rocketCovered,guarded);
  }
 }
 const outcome=runMatch({...runtime,toRuntimeLevel:x=>x,baselineHash:hashState,
  E:{...E,advanceMove:input.chance==='native'?E.advanceMove:chance.advanceMove},
  ai:{decide(s,random){const stats={};const action=policy.decide(s,{random,stats});
    if(s.players[s.current].aiLevel==='hard'&&s.phase==='action'){
      const c=stats.constructionPolicy;
      if(c){turnGates.set(s.turn+':'+s.current,{turn:s.turn,seat:s.current,roll:c.roll,allowUnguarded:c.allowUnguarded});if(c.rejected)constructionRejected++;}
      last={reason:stats.economyDecision,action,construction:c&&{roll:c.roll,allowUnguarded:c.allowUnguarded,mineBlock:c.mineBlock}};
    }return action;},
   apply(s,a){const official=require('../../shared/ai').apply;return input.chance==='native'?official(s,a):chance.apply(s,a,official);}},
  onTransition(s,n,event){
   const p=s.players[s.current],ownTurn=Math.floor((s.turn-1)/size)+1;
   if(event.action?.type==='buyShop')shops.push({seat:p.id,level:p.aiLevel,turn:s.turn,ownTurn,income:income(E,s,p),gold:p.gold});
   if(event.action?.type==='build'){
    const a=event.action,plot=s.map.plots.find(p=>p.id===a.plotId),def=E.fortDef(a.typeId);
    const key=p.id+':'+a.typeId;counts[key]=(counts[key]||0)+1;
    const added=n.fortresses.find(f=>f.owner===p.id&&f.plotId===a.plotId);
    const protectedOnBuild=!!added&&E.rocketImpact(n,added)!==added;
    if(added)lifetimes.set(added.id,{type:a.typeId,owner:p.id,level:p.aiLevel,built:s.turn,protectedOnBuild,shots:0});
    const previous=expiredPuffs.get(p.id+':'+a.plotId);
    if(previous){puffRenewals.push({seat:p.id,level:p.aiLevel,turn:s.turn,previous,now:a.typeId,gold:p.gold});expiredPuffs.delete(p.id+':'+a.plotId);}
    if(p.aiLevel==='hard')builds.push({turn:s.turn,ownTurn,seat:p.id,type:a.typeId,plot:a.plotId,x:plot.x,y:plot.y,cost:p.gold-n.players[p.id].gold,
     facing:a.facing,income:income(E,s,p),gold:p.gold,shop:p.shopOwned,reason:last?.reason,protectedOnBuild,construction:last?.construction,
     nearestStatusGap:added?statusGap(s,n,added):undefined,batteryTallCovered:added?batteryCover(n,added):undefined,
     delayStage:added?delayStage(s,added):undefined,
     closestSun:Math.min(999,...s.fortresses.filter(f=>f.owner===p.id&&f.type==='sunbud').map(f=>Math.max(Math.abs(f.x-plot.x),Math.abs(f.y-plot.y))))});
   }
   if(event.action?.type==='fireSniper'){const life=lifetimes.get(event.action.fortressId);if(life)life.shots++;}
   const remaining=new Set(n.fortresses.map(f=>f.id));
   for(const f of s.fortresses)if(!remaining.has(f.id)){
    if(f.type==='puff'&&f.lifeLeft<=1&&s.current!==n.current&&n.current===f.owner)expiredPuffs.set(f.owner+':'+f.plotId,s.turn);
    const life=lifetimes.get(f.id);
    if(life&&f.type==='cactus')launcherLosses.push({...life,removed:s.turn,rounds:(s.turn-life.built)/size,action:event.action});
   }
   if(s.current!==n.current||n.winner!==null){
    if(input.formation)measureFormation(s,p);
    if([10,20,30,40,60,100].includes(ownTurn))for(const player of s.players)milestones.push({ownTurn,seat:player.id,level:player.aiLevel,income:income(E,s,player),gold:player.gold,shop:player.shopOwned});
    if(p.aiLevel==='hard'&&(p.gold>=2000||last?.reason))deliberations.push({ownTurn,income:income(E,s,p),gold:p.gold,reason:last?.reason,action:event.action});
    if(input.captureCash&&p.aiLevel==='hard'&&event.action?.type==='endTurn'&&p.gold>=2000&&
       (!largestCashPass||p.gold>largestCashPass.gold))largestCashPass={gold:p.gold,state:structuredClone(s)};
   }
  },onComplete(s){last=s;}
 },setup);
 assert(!outcome.outcome.rejections,JSON.stringify(outcome.outcome));assert(!outcome.outcome.capHits,JSON.stringify(outcome.outcome));
 if(input.policy==='after')assert.deepEqual(archiveRules(),source,'Policy changed during this match; do not mix sources');
 // Record a milestone once per seat/round; do not weight four repeated table snapshots.
 const unique=[...new Map(milestones.map(m=>[m.ownTurn+':'+m.seat,m])).values()];
 return {id:setup.id,source,policy:input.policy,suite:input.suite,map:input.map,seed:input.seed,hardSeat:input.hardSeat,mode,size,chance:input.chance||'shared',laps:setup.targetLaps,
  outcome:outcome.outcome,durationClass:mode==='survival'?'not-applicable':P.classify(outcome.outcome.turns,window),window,milestones:unique,builds,shops,deliberations,counts,launcherLosses,puffRenewals,
  ...(input.formation?{formations,launcherLifetimes:[...lifetimes.values()].filter(x=>x.type==='cactus')}:{}),
  ...(input.captureCash?{largestCashPass}:{}),
  final:last.players.map(p=>({seat:p.id,level:p.aiLevel,income:income(E,last,p),gold:p.gold,shop:p.shopOwned})),
  constructionRejected,turnGates:[...turnGates.values()],maxDecisionMs:Math.max(...outcome.events.map(e=>(e.decisionUs||0)/1000))};
 });}
if(!isMainThread&&require.main===module){parentPort.postMessage(run(workerData));}
else if(require.main===module){
 const flags=Object.fromEntries(process.argv.slice(2).map(x=>{const [key,...value]=x.replace(/^--/,'').split('=');return[key,value.length?value.join('='):true];}));
 const policy=flags.policy||'after',suite=flags.suite||'work',chance=flags.chance||'shared';assert(['before','after'].includes(policy));
 const source=policy==='before'?JSON.parse(fs.readFileSync(flags.control||directory+'/before.json')).source:archiveRules();
 let samples=JSON.parse(fs.readFileSync(flags['seed-file']||directory+'/seeds.json')).seeds.filter(x=>suite==='all'||x.suite===suite);
 if(flags['per-map']){const n={};samples=samples.filter(s=>{const k=s.suite+':'+s.map;return(n[k]=(n[k]||0)+1)<=Number(flags['per-map']);});}
 const size=Number(flags.size)||4;
 let jobs=samples.flatMap(s=>Array.from({length:size},(_,hardSeat)=>({...s,hardSeat,policy,chance,size,laps:Number(flags.laps)||2,mode:flags.mode||'race',formation:!!flags.formation,turnLimit:Number(flags['max-turns'])||undefined})));
 if(flags.limit)jobs=jobs.slice(0,Number(flags.limit));
 if(flags.mode==='2v2')jobs=samples.flatMap(s=>[false,true].map(swapped=>({...s,hardSeat:swapped?1:0,swapped,policy,chance,laps:Number(flags.laps)||2,mode:'2v2',formation:!!flags.formation,turnLimit:Number(flags['max-turns'])||undefined})));
 if(flags.abnormal)jobs=samples.slice(0,2).map(s=>({...s,hardSeat:0,policy,chance,laps:8,referenceLaps:2,captureCash:true,turnLimit:Number(flags['max-turns'])||undefined}));
 jobs=jobs.map(job=>({...job,controlFile:flags.control}));
 const out=flags.out||path.join(directory,[policy,suite,chance,flags.mode||'ffa',flags.abnormal?'abnormal':flags.limit?'probe':'full'].join('-')+'.json');
 const checkpoint=out+'.partial.json',manifest=JSON.parse(JSON.stringify({source,protocol:P.VERSION,metricsVersion:'formation-v1-expiry-v2',jobs}));
 const completed=[];
 if(flags.resume){
  const saved=JSON.parse(fs.readFileSync(checkpoint));assert.deepEqual(saved.manifest,manifest,'Resume requires exactly the same source and experiment jobs');
  const seen=new Set();for(const entry of saved.completed){assert(Number.isInteger(entry.job)&&entry.job>=0&&entry.job<jobs.length&&!seen.has(entry.job));assert.deepEqual(entry.row.source,source);seen.add(entry.job);completed.push(entry);}
 }else assert(!fs.existsSync(checkpoint),'Partial run exists; use --resume or choose a different output');
 const pending=jobs.map((job,id)=>({job,id})).filter(x=>!completed.some(c=>c.job===x.id));
 const rows=completed.map(c=>c.row);let index=0;
 async function worker(){while(index<pending.length){const {job,id}=pending[index++];const row=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:job});w.once('message',resolve);w.once('error',reject);w.once('exit',code=>{if(code)reject(Error('Worker exit '+code));});});assert.deepEqual(row.source,source,'Worker policy differs from frozen run');rows.push(row);completed.push({job:id,row});
  fs.writeFileSync(checkpoint+'.tmp',JSON.stringify({manifest,completed}));fs.renameSync(checkpoint+'.tmp',checkpoint);
  console.log(rows.length+'/'+jobs.length+' '+row.id+' '+row.outcome.winnerLevel+' '+row.outcome.turns+' '+row.durationClass);}}
 Promise.all(Array.from({length:Math.min(Number(flags.workers)||3,jobs.length)},worker)).then(()=>{
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  fs.writeFileSync(out,JSON.stringify({source,protocol:P.VERSION,metricsVersion:'formation-v1-expiry-v2',rows},null,2)+'\n');if(fs.existsSync(checkpoint))fs.unlinkSync(checkpoint);console.log('Saved '+out);
 }).catch(e=>{console.error(e);process.exitCode=1;});
}
module.exports={run};
