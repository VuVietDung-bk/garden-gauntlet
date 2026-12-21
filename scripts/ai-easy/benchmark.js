// Native-RNG difficulty ladder: Easy > Baby and Medium > Easy, every mode.
const fs=require('node:fs'),assert=require('node:assert/strict'),{randomBytes,createHash}=require('node:crypto'),{gzipSync,gunzipSync}=require('node:zlib');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {archiveRules}=require('../ai-hard/replay-rules'),{withRuntime,hashState}=require('../ai-baseline/runtime'),{runMatch}=require('../ai-baseline/matches'),P=require('../ai-hard/evaluation-protocol');
const AI=require('../../shared/ai'),families=[{id:'race-duel',mode:'race',size:2},{id:'race-ffa',mode:'race',size:4},{id:'team',mode:'2v2',size:4},{id:'survival-duel',mode:'survival',size:2},{id:'survival-ffa',mode:'survival',size:4}];
const levels={easyBaby:['easy','baby'],mediumEasy:['medium','easy']},directory='docs/ai/easy';
function register(suite,pairs){
 const dir=directory+'/'+suite;fs.mkdirSync(dir,{recursive:true});assert(!fs.existsSync(dir+'/manifest.json'));
 const seen=new Set();function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=dir+'/'+e.name;if(e.isDirectory())scan(p);else if(/\.jsonl?$/.test(e.name))for(const m of fs.readFileSync(p,'utf8').matchAll(/"(?:seed|engineSeed|policySeed)"\s*:\s*(\d+)/g))seen.add(Number(m[1]));}}scan('docs');
 const groups=[],jobs=[];for(const family of families)for(const matchup of Object.keys(levels))for(let i=0;i<pairs;i++){
  let seed;do{seed=randomBytes(4).readUInt32LE();}while(!seed||seen.has(seed));seen.add(seed);
  const group={...family,family:family.id,id:family.id+'-'+matchup+'-'+String(i).padStart(3,'0'),matchup,seed,map:i%2?'large':'medium'};groups.push(group);
  for(const swapped of [false,true])jobs.push({...group,group:group.id,id:group.id+(swapped?'-BA':'-AB'),swapped});
 }
 assert.equal(new Set(groups.map(g=>g.id)).size,groups.length);assert.equal(new Set(jobs.map(j=>j.id)).size,jobs.length);
 const source=archiveRules(),manifest={schema:1,createdAt:new Date().toISOString(),suite,source,harnessHash:createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),runtimeInputs:withRuntime(true,r=>r.source.files),parameters:AI.EASY_PARAMETERS,pairsPerGroup:pairs,groups,jobs,
  protocol:P.VERSION,limits:{raceTurns:1200,survivalTurns:600,steps:60000,actionsPerTurn:40},bootstrap:{samples:10000,seed:141722,unit:'AB/BA seed pair, stratified by map'},
  gates:{fractionStrictlyAbove:.7,intervalLowerStrictlyAbove:.5,minInWindowGames:100},semantics:['Native game RNG; no bonus resources, no shared chance controller','Race duel, competitive FFA (two bots each level), homogeneous 2v2, Survival duel and FFA','Opponents unchanged; better side A means Easy against Baby or Medium against Easy','Fixed 100 pairs per main group in acceptance, never stop early or replace short/long/timeout groups','Survival uses every outcome without a race-duration filter','Source frozen per run; partial completed rows saved atomically for exact resumption']};
 fs.writeFileSync(dir+'/manifest.json',JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});fs.mkdirSync(dir+'/rows',{recursive:true});console.log('Registered '+suite+': '+groups.length+' pairs / '+jobs.length+' games.');
}
function runOne(job,source,inputs){return withRuntime(true,runtime=>{
 if(inputs)assert.deepEqual(runtime.source.files,inputs,'Runtime/map input changed');
 assert.deepEqual(archiveRules(),source);const {D,E}=runtime,[a,b]=levels[job.matchup],order=job.size===2?[a,b]:[a,b,b,a];if(job.swapped)for(let i=0;i<order.length;i++)order[i]=order[i]===a?b:a;
 const members={};const seats=order.map((level,seat)=>{const member=members[level]||0;members[level]=member+1;return{seat,level,side:level===a?'A':'B',aiSeed:(job.seed+(level===a?611:881)+member)>>>0,team:job.mode==='2v2'?([0,3].includes(seat)?0:1):null,player:{...D.PLAYERS[seat],name:level+' '+member,kind:'ai',aiLevel:level}};});
 const window=P.durationWindow(D,job.map,job.size,2),setup={...job,seats,targetLaps:2,config:{seed:job.seed,gameMode:job.mode},limits:{turns:job.mode==='survival'?600:1200,steps:60000,actionsPerTurn:40}};
 const metrics={builds:{},items:{},sun:{},rejections:{},caps:{},directionalBuilds:0,directionViolations:0,berryUses:0,wastedBerry:0,repeatedOtherItemTurns:0,repeatedBerryTurns:0,badPasses:[],budgetPasses:0,shopOpens:{},milestones:[],maxCashPass:null},itemUses=new Map();
 const match=runMatch({...runtime,toRuntimeLevel:x=>x,baselineHash:hashState,ai:{decide(s,random){return AI.decide(s,{random});},apply:AI.apply},onTransition(s,n,event){
  const p=s.players[s.current],level=p.aiLevel,a=event.action,key=level+':';
  for(const player of n.players){const prior=s.players[player.id],cash=metrics.sun[player.aiLevel]||(metrics.sun[player.aiLevel]={gained:0,lost:0,buildSpent:0,itemSpent:0,maxHeld:0});const delta=player.gold-prior.gold;cash.gained+=Math.max(0,delta);cash.lost+=Math.max(0,-delta);cash.maxHeld=Math.max(cash.maxHeld,player.gold);if(a&&!event.rejected&&player.id===p.id){if(a.type==='build')cash.buildSpent+=Math.max(0,-delta);if(a.type==='buyItem'||a.type==='buyShop')cash.itemSpent+=Math.max(0,-delta);}}
  if(event.rejected)metrics.rejections[level]=(metrics.rejections[level]||0)+1;
  if(event.kind==='cap')metrics.caps[level]=(metrics.caps[level]||0)+1;
  if(!a||event.rejected)return;
  if(a.type==='build'){
   metrics.builds[key+a.typeId]=(metrics.builds[key+a.typeId]||0)+1;
   if(level==='easy'&&E.fortDef(a.typeId).directional){const f=n.fortresses.find(f=>f.owner===p.id&&f.plotId===a.plotId);metrics.directionalBuilds++;if(!f||!n.map.tiles.some(t=>E.coversTile(f,t.x,t.y,E.effRange(n,f))))metrics.directionViolations++;}
  }
  if(a.type==='useItem'){
   metrics.items[key+a.itemId]=(metrics.items[key+a.itemId]||0)+1;
   if(level==='easy'){const k=s.turn+':'+p.id+':'+(a.itemId==='heal'?'berry':'other'),uses=(itemUses.get(k)||0)+1;itemUses.set(k,uses);if(uses>1)metrics[a.itemId==='heal'?'repeatedBerryTurns':'repeatedOtherItemTurns']++;
    if(a.itemId==='heal'){metrics.berryUses++;if(n.players[p.id].hp<=p.hp||p.maxHp-p.hp<AI.EASY_PARAMETERS.healMissing)metrics.wastedBerry++;}
   }
  }
  if(a.type==='buyShop')metrics.shopOpens[level]=(metrics.shopOpens[level]||0)+1;
  if(level==='easy'&&a.type==='endTurn'&&s.phase==='action'){
   const memory=p.aiEasy||{},budget=memory.actions>=AI.EASY_PARAMETERS.maxActions||memory.builds>=AI.EASY_PARAMETERS.maxBuilds;
   if(budget)metrics.budgetPasses++;
   else{const income=s.fortresses.reduce((v,f)=>v+(f.owner===p.id?(E.fortDef(f.type).income||0):0),s.config.passiveIncome||0);const options=AI._test.easyBuildOptions(s,p).filter(o=>!o.def.income||AI.EASY_PARAMETERS.incomeTarget===null||income<AI.EASY_PARAMETERS.incomeTarget);if(options.length)metrics.badPasses.push({turn:s.turn,gold:p.gold,options:options.map(o=>o.def.id)});}
   if(p.gold>=500&&(!metrics.maxCashPass||p.gold>metrics.maxCashPass.gold))metrics.maxCashPass={gold:p.gold,turn:s.turn,state:structuredClone(s)};
  }
  if(s.current!==n.current&&[10,20,30,50,100].includes(Math.floor((s.turn-1)/job.size)+1))metrics.milestones.push({turn:s.turn,seat:p.id,level,gold:p.gold,income:s.fortresses.reduce((v,f)=>v+(f.owner===p.id?(E.fortDef(f.type).income||0):0),s.config.passiveIncome||0)});
 }},setup);
 assert.deepEqual(archiveRules(),source);return{job,source,seats:seats.map(({player,...s})=>s),window,durationClass:job.mode==='survival'?'not-applicable':P.classify(match.outcome.turns,window),outcome:match.outcome,metrics};
});}
async function run(suite,workers){const dir=directory+'/'+suite,m=JSON.parse(fs.readFileSync(dir+'/manifest.json'));assert.deepEqual(archiveRules(),m.source);if(m.harnessHash)assert.equal(createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),m.harnessHash);let index=0;const pending=m.jobs.filter(j=>!fs.existsSync(dir+'/rows/'+j.id+'.json.gz'));let done=m.jobs.length-pending.length;
 async function worker(){while(index<pending.length){const job=pending[index++],row=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{job,source:m.source,inputs:m.runtimeInputs}});w.once('message',resolve);w.once('error',reject);w.once('exit',code=>{if(code)reject(Error('Worker exit '+code));});});const file=dir+'/rows/'+job.id+'.json.gz';assert(!fs.existsSync(file),'Duplicate job result');fs.writeFileSync(file+'.tmp',gzipSync(JSON.stringify(row)));fs.renameSync(file+'.tmp',file);done++;console.log(done+'/'+m.jobs.length+' '+job.id+' '+row.outcome.winnerLevel+' '+row.outcome.turns+' '+row.durationClass);}}
 await Promise.all(Array.from({length:Math.min(workers,pending.length)},worker));console.log('Complete '+suite+': '+done+'/'+m.jobs.length);
}
if(!isMainThread&&require.main===module)parentPort.postMessage(runOne(workerData.job,workerData.source,workerData.inputs));
else if(require.main===module){const [command,suite='work',...args]=process.argv.slice(2),flags=Object.fromEntries(args.map(s=>s.replace(/^--/,'').split('=')));if(command==='register')register(suite,Number(flags.pairs)||(suite==='work'?4:100));else if(command==='run')run(suite,Number(flags.workers)||8).catch(e=>{console.error(e);process.exitCode=1;});else throw Error('register|run work|acceptance [--pairs=N] [--workers=N]');}
module.exports={runOne,families,levels};
