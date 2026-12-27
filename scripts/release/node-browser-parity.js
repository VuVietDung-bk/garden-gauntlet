const fs=require('node:fs'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{once}=require('node:events'),{createHash}=require('node:crypto');
const {chromium}=require(process.env.GG_PLAYWRIGHT||'playwright'),AI=require('../../shared/ai'),{randomStream}=require('../ai-baseline/runtime');
const scenes=require('../ui-fixtures/scenarios').scenes();
async function run(){
 const server=spawn(process.execPath,['-e',"const app=require('./server/index');app.server.on('listening',()=>console.log('PARITY_URL=http://127.0.0.1:'+app.server.address().port));"],{env:{...process.env,PORT:'0',GG_DB_FILE:':memory:',GG_PG_URL:'',DATABASE_URL:''},stdio:['ignore','pipe','pipe']});let browser;const errors=[];
 try{const url=await new Promise((resolve,reject)=>{let out='';const t=setTimeout(()=>reject(Error('Server timeout')),10000);server.stdout.on('data',v=>{out+=v;const m=out.match(/PARITY_URL=(http:\/\/127.0.0.1:\d+)/);if(m){clearTimeout(t);resolve(m[1]);}});});
  browser=await chromium.launch({executablePath:process.env.GG_CHROMIUM});const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(url);await page.waitForFunction(()=>window.GGAI&&window.GGHardAI);
  const rows=[];for(const scene of scenes.filter(x=>x.game.winner===null))for(const level of ['baby','easy','medium','hard']){
   const state=structuredClone(scene.game);Object.assign(state.players[state.current],{kind:'ai',aiLevel:level,profileId:'builtin-'+level,profileVersion:1});const before=JSON.stringify(state);let draws=0;const rng=randomStream(621912),action=AI.decide(state,{random:()=>{draws++;return rng();}}),next=AI.apply(state,action);assert.equal(JSON.stringify(state),before);
   const remote=await page.evaluate(({state})=>{let seed=621912,draws=0;const before=JSON.stringify(state),action=GGAI.decide(state,{random:()=>{draws++;seed=(seed+0x6d2b79f5)>>>0;let bits=Math.imul(seed^(seed>>>15),seed|1);bits^=bits+Math.imul(bits^(bits>>>7),bits|61);return((bits^(bits>>>14))>>>0)/4294967296;}}),next=GGAI.apply(state,action);return{action:JSON.parse(JSON.stringify(action)),next:JSON.parse(JSON.stringify(next)),draws,unchanged:JSON.stringify(state)===before};},{state});
   assert.deepEqual(remote.action,JSON.parse(JSON.stringify(action)),scene.id+':'+level);assert.equal(remote.draws,draws);assert.deepEqual(remote.next,JSON.parse(JSON.stringify(next)));assert(remote.unchanged);rows.push({scene:scene.id,seed:scene.game.config.seed,mode:scene.game.gameMode,level,phase:state.phase,action,draws});
  }
  assert.deepEqual(errors,[]);const files=Object.fromEntries(['data','maps','engine','ai','ai-hard','appearance'].map(n=>{const raw=fs.readFileSync('shared/'+n+'.js');assert(raw.equals(fs.readFileSync('public/game/'+n+'.js')));return[n,createHash('sha256').update(raw).digest('hex')];}));
  const target=process.env.GG_RELEASE_PARITY_REPORT||'docs/release/R01-R03/node-browser-parity.json';fs.mkdirSync(require('node:path').dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify({passed:true,browser:browser.version(),rows,files,errors},null,2)+'\n');console.log('Node/browser exact action, random draws and resulting state: '+rows.length+' cases');
 }finally{await browser?.close();server.kill('SIGTERM');}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
