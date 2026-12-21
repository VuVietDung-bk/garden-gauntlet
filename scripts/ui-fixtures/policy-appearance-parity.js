const fs=require('fs'),assert=require('assert'),{createHash}=require('crypto');
const root=require('node:path').resolve(__dirname,'../..');const AI=require(root+'/shared/ai'),D=require(root+'/shared/data'),A=require(root+'/shared/appearance');
const scenes=require(root+'/scripts/ui-fixtures/scenarios').scenes();
const released=JSON.parse(fs.readFileSync(root+'/docs/ai/hard/release-review.json'));
const old=Object.fromEntries(['data.js','maps.js','engine.js','ai.js','ai-hard.js'].map(name=>['shared/'+name,released.assets['public/game/'+name].sha256]));
for(const [file,sha] of Object.entries(old))assert.equal(createHash('sha256').update(fs.readFileSync(root+'/'+file)).digest('hex'),sha,file);
const selected=['medium-roll','medium-rolled','medium-fork','medium-action','large-dense','teams-2v2','survival-eliminated'];
function random(){let a=4513;return()=>{a=(Math.imul(a,1664525)+1013904223)>>>0;return a/4294967296;};}
const checks=[];
for(const scene of scenes.filter(s=>selected.includes(s.id)))for(const level of D.AI_LEVELS){
 const before=structuredClone(scene.game),after=structuredClone(before);
 after.players.forEach(p=>{if(p.kind==='ai')p.avatar=A.botAvatar(p.id);});
 const a=AI.decide(before,{level,random:random()}),b=AI.decide(after,{level,random:random()});
 assert.deepEqual(a,b,scene.id+' '+level);checks.push({scene:scene.id,level,action:a.type});
}
const report={passed:true,ruleFilesByteIdentical:true,ruleHashes:old,checks,scope:'Same state and independent fixed policy-random stream; avatar-only changes. Not a new strength benchmark.'};
fs.writeFileSync(root+'/docs/design/U09/policy-parity.json',JSON.stringify(report,null,2)+'\n');console.log('Unchanged original rule files; '+checks.length+' same policy decisions after botanical avatar changes.');
