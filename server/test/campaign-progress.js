const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const P=require('../../shared/campaign-progress');
const attempt=(n,runType='solo',extra={})=>({attemptId:'attempt-'+n,stageId:'stage',stageVersion:1,catalogVersion:1,runType,selectedChallengeIds:Array.from({length:n},(_,i)=>'c'+i),unlockBotId:null,...extra});
const win={outcome:'won',finishedAt:1000};
for(let solo=0;solo<=5;solo++)for(let coop=0;coop<=5;coop++){
  const d=P.display(solo,coop);assert.equal(d.blue,solo);assert.equal(d.gold,Math.max(0,coop-solo));assert.equal(d.blue+d.gold+d.empty,5);assert.equal(d.slots.length,5);
  for(let n=0;n<=4;n++)for(const runType of ['solo','coop'])for(const outcome of ['won','lost','abandoned','interrupted']){
    const old={...P.empty('stage'),soloBest:solo,coopBest:coop},saved=JSON.stringify(old);
    const merged=P.merge(old,attempt(n,runType),{...win,outcome});
    assert.equal(merged.match.earned,outcome==='won'?n+1:0);
    assert(merged.progress.soloBest>=solo&&merged.progress.coopBest>=coop);assert.equal(JSON.stringify(old),saved);
    assert.equal(merged.progress[runType==='solo'?'coopBest':'soloBest'],runType==='solo'?coop:solo);
  }
}
for(const [s,c,blue,gold,empty] of [[0,1,0,1,4],[1,0,1,0,4],[2,4,2,2,1],[3,4,3,1,1],[2,5,2,3,0],[4,2,4,0,1],[5,5,5,0,0]])assert.deepEqual(P.display(s,c),{blue,gold,empty,slots:Array.from({length:5},(_,i)=>i<blue?'blue':i<blue+gold?'gold':'empty')});
let progress;
for(let i=0;i<5;i++)progress=P.merge(progress,attempt(0),win).progress;
assert.equal(progress.soloBest,1,'five ordinary wins do not add up');
progress=P.merge(null,attempt(3,'coop'),win).progress;
for(let i=0;i<5;i++)progress=P.merge(progress,attempt(i),win).progress;
assert.deepEqual([progress.soloBest,progress.coopBest],[5,4]);
const first=P.merge(null,attempt(1,'solo',{selectedChallengeIds:['a']}),win).progress;
const tied=P.merge(first,attempt(1,'solo',{selectedChallengeIds:['b']}),win).progress;
assert.deepEqual(tied.soloRecord.challengeIds,['a'],'tied records retain one concrete winning set');
for(const mode of ['solo','coop'])for(const n of [0,1,2,3,4]){
 const merged=P.merge(null,attempt(n,mode,{unlockBotId:'special'}),win);
 assert.equal(merged.unlockBotId,mode==='solo'&&n===4?'special':null);
}
assert.equal(P.merge(null,attempt(4),win).unlockBotId,null,'builtin stages have no unlock');
const mixed=P.merge(first,attempt(3,'coop'),win);const summary=P.summary(mixed.progress,mixed.match);
assert.equal(summary.matchText,'This run: 4 gold stars');assert.equal(summary.recordText,'Record: 2 blue, 2 gold, 1 empty');
assert.throws(()=>P.display(6,0));assert.throws(()=>P.reward(attempt(1,'solo',{selectedChallengeIds:['a','a']}),win));
const context={};vm.runInNewContext(fs.readFileSync(require.resolve('../../shared/campaign-progress'),'utf8'),context);
for(let s=0;s<=5;s++)for(let c=0;c<=5;c++)assert.deepEqual(JSON.parse(JSON.stringify(context.GGCampaignProgress.display(s,c))),P.display(s,c));
console.log('CP03 PASS: 36 displays, 1440 outcome/record transitions, no accumulation/union, exact summaries, unlock scope, browser parity.');
