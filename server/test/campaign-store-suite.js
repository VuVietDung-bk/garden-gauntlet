const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {loadCampaign}=require('../campaign-loader');
const C=require('../../shared/campaign'),R=require('../campaign-records');
async function suite(db,other=db){
  const users=[];
  for(let i=0;i<3;i++)users.push(await db.createUser({email:randomUUID()+'@example.test',passHash:'test',salt:'test',displayName:'Human '+i}));
  const base=await loadCampaign(),raw=R.copy(base.catalog.source);raw.stages[0].unlockBotId='builtin-hard';
  const catalog=await C.loadCatalog(raw,{maps:base.catalog.mapSources,rules:base.catalog.rules});
  let time=Date.now();const ids=catalog.getStage('campaign-baby').challenges.map(c=>c.id);
  async function prepare(n=0,runType='solo',participants=[users[0]],stageId='campaign-baby'){
    const stage=catalog.getStage(stageId);
    const plan=await catalog.snapshot({attemptId:randomUUID(),createdAt:time++,stageId,challengeIds:stage.challenges.slice(0,n).map(c=>c.id),runType,participants:participants.map(u=>({userId:u.id})),seed:77});
    await db.createCampaignAttempt(plan);return plan;
  }
  const result=(plan,outcome='won')=>({outcome,winnerPlayerId:outcome==='won'?0:outcome==='lost'?1:null,finishedAt:time++});
  const complete=async(n,mode='solo',people=[users[0]],outcome='won',stageId)=>{const plan=await prepare(n,mode,people,stageId),terminal=result(plan,outcome);return {plan,terminal,receipt:await db.completeCampaignAttempt(plan.attemptId,terminal)};};
  assert.deepEqual(await db.getCampaignProgress(users[0].id),[]);
  assert.deepEqual(await db.listUnlockedBots(users[0].id),[]);
  const two=await complete(1);assert.equal(two.receipt.players[0].progress.soloBest,2);
  const coop=await complete(3,'coop',users);assert.equal(coop.receipt.players.length,3);
  assert.deepEqual(coop.receipt.players.map(p=>p.playerId),[0,2,3]);assert(coop.receipt.players.every(p=>p.earned===4&&p.color==='gold'));
  assert.deepEqual(coop.receipt.players[0].display,{blue:2,gold:2,empty:1,slots:['blue','blue','gold','gold','empty']});
  assert.equal(coop.receipt.players[0].summary.matchText,'This run: 4 gold stars');
  assert.deepEqual(await db.listUnlockedBots(users[0].id),[]);
  const retries=await Promise.all(Array.from({length:16},(_,i)=>(i%2?db:other).completeCampaignAttempt(coop.plan.attemptId,{...coop.terminal,finishedAt:time++})));
  retries.forEach(r=>assert.deepEqual(r,coop.receipt,'all retries return the first committed receipt'));
  assert.deepEqual(await db.completeCampaignAttempt(coop.plan.attemptId.toUpperCase()),coop.receipt);
  const own=await other.getCampaignAttemptForUser(coop.plan.attemptId,users[1].id);assert.equal(own.receipt.players.length,1);assert.equal(own.receipt.players[0].userId,users[1].id);
  assert.equal(await db.getCampaignAttemptForUser(coop.plan.attemptId,randomUUID()),null);
  own.receipt.players[0].earned=0;assert.equal((await db.getCampaignAttemptForUser(coop.plan.attemptId,users[1].id)).receipt.players[0].earned,4);
  await assert.rejects(db.queueCampaignResult(coop.plan.attemptId,result(coop.plan,'lost')),e=>e.code==='result_conflict');
  const goldFive=await complete(4,'coop',users);assert.equal(goldFive.receipt.earned,5);assert.deepEqual(await db.listUnlockedBots(users[0].id),[]);
  // Parallel distinct attempts updating the same account, and a lower replay.
  const plans=await Promise.all([prepare(2),prepare(4)]),terminals=plans.map(p=>result(p));
  await Promise.all(plans.map((p,i)=>(i?other:db).completeCampaignAttempt(p.attemptId,terminals[i])));
  await complete(0);
  const record=(await other.getCampaignProgress(users[0].id)).find(p=>p.stageId==='campaign-baby');
  assert.equal(record.soloBest,5);assert.equal(record.coopBest,5);assert.deepEqual(record.soloRecord.challengeIds,ids);assert.equal(record.soloRecord.attemptId,plans[1].attemptId);
  const unlocks=await db.listUnlockedBots(users[0].id);assert.equal(unlocks.length,1);assert.equal(unlocks[0].attemptId,plans[1].attemptId);
  const repeatFive=await complete(4);assert.equal(repeatFive.receipt.players[0].unlockBotId,null,'already owned bot is not a new unlock');assert.deepEqual(await db.listUnlockedBots(users[0].id),unlocks);
  assert.deepEqual(await other.getCampaignOverview(users[0].id),{progress:await db.getCampaignProgress(users[0].id),unlockedBots:unlocks});
  const sameSizePlan=await prepare(1,'solo',[users[1]]);
  const repinned=await catalog.snapshot({attemptId:sameSizePlan.attemptId,createdAt:sameSizePlan.createdAt,stageId:sameSizePlan.stageId,challengeIds:sameSizePlan.selectedChallengeIds,runType:'solo',participants:[{userId:users[1].id}],seed:78});
  await assert.rejects(db.createCampaignAttempt(repinned),e=>e.code==='attempt_conflict');
  await db.createCampaignAttempt(sameSizePlan); // same plan is idempotent
  await assert.rejects(db.completeCampaignAttempt(sameSizePlan.attemptId),e=>e.code==='result_not_pending');
  await assert.rejects(db.queueCampaignResult(sameSizePlan.attemptId,{...result(sameSizePlan),earned:5}),e=>e.code==='invalid_result');
  await assert.rejects(db.queueCampaignResult(sameSizePlan.attemptId,{...result(sameSizePlan),winnerPlayerId:1}),e=>e.code==='invalid_result');
  assert.throws(()=>R.resultForGame(sameSizePlan,{winner:null}),/not finished/);
  assert.equal(R.resultForGame(sameSizePlan,{winner:0},time++).outcome,'won');
  for(const outcome of ['lost','abandoned','interrupted']){
    const r=await complete(4,'solo',[users[1]],outcome);assert.equal(r.receipt.earned,0);assert.equal(r.receipt.players[0].progress.soloBest,0);
  }
  for(let i=0;i<5;i++)await complete(0,'solo',[users[1]],'won','campaign-easy');
  assert.equal((await db.getCampaignProgress(users[1].id)).find(p=>p.stageId==='campaign-easy').soloBest,1);
  await complete(4,'solo',[users[2]],'won','campaign-hard');assert.deepEqual(await db.listUnlockedBots(users[2].id),[],'four standard stages remain available without bonus bot');
  // Pending result belongs to the DB, independent of live-room/match retention.
  const pending=await prepare(2,'solo',[users[1]]),pendingResult=result(pending);
  await db.queueCampaignResult(pending.attemptId,pendingResult);
  await db.queueCampaignResult(pending.attemptId,(await db.getCampaignAttemptForUser(pending.attemptId,users[1].id)).result);
  assert.equal((await db.getCampaignAttemptForUser(pending.attemptId,users[1].id)).status,'result_pending');
  await db.saveRooms([]);await db.recoverCampaignResults();
  assert.equal((await db.getCampaignAttemptForUser(pending.attemptId,users[1].id)).receipt.earned,3);
  // The shipped specialist, rather than a fabricated builtin unlock. Mixed
  // blue/gold five is still locked; an actual solo four-challenge plan unlocks.
  await complete(1,'solo',[users[2]],'won','campaign-eris');
  const erisGold=await complete(4,'coop',[users[2],users[1]],'won','campaign-eris');
  assert.deepEqual(erisGold.receipt.players[0].display,{blue:2,gold:3,empty:0,slots:['blue','blue','gold','gold','gold']});
  assert(!(await db.listUnlockedBots(users[2].id)).some(b=>b.botId==='eris'));
  const erisBlue=await complete(4,'solo',[users[2]],'won','campaign-eris');
  assert.equal(erisBlue.plan.resolved.boss.profileId,'eris');assert.equal(erisBlue.receipt.players[0].unlockBotId,'eris');
  const erisUnlocks=await other.listUnlockedBots(users[2].id);assert.equal(erisUnlocks.filter(b=>b.botId==='eris').length,1);
  assert.deepEqual(await other.completeCampaignAttempt(erisBlue.plan.attemptId),erisBlue.receipt);
  await complete(0,'solo',[users[2]],'lost','campaign-eris');assert.deepEqual(await db.listUnlockedBots(users[2].id),erisUnlocks);
  assert(!(await other.listUnlockedBots(users[1].id)).some(b=>b.botId==='eris'),'account isolation');
  return {users,catalog,prepare,result,complete,plans,unlocks};
}
module.exports={suite};
