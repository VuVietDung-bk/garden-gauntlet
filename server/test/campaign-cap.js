// The real scheduler's bounded-action guard must interrupt certification, not
// turn a synthetic timeout into a win or silently replace the stage boss.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai');
const Rooms=require('../rooms'),{Db}=require('../db'),{loadCampaign}=require('../campaign-loader');
async function main(){
 const db=new Db(':memory:');await db.init();const campaign=await loadCampaign(),u=await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Cap check'}),frames=[];
 const ws={connId:1,userId:u.id,userName:u.displayName,readyState:1,send(m){frames.push(JSON.parse(m));}},rm=new Rooms({D,E,AI,db,campaign,aiDelay:1});
 const schedule=rm.scheduleAi;rm.scheduleAi=()=>{};await rm.createCampaign(ws,{stageId:'campaign-baby',challengeIds:campaign.catalog.getStage('campaign-baby').challenges.map(c=>c.id),runType:'solo'});const room=rm.roomOf(ws);
 rm.intent(ws,{a:'endTurn'});assert.equal(room.game.current,1);const before=JSON.stringify(room.game);
 // Scheduler metadata fixture only: the actual game and initial modifiers are
 // untouched. The next callback executes the normal cap path.
 room.aiTurn=room.game.turn;room.aiActs=40;schedule.call(rm,room);
 for(let i=0;i<1000&&!room.campaign.receipt;i++)await new Promise(r=>setTimeout(r,2));
 assert.equal(room.campaign.receipt.outcome,'interrupted');assert.equal(room.campaign.receipt.earned,0);assert.equal(room.campaign.terminal.reason,'turn-cap');assert.equal(JSON.stringify(room.game),before);
 assert.equal((await db.getCampaignOverview(u.id)).progress.length,0);assert.equal((await db.listUnlockedBots(u.id)).length,0);
 rm.exportMatch(ws);assert.equal(frames.at(-1).data.metadata.campaignResult.earned,0);assert.equal(frames.at(-1).data.metadata.campaignResult.reason,'turn-cap');assert(frames.at(-1).data.complete);
 await rm.shutdown();console.log('CP11 CAP PASS: real 40-action scheduler guard interrupts, preserves the last legal state/replay and commits zero stars/unlocks.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
