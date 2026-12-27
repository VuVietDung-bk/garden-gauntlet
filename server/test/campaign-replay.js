// Clean recorder coverage: no direct game mutation and no near-win fixture.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Replay=require('../../shared/replay');
const Rooms=require('../rooms'),{Db}=require('../db'),{loadCampaign}=require('../campaign-loader');
const copy=x=>JSON.parse(JSON.stringify(x)),pause=ms=>new Promise(r=>setTimeout(r,ms));let seq=0;
const socket=u=>({connId:++seq,userId:u.id,userName:u.displayName,readyState:1,messages:[],send(m){this.messages.push(JSON.parse(m));}});
async function main(){
 const db=new Db(':memory:');await db.init();const campaign=await loadCampaign(),users=[];
 for(let i=0;i<4;i++)users.push(await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Runner '+i}));
 const rm=new Rooms({D,E,AI,db,campaign,stepDelay:1});rm.scheduleAi=()=>{};const [a,b,c,watcher]=users.map(socket),ids=campaign.catalog.getStage('campaign-baby').challenges.map(c=>c.id);
 await rm.createCampaign(a,{stageId:'campaign-baby',challengeIds:ids,runType:'coop'});let room=rm.roomOf(a);for(const s of [b,c])rm.handle(s,{t:'join_room',code:room.code});
 for(const s of [a,b,c]){rm.handle(s,{t:'campaign_ready',ready:true,revision:room.campaign.lobby.revision});while(s._campaignBusy)await pause(1);}
 rm.handle(a,{t:'campaign_start',revision:room.campaign.lobby.revision});while(a._campaignBusy)await pause(1);room=rm.roomOf(a);
 rm.leave(c);rm.intent(a,{a:'roll'});rm.intent(a,{a:'move'});assert.equal(room.game.phase,'move');rm.onClose(a);assert.equal(room.game.current,1);assert.equal(room.game.pending,null);assert(room.game.players[0].petrified&&room.game.players[3].petrified);
 await rm.persistNow();const saved=copy(db.loadRooms()),restored=new Rooms({D,E,AI,db,campaign,stepDelay:1});restored.scheduleAi=()=>{};assert.equal(await restored.restore(saved),1);const active=restored.rooms[room.code],back=socket(users[1]);
 const before=copy(active.game.players[2]);restored.handle(back,{t:'join_room',code:active.code});assert(!active.game.players[2].petrified);for(const field of ['gold','hp','items','effects','tile'])assert.deepEqual(active.game.players[2][field],before[field]);
 // Move the real boss to its next turn boundary through legal AI actions.
 for(let i=0;i<100&&active.game.current===1;i++){
  const g=active.game,a=g.phase==='move'?{type:'advanceMove'}:AI.decide(g,{random:()=>.37});
  restored.campaignTransition(active,a,s=>a.type==='advanceMove'?E.advanceMove(s):AI.apply(s,a));
 }
 assert.equal(active.game.current,2);restored.intent(back,{a:'roll'});restored.intent(back,{a:'move'});
 for(let i=0;i<1000&&['move','fork'].includes(active.game.phase);i++){if(active.game.phase==='fork')restored.intent(back,{a:'advance',tile:active.game.pending.forkOptions[0]});await pause(1);}
 assert.equal(active.game.phase,'action');restored.intent(back,{a:'endTurn'});assert.equal(active.game.current,1);
 const returning=socket(users[0]);restored.handle(returning,{t:'join_room',code:active.code});
 restored.handle(watcher,{t:'spectate',code:active.code});assert.equal(watcher.spectateCode,active.code);
 await restored.finishCampaign(active,{outcome:'interrupted',winnerPlayerId:null,finishedAt:Date.now(),reason:'test-turn-limit'});
 // A persisted recorder from before CP10 has only the minimal campaign tag.
 // Export must rehydrate public provenance without rewriting its game/events.
 active.replay.metadata.campaign={attemptId:active.campaign.plan.attemptId,stageId:active.campaign.plan.stageId};
 restored.handle(watcher,{t:'export_match'});const data=watcher.messages.at(-1).data;assert(data&&data.complete,JSON.stringify(watcher.messages.at(-1)));assert.equal(data.metadata.campaignResult.earned,0);assert(data.metadata.campaignResult.receipt);
 assert.deepEqual(data.metadata.campaign.resolvedSnapshot,active.campaign.plan.resolved);assert.equal(data.metadata.campaign.provenanceVersion,1);
 let g=data.initialState;for(const event of data.events)g=Replay.applyEvent(g,event);assert.deepEqual(g,data.finalState);assert(!data.events.some(e=>e.controller==='synchronization'));
 assert(data.events.some(e=>e.action?.type==='participation'&&e.action.playerId===0&&e.action.petrified));assert(data.events.some(e=>e.action?.type==='participation'&&e.action.playerId===0&&!e.action.petrified));
 for(const id of [0,3])assert(data.events.some(e=>e.action?.type==='skipPetrifiedTurn'&&e.action.playerId===id));
 for(const u of users)assert(!JSON.stringify(data).includes(u.id));assert(!JSON.stringify(data).includes('resumeToken'));
 assert.equal((await db.getCampaignOverview(users[1].id)).progress.length,0,'A capped/interrupted game cannot award stars');
 await restored.shutdown();await rm.shutdown();console.log('CP10 REPLAY PASS: pending move disconnect, Leave, stone ticks, host migration, process snapshot/restore, one human resume, rejoin, spectator export, zero-award terminal and exact complete v1 replay.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
