// Hard-only changes must not alter rules or either existing lower level.
const fs=require('node:fs'),assert=require('node:assert/strict');
const AI=require('../../shared/ai');
const {scenes}=require('../ui-fixtures/scenarios');
const {archiveRules,loadReplayRules}=require('./replay-rules');
const directory='docs/ai/hard/economy-rework/';
const before=JSON.parse(fs.readFileSync(directory+'before.json')).source,source=archiveRules();
assert.deepEqual(source.rules,before.rules);
const old=loadReplayRules({schema:1,...before},{preferArchive:true}).AI,rows=[];
function random(){let seed=8417263;return()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};}
for(const scene of scenes().filter(v=>v.game.winner===null))for(const level of ['easy','medium']){
 const s=structuredClone(scene.game);s.players[s.current].kind='ai';s.players[s.current].aiLevel=level;
 const unchanged=JSON.stringify(s),expected=old.decide(s,{random:random()}),action=AI.decide(s,{random:random()});
 assert.deepEqual(action,expected,scene.id+':'+level);assert.equal(JSON.stringify(s),unchanged);
 rows.push({scene:scene.id,level,action});
}
for(const file of ['data','maps','engine','ai','ai-hard','appearance'])assert.equal(fs.readFileSync('public/game/'+file+'.js','utf8'),fs.readFileSync('shared/'+file+'.js','utf8'),'Browser module stale: '+file);
fs.writeFileSync(directory+'core-parity.json',JSON.stringify({source,control:before,passed:true,checks:rows.length,browserModules:6,rows},null,2)+'\n');
console.log('Rules unchanged; '+rows.length+' Easy/Medium decisions match; six browser modules match shared source.');
