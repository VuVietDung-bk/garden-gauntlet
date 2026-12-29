const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const Rules=require('../../shared/campaign-rules');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),C=require('../../shared/campaign');
const {Db}=require('../db'),Rooms=require('../rooms'),{loadCampaign}=require('../campaign-loader');
const copy=x=>JSON.parse(JSON.stringify(x)),wait=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 const db=new Db(':memory:');await db.init();const service=await loadCampaign();const users=[];
 for(let i=0;i<2;i++)users.push(await db.createUser({email:'restore'+i+'@example.test',passHash:'h',salt:'s',displayName:'Human '+i}));
 const request={stageId:'campaign-baby',challengeIds:[],runType:'solo'};
 let id=0;const socket=(user)=>({connId:++id,readyState:1,userId:user.id,userName:user.displayName,messages:[],send(m){this.messages.push(JSON.parse(m));}});
 const create=async()=>{const rm=new Rooms({D,E,AI,db,campaign:service});rm.drive=()=>{};const ws=socket(users[0]);await rm.createCampaign(ws,request);const room=rm.roomOf(ws);await rm.persistNow();return {rm,room,ws,data:copy(db.loadRooms()).find(r=>r.code===room.code)};};
 // Pending terminal snapshot survives a failed FIRST queue write, with no free
 // award. A new manager resumes the same winner and retries before any gameplay.
 const a=await create();a.room.game.winner=0;a.room.game.phase='gameover';const queue=db.queueCampaignResult.bind(db);db.queueCampaignResult=async()=>{throw Error('injected queue outage');};
 a.rm.maybeEnd(a.room);await a.room._campaignFinishPromise;assert.equal(a.room.campaign.saveStatus,'error');await a.rm.persistNow();const terminal=copy(db.loadRooms());db.queueCampaignResult=queue;
 assert.equal((await db.getCampaignAttemptForUser(a.room.campaign.plan.attemptId,users[0].id)).status,'playing');
 const recovered=new Rooms({D,E,AI,db,campaign:service});recovered.drive=()=>{};assert.equal(await recovered.restore(terminal),1);const r=recovered.rooms[a.room.code];assert.equal(r.campaign.receipt.earned,1);assert.equal(r.campaign.plan.attemptId,a.room.campaign.plan.attemptId);assert.deepEqual(r.game,a.room.game);
 // Failed initial snapshot cannot acknowledge an unresumable start or award.
 const bManager=new Rooms({D,E,AI,db,campaign:service});bManager.drive=()=>{};
 const b=socket(users[1]),save=db.saveRooms.bind(db);
 let failSnapshot, snapshotEntered;
 const entered=new Promise(resolve=>{snapshotEntered=resolve;});
 db.saveRooms=(...args)=>{
  if(!failSnapshot)return new Promise((_,reject)=>{failSnapshot=reject;snapshotEntered();});
  return save(...args);
 };
 const starting=bManager.createCampaign(b,request);
 await entered;
 const bRoom=bManager.roomOf(b);
 const returning=socket(users[1]),viewer=socket(users[0]);
 bManager.handle(returning,{t:'join_room',code:bRoom.code,resumeToken:bRoom.seats[0].resumeToken});
 bManager.handle(returning,{t:'intent',a:'roll'});
 bManager.handle(viewer,{t:'spectate',code:bRoom.code});
 assert.equal(returning.messages.at(-1).code,'campaign_paused');
 assert.equal(viewer.messages.at(-1).code,'not_watchable');
 assert.equal(bRoom.seq,0);
 assert(!returning.messages.some(m=>m.t==='state'||m.t==='room'));
 failSnapshot(Error('injected snapshot outage'));
 await assert.rejects(starting,/snapshot outage/);
 db.saveRooms=save;
 await bRoom._campaignFinishPromise;
 assert.equal(bRoom.campaign.receipt.outcome,'interrupted');assert.equal(bRoom.campaign.receipt.earned,0);
 assert(![...b.messages,...returning.messages,...viewer.messages].some(m=>m.t==='state'));
 // Corrupted live roster/config and incompatible rules stop this attempt, not
 // the rest of the server, preserving previous stars.
 for(const kind of ['config','roster','rules']){
  const x=await create(),data=x.data;const modified=copy(data);
  if(kind==='config')modified.game.config.startGold=999;
  if(kind==='roster')modified.seats[0].userId=users[1].id;
  const incompatible=kind==='rules'?{...service,restoreAttempt:()=>Promise.reject(Object.assign(Error('unavailable old rules'),{code:'incompatible_rules'}))}:service;
  const rm=new Rooms({D,E,AI,db,campaign:incompatible});rm.drive=()=>{};assert.equal(await rm.restore([modified]),0);
  const result=await db.getCampaignAttemptForUser(data.campaign.plan.attemptId,users[0].id);assert.equal(result.receipt.outcome,'interrupted');assert.equal(result.receipt.earned,0);assert.equal((await db.getCampaignProgress(users[0].id))[0].soloBest,1);
  await x.rm.shutdown();await rm.shutdown();
 }
 // A two-human co-op restore uses the same initialization as live starts.
 // Preserve owned clocks; restore waits for only one account to return.
 const stage=service.catalog.getStage('campaign-baby');
 const plan=await service.catalog.snapshot({attemptId:randomUUID(),createdAt:Date.now(),stageId:stage.id,challengeIds:[],runType:'coop',participants:users.map(u=>({userId:u.id})),seed:712});
 await db.createCampaignAttempt(plan);const fixture=new Rooms({D,E,AI,db,campaign:service}),seats=fixture.makeSeats();
 Object.assign(seats[0],{kind:'human',userId:users[0].id,playerId:0,resumeToken:'first'});Object.assign(seats[1],{kind:'ai',aiLevel:'baby',playerId:1});Object.assign(seats[2],{kind:'human',userId:users[1].id,playerId:2,resumeToken:'second'});
 const game=E.runUpkeep(Rules.initialize(E.createGame(plan.resolved.mapId,seats.slice(0,3).map(s=>({...s})),stage.settings.targetLaps,{...stage.settings,seed:plan.seed},plan.mapSnapshot),plan));game.campaign.ownedUpkeepTicks={0:9,1:8,2:7};
 const data={code:'COOP1',status:'playing',mapId:stage.mapId,config:copy(stage.settings),targetLaps:stage.settings.targetLaps,aiLevelVersion:D.AI_LEVEL_VERSION,game,seed:plan.seed,seats,createdAt:plan.createdAt,seq:77,actionLog:[],
   campaign:{plan:copy(plan),saveStatus:'playing',terminal:null,receipt:null,petrified:{0:false,2:true},ownedUpkeepTicks:{0:9,1:8,2:7}}};
 const coopService={...service,runtime:{...service.runtime,coop:true}};const coop=new Rooms({D,E,AI,db,campaign:coopService});let drives=0;coop.drive=()=>drives++;
 assert.equal(await coop.restore([data]),1);const restored=coop.rooms.COOP1;assert(restored.campaign.offlineDeadline-Date.now()>599000);assert.deepEqual(restored.campaign.ownedUpkeepTicks,{0:9,1:8,2:7});assert.deepEqual(restored.campaign.petrified,{0:true,2:true});assert.deepEqual(restored.game,E.setParticipation(E.setParticipation(game,0,true),2,true));
 const second=socket(users[1]);coop.handle(second,{t:'join_room',code:'COOP1',resumeToken:'second'});assert.equal(restored.seats[0].connId,null);assert.equal(restored.campaign.petrified[0],true);assert.equal(restored.campaign.petrified[2],false);assert.equal(restored.reapTimer,null);assert.equal(drives,1);assert.deepEqual(restored.game,E.setParticipation(E.setParticipation(E.setParticipation(game,0,true),2,true),2,false));
 await coop.finishCampaign(restored,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'fixture-end'});
 // An IO-only release accepts the exact deployed prior fingerprint, preserving
 // the old replay and pinned rules. A tampered fingerprint still fails closed.
 const {previous,supported}=require('../campaign-rule-compatibility.json');
 for(const identity of [previous,...supported]){
  const deployed=await loadCampaign({rules:identity});
  const oldManager=new Rooms({D,E,AI,db,campaign:deployed});oldManager.drive=()=>{};
  const oldPlayer=socket(users[0]);await oldManager.createCampaign(oldPlayer,request);await oldManager.persistNow();
  const oldRoom=oldManager.roomOf(oldPlayer),oldData=copy(db.loadRooms());
  const upgraded=new Rooms({D,E,AI,db,campaign:service});upgraded.drive=()=>{};
  assert.equal(await upgraded.restore(oldData),1);
  assert.deepEqual(upgraded.rooms[oldRoom.code].game,oldRoom.game);
  assert.equal(upgraded.rooms[oldRoom.code].campaign.plan.rulesSnapshot.id,identity.id);
  const damaged=copy(oldRoom.campaign.plan);damaged.rulesSnapshot.files['shared/engine.js']='0'.repeat(64);
  await assert.rejects(service.restoreAttempt(damaged),/snapshot content differs/);
  const lobbyManager=new Rooms({D,E,AI,db,campaign:deployed});lobbyManager.drive=()=>{};
  const lobbyOwner=socket(users[1]);await lobbyManager.createCampaign(lobbyOwner,{...request,runType:'coop'});await lobbyManager.persistNow();
  const lobbyData=copy(db.loadRooms());const upgradedLobby=new Rooms({D,E,AI,db,campaign:service});
  assert.equal(await upgradedLobby.restore(lobbyData),1);
  assert.equal(upgradedLobby.rooms[lobbyData[0].code].campaign.lobby.rules.id,identity.id);
  for(const manager of [oldManager,upgraded,lobbyManager,upgradedLobby])await manager.shutdown();
 }
 // Solo restore timeout marks abandoned through the durable reward boundary.
 const t=await create(),timeout=new Rooms({D,E,AI,db,campaign:service});timeout.drive=()=>{};await timeout.restore([t.data]);const timerRoom=timeout.rooms[t.room.code];clearTimeout(timerRoom.reapTimer);timerRoom.reapTimer=null;timerRoom.campaign.offlineDeadline=null;timeout.scheduleCampaignReap(timerRoom,5);
 for(let i=0;i<100&&!timerRoom.campaign.receipt;i++)await wait(5);assert.equal(timerRoom.campaign.receipt.outcome,'abandoned');assert.equal(timerRoom.campaign.receipt.earned,0);
 for(const rm of [a.rm,recovered,bManager,coop,fixture,t.rm,timeout])await rm.shutdown();
 console.log('CP05 RESTORE PASS: first queue/snapshot failure, durable winning retry, no initialization twice, invalid config/roster/rules interrupted, 600s restore/solo timeout, co-op stone/tick context + one-human resume fixture; exact historical game and lobby fingerprints restored.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
