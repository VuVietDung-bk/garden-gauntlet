// Supplement frozen trials with all five plants' positions and item actions.
// Instrument only the exported actual apply call: AI's private simulation
// callback is untouched. Replaying an input is not a fresh strength sample.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{gzipSync,gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const Module=require('node:module'),AI=require('../../shared/ai'),E=require('../../shared/engine');
// The frozen runner starts a game when imported inside a Worker. Load it as a
// library without entering that CLI/worker branch; its runOne code and files
// stay byte-for-byte unchanged. Other imports use ordinary Node resolution.
const frozenFile=require.resolve('./measure-eris'),library=new Module(frozenFile,module),localRequire=Module.createRequire(frozenFile);
library.filename=frozenFile;library.paths=module.paths;
library.require=id=>id==='node:worker_threads'?{...localRequire(id),isMainThread:true}:localRequire(id);
library._compile(fs.readFileSync(frozenFile,'utf8'),frozenFile);const frozen=library.exports;
const read=file=>JSON.parse(gunzipSync(fs.readFileSync(file))),copy=v=>JSON.parse(JSON.stringify(v));
function record(job,manifest){
 const placements=[],items=[],ends=[],decide=AI.decide,apply=AI.apply;let trace={};
 AI.decide=function(s,options){const action=decide(s,options);if(s.current===job.seat)trace=options?.stats||{};return action;};
 AI.apply=function(before,action){const after=apply(before,action);if(before.current!==job.seat||after===before)return after;const actor=before.players[job.seat];
  if(action.type==='build'){
   const f=after.fortresses.find(f=>f.plotId===action.plotId);assert(f&&f.owner===job.seat);
   const guards=after.fortresses.filter(w=>E.areAllies(after,w.owner,f.owner)&&E.shieldLeftOf(w)>0&&E.shieldCovers(w,f));
   placements.push({id:f.id,type:f.type,turn:before.turn,ownTurn:Math.ceil(before.turn/job.size),plotId:f.plotId,x:f.x,y:f.y,facing:f.facing,paidCost:f.paidCost,
    roadCells:f.type==='chomper'?before.map.tiles.filter(t=>E.coversTile(f,t.x,t.y,E.effRange(after,f))).map(t=>t.id):[],
    guards:guards.map(w=>({id:w.id,type:w.type,remainingHits:E.shieldLeftOf(w)})),goldBefore:actor.gold,goldAfter:after.players[job.seat].gold,income:E.incomeOf(after,job.seat),reason:trace.reason||'filtered Hard',alternatives:copy(trace.offers?.slice(0,3)||[])});
  }
  if(action.type==='buyItem'||action.type==='useItem'){
   const delta={};for(const id of new Set([...Object.keys(actor.items),...Object.keys(after.players[job.seat].items)])){const n=(after.players[job.seat].items[id]||0)-(actor.items[id]||0);if(n)delta[id]=n;}
   items.push({turn:before.turn,phase:before.phase,type:action.type,itemId:action.itemId,target:copy(action.target??null),goldBefore:actor.gold,goldAfter:after.players[job.seat].gold,inventoryDelta:delta});
  }
  if(action.type==='endTurn'){
   const forts=before.fortresses.filter(f=>E.areAllies(before,f.owner,job.seat)),traps=forts.filter(f=>f.owner===job.seat&&f.type==='chomper');
   ends.push({turn:before.turn,gold:actor.gold,income:E.incomeOf(before,job.seat),traps:traps.map(f=>({id:f.id,plotId:f.plotId,cooldown:f.cooldownLeft,guards:forts.filter(w=>E.shieldLeftOf(w)>0&&E.shieldCovers(w,f)).map(w=>({id:w.id,type:w.type,remainingHits:E.shieldLeftOf(w)}))}))});
  }
  return after;
 };
 try{return{jobId:job.id,identity:manifest.identity,placements,items,ends,result:frozen.runOne(job,manifest)};}finally{AI.decide=decide;AI.apply=apply;}
}
const projection=r=>Object.fromEntries(['status','winner','win','turns','transitions','plants','itemsBought','itemsUsed','shopOwnTurn','income','traps','cash','mine','progressLost','actionCap','final','placements'].map(k=>[k,r[k]]));
function verify(dir){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),checked=[],missing=[];
 for(const job of manifest.jobs){const primary=path.join(dir,'rows',job.id+'.json.gz'),supplement=path.join(dir,'telemetry',job.id+'.json.gz');if(!fs.existsSync(primary)||!fs.existsSync(supplement)){missing.push(job.id);continue;}
  const a=read(primary),b=read(supplement);assert.deepEqual(b.identity,manifest.identity);assert.deepEqual(b.result,projection(a),'Instrumentation changed the outcome, resources or decision result: '+job.id);
  assert.equal(b.placements.length,Object.values(a.plants).reduce((x,y)=>x+y,0));checked.push(job.id);
 }
 const result={complete:checked.length===manifest.jobs.length,checked:checked.length,registered:manifest.jobs.length,missing,identity:manifest.identity,observerSha256:createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),scope:'Exact same-seed replays, not additional independent samples. No action/seed changes. All five plant positions, facing/cost/guard, item actions and own-end defenses; core outcome, transitions, resources, placement choices and counters exactly equal the primary trial.'};fs.writeFileSync(path.join(dir,'telemetry-verification.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({complete:result.complete,checked:result.checked,missing:missing.length}));return result;
}
async function run(dir,workers){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));assert.deepEqual(frozen.identity(),manifest.identity);fs.mkdirSync(path.join(dir,'telemetry'),{recursive:true});let i=0,done=0;
 const jobs=manifest.jobs.filter(j=>!fs.existsSync(path.join(dir,'telemetry',j.id+'.json.gz')));
 async function worker(){while(i<jobs.length){const job=jobs[i++],row=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{job,manifest}});w.once('message',resolve);w.once('error',reject);w.once('exit',c=>{if(c)reject(Error('Telemetry worker exit '+c));});});row.result=projection(row.result);const file=path.join(dir,'telemetry',job.id+'.json.gz');fs.writeFileSync(file+'.tmp',gzipSync(JSON.stringify(row)));fs.renameSync(file+'.tmp',file);if(++done%20===0)console.log('Telemetry '+done+'/'+jobs.length+' '+job.id);}}
 await Promise.all(Array.from({length:Math.min(workers,jobs.length)},worker));verify(dir);
}
if(!isMainThread)parentPort.postMessage(record(workerData.job,workerData.manifest));
else if(require.main===module){const [command,dir,count]=process.argv.slice(2);if(!dir)throw Error('Usage: collect-eris-telemetry.js run|verify DIRECTORY [workers=2]');if(command==='verify')verify(dir);else if(command==='run')run(dir,Number(count)||2).catch(e=>{console.error(e);process.exitCode=1;});else throw Error('Unknown command');}
module.exports={verify};
