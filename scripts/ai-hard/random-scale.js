// Preregistered large native-RNG experiment. Does not tune or change any policy.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto'),{gzipSync}=require('node:zlib');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {archiveRules}=require('./replay-rules'),{withRuntime}=require('../ai-baseline/runtime'),P=require('./evaluation-protocol');
const directory='docs/ai/hard/random-scale-20261221';
const observedFiles=['scripts/ai-hard/random-scale.js','scripts/ai-hard/economy-rework-benchmark.js','scripts/ai-baseline/matches.js','scripts/ai-baseline/runtime.js','scripts/ai-hard/evaluation-protocol.js'];
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file));
function identity(){return{source:archiveRules(),harness:Object.fromEntries(observedFiles.map(f=>[f,sha(f)])),runtime:withRuntime(true,r=>r.source.files)};}
function register(){
 fs.mkdirSync(directory,{recursive:true});const file=directory+'/manifest.json';assert(!fs.existsSync(file),'Experiment already registered');
 const frozen=identity();assert.equal(frozen.source.hard,'0319d8a6b0e1afefbb6691eacb722aee26efe90f2d4b26233cede094a6f3b19b');
 // Check all explicit seed records, including ignored docs, before drawing new seeds.
 const seen=new Set();function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const file=dir+'/'+e.name;if(e.isDirectory())scan(file);else if(/\.jsonl?$/.test(e.name))for(const m of fs.readFileSync(file,'utf8').matchAll(/"(?:seed|engineSeed|policySeed)"\s*:\s*(\d+)/g))seen.add(Number(m[1]));}}scan('docs');
 const priorSeedCount=seen.size,groups=[];
 for(let i=0;i<100;i++){let seed;do{seed=randomBytes(4).readUInt32LE();}while(!seed||seen.has(seed));seen.add(seed);groups.push({id:'g'+String(i+1).padStart(3,'0'),map:i%2?'large':'medium',seed});}
 const jobs=[];for(const g of groups)for(const mode of ['race','survival','2v2'])for(let seat=0;seat<(mode==='2v2'?2:4);seat++)jobs.push({...g,id:[g.id,mode,seat].join('-'),group:g.id,mode,hardSeat:seat,size:4,swapped:mode==='2v2'?!!seat:undefined,policy:'after',chance:'native',laps:2,turnLimit:mode==='survival'?600:1200,captureCash:true,formation:true,controlFile:'docs/ai/hard/early-control/candidate.json'});
 // Alternate map groups within each mode/seat; ordering is fixed before results.
 jobs.sort((a,b)=>a.mode.localeCompare(b.mode)||a.hardSeat-b.hardSeat||a.group.localeCompare(b.group));
 assert.equal(new Set(jobs.map(j=>j.id)).size,1000);
 const windows=withRuntime(true,r=>Object.fromEntries(['medium','large'].map(map=>[map,P.durationWindow(r.D,map,4,2)])));
 const manifest={schema:1,createdAt:new Date().toISOString(),purpose:'Measure the unchanged current Hard against Medium (Normal), with fresh random groups and original engine RNG',...frozen,node:process.version,protocol:P.VERSION,priorExplicitSeeds:priorSeedCount,randomSource:'OS randomBytes, nonzero uint32, unique and absent from explicit JSON/JSONL seed records in docs',maps:['medium','large'],laps:2,groups,jobs,windows,bootstrap:{samples:10000,unit:'map/seed group, all four seat rotations or two team assignments kept together; stratified by map',seed:21315781},rules:['400 Race FFA: one Hard and three Medium, four seat rotations per group','400 Survival FFA: one Hard and three Medium, four seat rotations per group','200 2v2: two Hard versus two Medium, both team assignments per group','Original engine RNG and default game configuration; no action or policy changes','Race/team acceptable duration: human-window-v1; run outside-window games to outcome or registered 1200-global-turn cap','Survival: elimination rules, no race-duration filter; 600-global-turn cap','60000 transition and 40 actions-per-turn technical caps from existing harness','Keep every registered seed and failure; do not replace short, long, timeout or error games','No source changes, tuning, new seeds or early stopping based on observed win rates']};
 fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});fs.mkdirSync(directory+'/rows',{recursive:true});
 console.log('Registered '+groups.length+' fresh map/seed groups, '+jobs.length+' games, source '+frozen.source.hard);
}
function runJob(job,frozen){
 assert.deepEqual(identity(),frozen,'Frozen source, harness or map input changed');
 const start=Date.now();let result;
 try{result={status:'recorded',row:require('./economy-rework-benchmark').run({...job,suite:'random-scale'})};assert.deepEqual(result.row.source,frozen.source);}
 catch(error){result={status:'error',error:{name:error.name,message:error.message,stack:error.stack}};}
 assert.deepEqual(identity(),frozen,'Frozen source, harness or map input changed during game');
 return{jobId:job.id,job,elapsedMs:Date.now()-start,...result};
}
async function run(flags){
 const manifest=read(directory+'/manifest.json'),frozen={source:manifest.source,harness:manifest.harness,runtime:manifest.runtime};assert.deepEqual(identity(),frozen);
 let pending=manifest.jobs.filter(job=>!fs.existsSync(directory+'/rows/'+job.id+'.json.gz'));
 if(flags.mode)pending=pending.filter(j=>j.mode===flags.mode);
 if(flags.shard){const [part,total]=flags.shard.split('/').map(Number);assert(part>=0&&part<total);pending=pending.filter(j=>manifest.jobs.findIndex(k=>k.id===j.id)%total===part);}
 let index=0,done=manifest.jobs.length-manifest.jobs.filter(j=>!fs.existsSync(directory+'/rows/'+j.id+'.json.gz')).length;
 console.log('Already recorded '+done+'/'+manifest.jobs.length+'; pending in this run '+pending.length);
 const workers=Number(flags.workers)||6;
 async function worker(){while(index<pending.length){const job=pending[index++];const result=await new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{job,frozen}});w.once('message',resolve);w.once('error',reject);w.once('exit',code=>{if(code)reject(Error('Worker exit '+code));});});
   const out=directory+'/rows/'+job.id+'.json.gz';assert(!fs.existsSync(out));fs.writeFileSync(out+'.tmp',gzipSync(JSON.stringify(result)));fs.renameSync(out+'.tmp',out);done++;
   console.log(done+'/'+manifest.jobs.length+' '+job.id+' '+job.map+' '+(result.row?.outcome.winnerLevel||result.row?.outcome.status||result.status)+' '+(result.row?.outcome.turns??'')+' '+(result.row?.durationClass||'')+' '+(result.elapsedMs/1000).toFixed(1)+'s');
 }}
 await Promise.all(Array.from({length:Math.min(workers,pending.length)},worker));console.log('Finished selected jobs; '+done+'/'+manifest.jobs.length+' recorded.');
}
if(!isMainThread){parentPort.postMessage(runJob(workerData.job,workerData.frozen));}
else if(require.main===module){const [command,...args]=process.argv.slice(2),flags=Object.fromEntries(args.map(s=>{const [k,...v]=s.replace(/^--/,'').split('=');return[k,v.join('=')||true];}));if(command==='register')register();else if(command==='run')run(flags).catch(e=>{console.error(e);process.exitCode=1;});else throw Error('Usage: node scripts/ai-hard/random-scale.js register|run [--mode=race|survival|2v2] [--workers=6] [--shard=0/2]');}
module.exports={directory,identity};
