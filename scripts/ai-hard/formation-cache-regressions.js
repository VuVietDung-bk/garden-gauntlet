// New state-dependent formation values must survive shared-map cache reuse.
const assert=require('node:assert/strict'),fs=require('node:fs');
const AI=require('../../shared/ai');
const {scenes}=require('../ui-fixtures/scenarios');
const {archiveRules,loadReplayRules}=require('./replay-rules');
const source=archiveRules(),samples=[];
for(const scene of scenes().filter(s=>s.game.winner===null&&s.game.phase!=='move')){
 for(const variant of ['original','injury','disabled']){
  const s=structuredClone(scene.game);s.map=scene.game.map;
  s.players[s.current].kind='ai';s.players[s.current].aiLevel='hard';
  if(variant==='injury')s.players.forEach(p=>p.hp=Math.max(1,p.hp-70));
  if(variant==='disabled')s.fortresses.slice(0,3).forEach(f=>{f.disabledTurns=5;if(f.shieldLeft)f.shieldLeft=0;});
  samples.push({id:scene.id+':'+variant,state:s});
 }
}
const rows=[];
for(const sample of [...samples,...samples.slice().reverse()]){
 const s=sample.state,before=JSON.stringify(s),fresh=loadReplayRules({schema:1,...source},{preferArchive:true});
 const expected=fresh.AI.decide(s),actual=AI.decide(s);
 assert.deepEqual(actual,expected,sample.id+' warm/cold action mismatch');assert.equal(JSON.stringify(s),before);
 assert.notEqual(AI.apply(s,actual),s,sample.id+' rejected');rows.push({id:sample.id,action:actual});
}
fs.writeFileSync('docs/ai/hard/economy-rework/cache-regressions.json',JSON.stringify({source,passed:true,checks:rows.length,rows},null,2)+'\n');
console.log('Formation cache regressions passed: '+rows.length);
