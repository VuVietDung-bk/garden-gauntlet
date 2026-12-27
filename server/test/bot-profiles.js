// Profile metadata must not change the four shipped policies or RNG draws.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai');
const {randomStream}=require('../../scripts/ai-baseline/runtime');require('../maps-loader').loadMaps(D,require('../../shared/maps'));
const copy=x=>JSON.parse(JSON.stringify(x)),legacy=s=>{const n=copy(s);for(const p of n.players){delete p.profileId;delete p.profileVersion;}return n;};const results=[];
for(const mode of ['race','2v2','survival'])for(const level of D.AI_LEVELS){
 const size=mode==='2v2'?4:2;let a=E.runUpkeep(E.createGame('medium',Array.from({length:size},(_,i)=>({kind:'ai',aiLevel:i?'medium':level,name:'Seat '+i})),2,{seed:17189,gameMode:mode})),b=legacy(a),decisions=0,draws=0,steps=0;
 while(a.winner===null&&a.turn<=120&&steps++<10000){let na,nb;
  if(a.phase==='move'){na=E.advanceMove(a);nb=E.advanceMove(b);}else{
   const first=randomStream(steps*17001),second=randomStream(steps*17001);let n1=0,n2=0;
   const untouched=JSON.stringify(a),aa=AI.decide(a,{random:()=>{n1++;return first();}}),bb=AI.decide(b,{random:()=>{n2++;return second();}});assert.deepEqual(aa,bb,mode+'/'+level+'/'+a.turn+'/'+a.phase);assert.equal(n1,n2);assert.equal(JSON.stringify(a),untouched);na=AI.apply(a,aa);nb=AI.apply(b,bb);decisions++;draws+=n1;
  }
  assert.notEqual(na,a);assert.deepEqual(legacy(na),legacy(nb),mode+'/'+level+' resolved state/RNG');a=na;b=nb;
 }
 results.push({mode,level,decisions,draws,turns:a.turn,winner:a.winner,transitions:steps});
}
const file=path.join(__dirname,'evidence/bot-profile-parity.json');fs.writeFileSync(file,JSON.stringify({scope:'Explicit builtin profile versus legacy missing-profile dispatch, same public state and independent equal policy streams; capped 120-turn regression trials, not strength evidence',results},null,2)+'\n');console.log('BOT PROFILE PARITY PASS:',results.length,'mode/level groups,',results.reduce((n,r)=>n+r.decisions,0),'decisions; exact actions, draw counts, resolved state and native RNG.');
