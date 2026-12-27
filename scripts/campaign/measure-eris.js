// Preregistered native-RNG paired comparison. No game source or RNG rewriting.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomInt,createHash}=require('node:crypto'),{gzipSync,gunzipSync}=require('node:zlib');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),M=require('../../shared/maps'),H=require('../../shared/ai-hard');
require('../../server/maps-loader').loadMaps(D,M);
const {randomStream}=require('../ai-baseline/runtime'),P=require('../ai-hard/evaluation-protocol');
const PLANTS=['sunbud','twinsun','wallnut','tallnut','chomper'];
const files=['shared/data.js','shared/engine.js','shared/maps.js','shared/ai.js','shared/ai-hard.js','shared/ai-eris.js','shared/bot-profiles.js',__filename,'public/maps/medium.json','public/maps/large.json'];
const identity=()=>Object.fromEntries(files.map(f=>[path.isAbsolute(f)?'scripts/campaign/measure-eris.js':f,createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
function register(dir,n=100){
 fs.mkdirSync(dir,{recursive:true});const jobs=[],seen=new Set();
 for(const group of ['duel','ffa','team','hard-reference'])for(let i=0;i<(group==='hard-reference'?12:n);i++){
  let seed;do{seed=randomInt(1,0x7fffffff);}while(seen.has(seed));seen.add(seed);
  const size=group==='duel'?2:4,seat=i%size,map=Math.floor(i/size)%2?'large':'medium';
  for(const policy of ['specialist','filtered-hard'])jobs.push({id:group+'-'+String(i).padStart(3,'0')+'-'+policy,pair:group+'-'+i,group,seed,seat,map,size,mode:group==='team'?'2v2':'race',policy});
 }
 const manifest={schema:1,createdAt:new Date().toISOString(),node:process.version,identity:identity(),pairsPerMainGroup:n,jobs,
  protocol:'Native engine RNG. OS-random seeds frozen before outcomes. Same seed/map/seat paired specialist vs Hard using the engine-enforced five-plant whitelist. Seats and Medium/Large balanced across pairs. One Eris and Medium opponents; team ally Medium in the opposite team seat (0+3 / 1+2). Hard-reference uses Hard opponents and is descriptive only. Original RNG draws can diverge after different decisions; paired seed does not mean identical dice. No duration exclusion or early stopping.',
  reference:P.REFERENCE,limits:{globalTurns:1600,transitions:60000,actionsPerTurn:40}};
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(dir,'source.json.gz'),gzipSync(JSON.stringify({identity:manifest.identity,files:Object.fromEntries(files.map(f=>[path.isAbsolute(f)?'scripts/campaign/measure-eris.js':f,fs.readFileSync(f,'utf8')]))})));fs.mkdirSync(path.join(dir,'rows'),{recursive:true});console.log('Registered',jobs.length,'games:',dir);
}
function runOne(job,manifest){
 assert.deepEqual(identity(),manifest.identity,'Measurement source changed');const random=randomStream(job.seed^0x37ae19c1),start=Date.now();
 let s=E.runUpkeep(E.createGame(job.map,Array.from({length:job.size},(_,id)=>({kind:'ai',aiLevel:id===job.seat?'hard':job.group==='hard-reference'?'hard':'medium',profileId:id===job.seat?'eris':job.group==='hard-reference'?'builtin-hard':'builtin-medium',profileVersion:1,name:id===job.seat?'Eris':'Control '+id})),2,{seed:job.seed,gameMode:job.mode}));
 const result={...job,status:'playing',plants:Object.fromEntries(PLANTS.map(id=>[id,0])),itemsBought:{},itemsUsed:{},shopOwnTurn:null,income:[],placements:[],traps:{coverage:[0,0,0],usefulCoverage:[0,0,0],guarded:0,guardedAtFirstEnd:0,exposedAtFirstEnd:0,bites:0,wipes:0,blocked:0,sleepTurns:0,removedBeforeFirstBite:0},cash:{spentPlants:0,spentItems:0,spentShop:0,received:0,lostOrSpent:0,maxHeld:0,holds:[]},decisions:{n:0,totalMs:0,maxMs:0},mine:{alliedLoss:0,enemyLoss:0,alliedValue:0,enemyValue:0},progressLost:0,actionCap:0};
 const fired=new Set(),guardChecked=new Set();let turn=-1,actions=0,steps=0,why=null;
 while(s.winner===null&&s.turn<manifest.limits.globalTurns&&steps<manifest.limits.transitions){
  if(s.turn!==turn){turn=s.turn;actions=0;if(s.current===job.seat){result.income.push({turn:s.turn,ownTurn:Math.ceil(s.turn/job.size),income:E.incomeOf(s,s.players[job.seat]),gold:s.players[job.seat].gold});result.traps.sleepTurns+=s.fortresses.filter(f=>f.owner===job.seat&&f.type==='chomper'&&f.cooldownLeft>0).length;}}
  const actor=s.players[s.current],isEris=s.current===job.seat,stats={};let a,after;const combat=[];
  try{
   if(s.phase==='move')after=E.observeCombat(e=>combat.push(e),()=>E.advanceMove(s));
   else{
    if(++actions>manifest.limits.actionsPerTurn){result.actionCap++;why='action-cap';break;}
    const t=performance.now();a=AI.decide(s,{random,erisBaseline:job.policy==='filtered-hard',stats:isEris?stats:undefined});
    if(isEris){const ms=performance.now()-t;result.decisions.n++;result.decisions.totalMs+=ms;result.decisions.maxMs=Math.max(result.decisions.maxMs,ms);}
    after=E.observeCombat(e=>combat.push(e),()=>AI.apply(s,a));
   }
   if(after===s){why='rejected '+JSON.stringify(a);break;}
  }catch(error){why=error.stack;break;}
  const ally=id=>E.areAllies(s,id,job.seat),built=isEris&&a?.type==='build'?after.fortresses.find(f=>f.plotId===a.plotId):null;
  if(built){result.plants[built.type]=(result.plants[built.type]||0)+1;result.cash.spentPlants+=Math.max(0,actor.gold-after.players[actor.id].gold);
   if(built.type==='chomper'){
    // Chomper range is effective engine range, including temporary range boost.
    const cells=s.map.tiles.filter(t=>E.coversTile(built,t.x,t.y,E.effRange(after,built))).map(t=>t.id),guards=after.fortresses.filter(f=>ally(f.owner)&&E.shieldLeftOf(f)>0&&E.shieldCovers(f,built));
    const depth=require('../../shared/ai-eris')._test.context(s).depth,usefulCells=cells.filter(id=>(depth.get(id)||0)>0);
    result.traps.coverage[Math.min(2,cells.length)]++;result.traps.usefulCoverage[Math.min(2,usefulCells.length)]++;result.traps.guarded+=guards.length>0?1:0;
    result.placements.push({turn:s.turn,plotId:built.plotId,facing:built.facing,cells,usefulCells,guards:guards.map(g=>({id:g.id,type:g.type,hits:E.shieldLeftOf(g)})),reason:stats.reason||'filtered Hard',alternatives:stats.placement?.slice(0,3)});
   }
  }
  if(isEris&&a?.type==='buyShop'){result.shopOwnTurn??=Math.ceil(s.turn/job.size);result.cash.spentShop+=Math.max(0,actor.gold-after.players[actor.id].gold);}
  if(isEris&&a?.type==='buyItem'){result.itemsBought[a.itemId]=(result.itemsBought[a.itemId]||0)+1;result.cash.spentItems+=Math.max(0,actor.gold-after.players[actor.id].gold);}
  if(isEris&&a?.type==='useItem')result.itemsUsed[a.itemId]=(result.itemsUsed[a.itemId]||0)+1;
  if(isEris&&a?.type==='endTurn'){
   for(const f of s.fortresses.filter(f=>f.owner===job.seat&&f.type==='chomper'&&!guardChecked.has(f.id))){
    guardChecked.add(f.id);const covered=s.fortresses.some(w=>E.areAllies(s,w.owner,f.owner)&&E.shieldLeftOf(w)>0&&E.shieldCovers(w,f));result.traps[covered?'guardedAtFirstEnd':'exposedAtFirstEnd']++;
   }
   result.cash.maxHeld=Math.max(result.cash.maxHeld,actor.gold);
   if(actor.gold>=4000&&result.cash.holds.length<2)result.cash.holds.push({turn:s.turn,gold:actor.gold,reason:stats.reason||'filtered Hard',diagnostic:stats.hold,offers:stats.offers,state:s});
  }
  const remaining=new Set(after.fortresses.map(f=>f.id));
  for(const f of s.fortresses){const now=after.fortresses.find(n=>n.id===f.id);
   if(f.owner===job.seat&&f.type==='chomper'){
    if(now&&f.cooldownLeft===0&&now.cooldownLeft>0){result.traps.bites++;fired.add(f.id);const hit=combat.filter(c=>c.fortressId===f.id&&c.kind==='damage'),wipe=combat.some(c=>c.kind==='wipe'&&hit.some(h=>h.victim===c.victim));result.traps.wipes+=wipe?1:0;result.traps.blocked+=wipe?0:1;}
    if(!now&&!fired.has(f.id))result.traps.removedBeforeFirstBite++;
   }
   if((after.boomCount||0)>(s.boomCount||0)&&after.current===job.seat&&!remaining.has(f.id)&&s.mines.some(m=>m.owner===job.seat&&m.fuse<=1&&Math.max(Math.abs(m.x-f.x),Math.abs(m.y-f.y))<=(m.radius||1))){const friendly=ally(f.owner);result.mine[friendly?'alliedLoss':'enemyLoss']++;result.mine[friendly?'alliedValue':'enemyValue']+=f.paidCost??E.fortDef(f.type).cost;}
  }
  for(const e of combat)if(e.kind==='wipe'&&!ally(e.victim))result.progressLost+=Math.max(0,H.remaining(after,after.players[e.victim])-H.remaining(s,s.players[e.victim]));
  const goldDelta=after.players[job.seat].gold-s.players[job.seat].gold;result.cash[goldDelta>0?'received':'lostOrSpent']+=Math.abs(goldDelta);s=after;steps++;
 }
 result.status=why?'error':s.winner===null?'timeout':'finished';result.error=why;result.winner=s.winner;result.win=s.winner!==null&&E.areAllies(s,s.winner,job.seat);result.turns=s.turn;result.transitions=steps;result.elapsedMs=Date.now()-start;
 const window=P.durationWindow(D,job.map,job.size,2);result.durationWindow=window;result.durationClass=P.classify(s.turn,window);result.final={gold:s.players[job.seat].gold,income:E.incomeOf(s,s.players[job.seat]),items:s.players[job.seat].items,freePlots:s.map.plots.length-s.fortresses.length};
 // Warnings are observations, not automatic failures. Save the exact state for
 // long/full-board and unspent-cash review, including the losing games.
 if(why||s.turn>window.max||result.cash.maxHeld>=4000||result.traps.coverage[0])result.auditState=s;
 assert.deepEqual(identity(),manifest.identity,'Source changed during game');return result;
}
async function run(dir,workers=4){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));assert.deepEqual(identity(),manifest.identity);const jobs=manifest.jobs.filter(j=>!fs.existsSync(path.join(dir,'rows',j.id+'.json.gz')));let index=0,done=manifest.jobs.length-jobs.length;
 async function worker(){while(index<jobs.length){const job=jobs[index++],row=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{job,manifest}});w.once('message',resolve);w.once('error',reject);w.once('exit',c=>{if(c)reject(Error('worker exit '+c));});});fs.writeFileSync(path.join(dir,'rows',job.id+'.json.gz'),gzipSync(JSON.stringify(row)));done++;if(done%10===0||row.status!=='finished')console.log(JSON.stringify({done,of:manifest.jobs.length,job:job.id,status:row.status,win:row.win,turns:row.turns,ms:row.elapsedMs,error:row.error}));}}
 await Promise.all(Array.from({length:Math.min(workers,jobs.length)},worker));summarize(dir);
}
function summarize(dir){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),rows=manifest.jobs.map(j=>{const f=path.join(dir,'rows',j.id+'.json.gz');return fs.existsSync(f)?JSON.parse(gunzipSync(fs.readFileSync(f))):null;}).filter(Boolean),groups=[];
 for(const group of ['duel','ffa','team','hard-reference'])for(const policy of ['specialist','filtered-hard']){
  const runs=rows.filter(r=>r.group===group&&r.policy===policy),n=runs.length;if(!n)continue;const mean=fn=>runs.reduce((v,r)=>v+fn(r),0)/n,turns=runs.map(r=>r.turns).sort((a,b)=>a-b);
  groups.push({group,policy,n,finished:runs.filter(r=>r.status==='finished').length,wins:runs.filter(r=>r.win).length,winRate:mean(r=>+r.win),durationClasses:Object.fromEntries(['short','accepted','long'].map(k=>[k,runs.filter(r=>r.durationClass===k).length])),accepted:{n:runs.filter(r=>r.durationClass==='accepted').length,wins:runs.filter(r=>r.durationClass==='accepted'&&r.win).length},medianTurns:turns[Math.floor(n/2)],maxTurns:turns.at(-1),plantMean:Object.fromEntries(PLANTS.map(id=>[id,mean(r=>r.plants[id]||0)])),shopOpened:runs.filter(r=>r.shopOwnTurn!==null).length,meanShopOwnTurn:mean(r=>r.shopOwnTurn||0),traps:Object.fromEntries(Object.keys(runs[0].traps).filter(k=>!Array.isArray(runs[0].traps[k])).map(k=>[k,mean(r=>r.traps[k])])),coverage:[0,1,2].map(i=>runs.reduce((v,r)=>v+r.traps.coverage[i],0)),usefulCoverage:[0,1,2].map(i=>runs.reduce((v,r)=>v+(r.traps.usefulCoverage?.[i]||0),0)),maxDecisionMs:Math.max(...runs.map(r=>r.decisions.maxMs)),meanDecisionMs:runs.reduce((v,r)=>v+r.decisions.totalMs,0)/runs.reduce((v,r)=>v+r.decisions.n,0),cashWarnings:runs.filter(r=>r.cash.holds.length).length});
 }
 const report={schema:1,registered:manifest.jobs.length,recorded:rows.length,identity:manifest.identity,protocol:manifest.protocol,groups,errors:rows.filter(r=>r.status!=='finished').map(r=>({id:r.id,error:r.error,status:r.status})),note:'Keep all outcomes. Accepted-window rates are descriptive; short/long/timeout rows remain in the overall rates. No predefined strength target. See rows for per-item counts, trajectories and exact audit states.'};fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));return report;
}
if(!isMainThread)parentPort.postMessage(runOne(workerData.job,workerData.manifest));
else if(require.main===module){const [command,dir,n]=process.argv.slice(2);if(!dir)throw Error('Usage: measure-eris.js register|run|summary DIRECTORY [pairs=100 / workers=4]');if(command==='register')register(dir,Number(n)||100);else if(command==='run')run(dir,Number(n)||4).catch(e=>{console.error(e);process.exitCode=1;});else if(command==='summary')summarize(dir);else throw Error('Unknown command');}
module.exports={register,runOne,summarize,identity};
