const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const C=require('../../shared/campaign'),Replay=require('../../shared/replay'),Export=require('../campaign-export');
const {loadCampaign}=require('../campaign-loader'),Records=require('../campaign-records');
async function main(){
 const service=await loadCampaign();let n=0;
 for(const stage of service.catalog.listStages())for(let mask=0;mask<16;mask++)for(const humans of [1,2,3]){
  const accounts=Array.from({length:humans},()=>randomUUID()),plan=await service.prepareAttempt({attemptId:randomUUID(),createdAt:100,stageId:stage.id,challengeIds:stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id),runType:humans===1?'solo':'coop',participants:accounts.map(userId=>({userId})),seed:19});
  const saved=JSON.stringify(plan),meta=Export.provenance(plan);
  assert.equal(meta.provenanceVersion,1);assert.equal(meta.stageVersion,stage.version);
  assert.deepEqual(meta.sideOverrides,stage.sideOverrides);assert.deepEqual(meta.resolvedSnapshot.settings,stage.settings);
  assert.deepEqual(meta.resolvedSnapshot.selectedChallenges,plan.resolved.selectedChallenges);
  assert.deepEqual(meta.roster.map(p=>[p.playerId,p.side]),plan.roster.map(p=>[p.playerId,p.side]));
  assert.equal(await C.hash(meta.catalogSnapshot),plan.identity.catalogHash);assert.equal(await C.hash(meta.resolvedSnapshot),plan.identity.resolvedHash);
  const restored=await C.loadCatalog(meta.catalogSnapshot,{maps:meta.mapSources,rules:meta.rulesSnapshot});assert.deepEqual(restored.resolve(meta.stageId,meta.challengeIds),meta.resolvedSnapshot);
  for(const outcome of ['won','lost','abandoned','interrupted']){
   const terminal={outcome,winnerPlayerId:outcome==='won'?plan.roster.at(-1).playerId===1?0:plan.roster.at(-1).playerId:outcome==='lost'?1:null,finishedAt:200,reason:null};
   const receipt=Records.award(plan,terminal,[],210).receipt,campaign={plan,terminal,receipt,saveStatus:'saved'},result=Export.result(campaign);
   assert.equal(result.receipt.committedAt,210);assert.equal(result.earned,outcome==='won'?meta.challengeIds.length+1:0);
   assert.equal(result.winningSide,outcome==='won'?'humans':outcome==='lost'?'boss':null);
   assert.deepEqual(result.receipt.players,receipt.players.map(p=>({playerId:p.playerId,earned:p.earned,color:p.color})));
   const json=JSON.stringify({meta,result,history:Export.history(campaign)});for(const id of accounts)assert(!json.includes(id));
   assert(!json.includes('soloBest')&&!json.includes('coopBest')&&!json.includes('previous'),'Another account record is not part of a shareable receipt');
   assert.equal(Export.result({...campaign,receipt:null,saveStatus:'error'}).receipt,null);
  }
  assert.equal(JSON.stringify(plan),saved);n++;
 }
 // Replay v1 remains additive: even a legacy recorder/extra metadata cannot
 // smuggle account/session fields through the shared export path.
 const s={turn:1,phase:'roll',winner:null,players:[{id:0}],current:0,log:[]},rec=Replay.create(s,{userId:'private-account',nested:{token:'private-token'}});
 rec.metadata.email='private-email';const data=Replay.exportMatch(rec,s,{secret:'private-secret'});assert.equal(data.schemaVersion,1);assert(!JSON.stringify(data).includes('private-'));
 const event={patches:[{op:'replace',path:'/winner',value:0}],logs:[],logLength:0};assert.equal(Replay.applyEvent(s,event).winner,0,'Existing v1 patch files still load');
 assert.deepEqual(Replay.action({type:'participation',playerId:3,petrified:true,userId:'private'}),{type:'participation',playerId:3,petrified:true});
 assert.deepEqual(Replay.action({type:'skipPetrifiedTurn',playerId:3}),{type:'skipPetrifiedTurn',playerId:3});
 console.log('CP10 EXPORT PASS:',n,'catalogue/mask/party projections × four outcomes; exact public hashes, real receipt, privacy and v1 compatibility.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
