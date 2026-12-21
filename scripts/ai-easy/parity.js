const fs=require('node:fs'),z=require('node:zlib'),assert=require('node:assert/strict');
const {archiveRules,loadReplayRules}=require('../ai-hard/replay-rules'),{withRuntime,randomStream,hashState}=require('../ai-baseline/runtime'),{runMatch}=require('../ai-baseline/matches');
const baseline=require('../../docs/ai/easy/baseline.json').source,old=loadReplayRules({schema:1,...baseline},{preferArchive:true}),AI=require('../../shared/ai'),source=archiveRules();
assert.equal(source.hard,baseline.hard,'Hard source changed');
for(const file of ['shared/maps.js','server/gameloop.js'])assert.equal(source.rules[file],baseline.rules[file],file+' changed');
const archived=JSON.parse(z.gunzipSync(fs.readFileSync('docs/ai/hard/rules/'+baseline.bundle+'.json.gz')));
assert.equal(fs.readFileSync('shared/engine.js','utf8').replace('config: cfg, aiLevelVersion: D.AI_LEVEL_VERSION,','config: cfg,'),archived.files['shared/engine.js'],'Only game contract metadata may change in engine');
const rows=[],fixtures=[];withRuntime(true,runtime=>{
 for(const key of Object.keys(old.D))if(!/^AI_|^normalizeAi|^DEFAULT_AI|^MAPS$|^MAP_LIST$/.test(key)&&typeof old.D[key]!=='function')assert.deepEqual(runtime.D[key],old.D[key],'Physics/data '+key);
 const scenes=require('../ui-fixtures/scenarios').scenes();
 for(const scene of scenes.filter(x=>x.game.winner===null))for(const level of ['baby','medium','hard']){
  const s=structuredClone(scene.game);s.players[s.current].aiLevel=level;s.players[s.current].kind='ai';const unchanged=hashState(s),draws=[0,0],actions=[];
  for(const [i,policy]of [old.AI,AI].entries()){const rng=randomStream(5521);actions.push(policy.decide(s,{level:i===0&&level==='baby'?'easy':level,random:()=>{draws[i]++;return rng();}}));}
  assert.deepEqual(actions[1],actions[0],scene.id+':'+level);assert.equal(draws[0],draws[1]);assert.equal(hashState(s),unchanged);fixtures.push({scene:scene.id,level,action:actions[1],draws:draws[1]});
 }
 for(const mode of ['race','2v2','survival'])for(const map of ['tiny','medium'])for(const level of ['baby','medium']){
  const size=mode==='2v2'?4:2,seed=704841+rows.length*71,seats=Array.from({length:size},(_,i)=>({seat:i,level,side:i===0?'A':'B',aiSeed:seed+711+i,team:mode==='2v2'?([0,3].includes(i)?0:1):null,player:{...runtime.D.PLAYERS[i],kind:'ai',aiLevel:level}}));
  const setup={id:[mode,map,level].join('-'),map,seats,targetLaps:2,config:{seed,gameMode:mode},limits:{turns:400,steps:30000,actionsPerTurn:40}};
  const streams=seats.map(p=>randomStream(p.aiSeed));let checked=0;
  const match=runMatch({...runtime,toRuntimeLevel:x=>x,baselineHash:hashState,ai:{decide(s,random){const draws=[0,0],a=old.AI.decide(s,{level:level==='baby'?'easy':'medium',random:()=>{draws[0]++;return streams[s.current]();}}),b=AI.decide(s,{random:()=>{draws[1]++;return random();}});assert.deepEqual(b,a,setup.id+':'+s.turn);assert.deepEqual(draws[1],draws[0]);checked++;return b;},apply(s,a){const expected=old.AI.apply(s,a),actual=AI.apply(s,a);assert.deepEqual(actual,expected,setup.id+':'+s.turn+':apply');return actual;}},onTransition(s,n,event){if(event.kind==='walk')assert.deepEqual(n,old.E.advanceMove(s,null));}},setup);
  assert(!['ai-error','stalled'].includes(match.outcome.status));rows.push({id:setup.id,decisions:checked,outcome:match.outcome});console.log(setup.id+' exact decisions '+checked);
 }
});
fs.writeFileSync('docs/ai/easy/parity.json',JSON.stringify({source,baseline,passed:true,hardSourceUnchanged:true,engineOnlyContractMetadataChanged:true,fixtures,rows,scope:'Exact actions and policy-random draw counts in 51 representative fixture/level combinations. Full Baby/Medium games compare every decision, applied state and automatic movement to the pre-change policy/engine on identical inputs, including any baseline rejection. Metadata and labels do not change gameplay.'},null,2)+'\n');console.log('Baby/Medium full-game and Medium/Hard fixture parity passed.');
