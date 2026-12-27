// Specialist identity/ownership and the shipped stage through real room hooks.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Db}=require('../db'),Rooms=require('../rooms'),{loadCampaign}=require('../campaign-loader');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Replay=require('../../shared/replay');
require('../maps-loader').loadMaps(D,require('../../shared/maps'));
const copy=x=>JSON.parse(JSON.stringify(x));let connection=0;
const socket=u=>({connId:++connection,userId:u.id,userName:u.displayName,readyState:1,messages:[],send(raw){this.messages.push(JSON.parse(raw));}});
async function settle(ws){for(let i=0;i<1000&&(ws._campaignBusy||ws._profileBusy);i++)await new Promise(r=>setTimeout(r,2));assert(!ws._campaignBusy&&!ws._profileBusy);}
async function suite(db){
 const service=await loadCampaign(),users=[];for(let i=0;i<3;i++)users.push(await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Eris player '+i}));
 const managers=[],make=()=>{const rm=new Rooms({D,E,AI,db,campaign:service,stepDelay:1,aiDelay:1});rm.drive=()=>{};managers.push(rm);return rm;};
 const rm=make(),host=socket(users[0]),guest=socket(users[1]),outsider=socket(users[2]);
 async function request(manager,ws,message){const n=ws.messages.length;manager.handle(ws,message);await settle(ws);return ws.messages.slice(n);}
 async function awardPrereqs(user){for(const stage of service.catalog.listStages().slice(0,4)){const plan=await service.prepareAttempt({attemptId:randomUUID(),createdAt:Date.now(),stageId:stage.id,challengeIds:[],runType:'solo',participants:[{userId:user.id}],seed:13});await db.createCampaignAttempt(plan);await db.completeCampaignAttempt(plan.attemptId,{outcome:'won',winnerPlayerId:0,finishedAt:Date.now()});}}
 async function finish(manager,room,ws){
  // Explicit terminal-position fixture recorded as such; award still goes
  // through public intent, engine movement, maybeEnd and the DB transaction.
  const next=copy(room.game),p=next.players[manager.seatOf(ws,room).playerId];next.current=p.id;next.phase='rolled';next.dice=1;next.pending=null;p.tile=next.map.tiles.find(t=>t.out.includes(next.map.start)).id;p.laps=next.targetLaps-1;p.cpVisited=Object.fromEntries(next.map.checkpoints.map(id=>[id,true]));p.effects=[];
  manager.recordReplay(room,room.game,{state:next,logs:[],combat:[]},{source:'test-fixture',action:{type:'test-final-position'}});room.game=next;
  manager.intent(ws,{a:'move'});manager.pumpMovement(room);
  for(let i=0;i<1000&&!room.campaign.receipt;i++)await new Promise(r=>setTimeout(r,3));assert(room.campaign.receipt);return room.campaign.receipt;
 }
 try{
  rm.createRoom(host,{mapId:'medium'});let room=rm.roomOf(host);host._unlockedBots=['eris'];
  const choose={t:'lobby_set',targetSlot:1,seatKind:'ai',aiLevelVersion:2,clientAiLevelVersion:2,slot:{aiLevel:'hard',profileId:'eris',profileVersion:1}};
  assert((await request(rm,host,choose)).some(m=>m.code==='bot_locked'),'forged client cache cannot unlock');assert.notEqual(room.seats[1].profileId,'eris');rm.leave(host);
  await assert.rejects(rm.createCampaign(outsider,{stageId:'campaign-eris',challengeIds:[],runType:'solo'}),e=>e.code==='stage_locked');
  await awardPrereqs(users[0]);const challenges=service.catalog.getStage('campaign-eris').challenges.map(c=>c.id);
  await rm.createCampaign(host,{stageId:'campaign-eris',challengeIds:challenges.slice(0,1),runType:'solo'});room=rm.roomOf(host);assert.equal(room.mapId,'eris-map');assert.equal(room.targetLaps,2);assert.equal(room.seats[1].avatar,'profile:eris');assert.equal(room.game.players[1].profileId,'eris');assert.equal(room.game.players[1].tile,room.game.map.checkpoints[0]);
  await finish(rm,room,host);assert.equal(room.campaign.receipt.earned,2);rm.leave(host);
  await rm.createCampaign(host,{stageId:'campaign-eris',challengeIds:challenges,runType:'coop'});room=rm.roomOf(host);rm.joinRoom(guest,{code:room.code});
  for(const ws of [host,guest])await request(rm,ws,{t:'campaign_ready',ready:true,revision:room.campaign.lobby.revision});await request(rm,host,{t:'campaign_start',revision:room.campaign.lobby.revision});room=rm.roomOf(host);
  assert.equal(room.game.players[1].items.antidote,20);assert.equal(room.game.players[1].items.mine,1);assert.equal(E.fortressCost(room.game,1,'chomper'),300);
  const gold=await finish(rm,room,guest);assert.equal(gold.earned,5);assert.deepEqual(gold.players[0].display.slots,['blue','blue','gold','gold','gold']);assert(!(await db.listUnlockedBots(users[0].id)).some(b=>b.botId==='eris'));assert(!(await db.listUnlockedBots(users[1].id)).some(b=>b.botId==='eris'));rm.leave(guest);rm.leave(host);
  await rm.createCampaign(host,{stageId:'campaign-eris',challengeIds:challenges,runType:'solo'});room=rm.roomOf(host);
  const planned=copy(room.game);planned.players[1].aiEris={version:1,goal:'formation/shop',pendingBuild:{plotId:room.game.map.plots[0].id,facing:'E'},combo:{phase:'mine-next',cell:{x:1,y:2}}};
  rm.recordReplay(room,room.game,{state:planned,logs:[],combat:[]},{source:'test-fixture',action:{type:'test-plan-memory'}});room.game=planned;await rm.persistNow();const snapshot=copy(db.loadRooms().find(r=>r.code===room.code)),saved=copy(room.game);rm.onClose(host);await rm.persistNow();const restored=make();assert.equal(await restored.restore([snapshot]),1);const resumed=restored.rooms[room.code];assert.deepEqual(resumed.game,saved);const back=socket(users[0]);restored.joinRoom(back,{code:room.code});assert.deepEqual(resumed.game.players[1].aiEris,saved.players[1].aiEris);
  const statA={},statB={};assert.deepEqual(AI.decide({...saved,current:1,phase:'action'},{stats:statA}),AI.decide({...resumed.game,current:1,phase:'action'},{stats:statB}));
  const blue=await finish(restored,resumed,back);assert.equal(blue.players[0].unlockBotId,'eris');const owned=await db.listUnlockedBots(users[0].id);assert.equal(owned.filter(b=>b.botId==='eris').length,1);assert.deepEqual(await db.completeCampaignAttempt(blue.attemptId),blue);
  let history=[];for(let i=0;i<100;i++){history=await db.listMatchesForUser(users[0].id,50);if(history.some(m=>m.roomCode===resumed.code))break;await new Promise(r=>setTimeout(r,2));}const historic=history.find(m=>m.roomCode===resumed.code);assert.equal(historic.mapName,"Eris's map");assert.equal(historic.campaign.stageId,'campaign-eris');assert.equal(historic.campaign.stageVersion,1);assert.equal(historic.campaign.earned,5);assert.equal(historic.campaign.boss.profileId,'eris');assert(!('catalogSnapshot' in historic.campaign));assert(!('receipt' in historic.campaign));assert(historic.players.some(p=>p.profileId==='eris'&&p.profileVersion===1));
  const exported=Replay.exportMatch(resumed.replay,resumed.game);assert(exported.complete);assert.equal(exported.initialState.players[1].profileId,'eris');let reconstructed=exported.initialState;for(const event of exported.events)reconstructed=Replay.applyEvent(reconstructed,event);assert.deepEqual(reconstructed,exported.finalState);for(const u of users)assert(!JSON.stringify(exported).includes(u.id));restored.leave(back);rm.destroyRoom(room);
  rm.createRoom(host,{mapId:'medium'});room=rm.roomOf(host);rm.hardEnabled=false;
  assert(!(await request(rm,host,choose)).some(m=>m.t==='error'),'Eris availability is independent of the Hard switch');assert.equal(room.seats[1].profileId,'eris');assert.equal(room.seats[1].profileVersion,1);
  await request(rm,host,{...choose,slot:{...choose.slot,aiLevel:'medium'}});assert.equal(host.messages.at(-1).code,'profile_mismatch');
  rm.joinRoom(guest,{code:room.code});const denied=await request(rm,guest,{...choose,targetSlot:3});assert(denied.some(m=>m.code==='not_host'));
  rm.lobbyConfig(host,{config:{gameMode:'survival'}});for(const ws of [host,guest])rm.lobbySet(ws,{slot:{ready:true}});assert.equal(room.seats[1].profileId,'eris');assert((await request(rm,host,{t:'start'})).some(m=>m.code==='profile_mode'));
  rm.lobbyConfig(host,{config:{gameMode:'race'}});rm.reorder(host,{fromSlot:1,toSlot:3});assert.equal(room.seats[3].profileId,'eris');assert.equal(room.seats[3].avatar,'profile:eris');
  rm.leave(host);assert.equal(room.hostConnId,guest.connId);assert((await request(rm,guest,{t:'start'})).some(m=>m.code==='bot_locked'),'inherited lobby rechecks new host');
  rm.leave(guest);rm.createRoom(host,{mapId:'medium'});room=rm.roomOf(host);await request(rm,host,choose);rm.lobbySet(host,{slot:{ready:true}});await request(rm,host,{t:'start'});assert.equal(room.status,'playing');assert.equal(room.game.players[1].profileId,'eris');assert.equal(E.fortressCost(room.game,1,'chomper'),350,'unlocked profile does not inherit Campaign buffs');
  await rm.persistNow();const ordinary=copy(db.loadRooms().find(r=>r.code===room.code));rm.onClose(host);const again=make();assert.equal(await again.restore([ordinary]),1);assert.equal(again.rooms[room.code].game.players[1].profileId,'eris');assert.equal(again.rooms[room.code].seats[1].avatar,'profile:eris');
  // A disabled ordinary Eris may skip, but must not dispatch Medium/Hard or
  // merge its counters with Hard. Campaign instead interrupts for zero stars.
  const normal=again.rooms[room.code],rejoin=socket(users[0]);again.joinRoom(rejoin,{code:normal.code});normal.game={...normal.game,current:1,phase:'action'};again.erisEnabled=false;const seq=normal.seq;again.scheduleAi(normal);for(let i=0;i<500&&normal.seq===seq;i++)await new Promise(r=>setTimeout(r,2));assert(normal.seq>seq);assert.equal(normal.replay.events.at(-1).reason,'eris-disabled');assert.equal(normal.replay.events.at(-1).profileId,'eris');assert.equal(again.aiReport().metrics['race:eris'].fallback,1);
  const versionManager=make(),versionSocket=socket(users[0]);await versionManager.createCampaign(versionSocket,{stageId:'campaign-eris',challengeIds:challenges,runType:'solo'});const incompatible=versionManager.roomOf(versionSocket);await versionManager.persistNow();const invalid=copy(db.loadRooms().find(r=>r.code===incompatible.code));versionManager.onClose(versionSocket);invalid.game.players[1].profileVersion=99;const reject=make();assert.equal(await reject.restore([invalid]),0);const receipt=(await db.getCampaignAttemptForUser(incompatible.campaign.plan.attemptId,users[0].id)).receipt;assert.equal(receipt.outcome,'interrupted');assert.equal(receipt.earned,0);assert.equal((await db.listUnlockedBots(users[0].id)).filter(b=>b.botId==='eris').length,1);
  console.log('ERIS ROOMS PASS: map/2 laps, four modifiers, real engine award, mixed/gold locked, solo unlock/retry, exact replay, restore plans, fresh host ownership, Hard flag independence, mode gate, reorder and normal unbuffed profile.');
 }finally{for(const manager of managers)await manager.shutdown();}
}
if(require.main===module){const db=new Db(':memory:');db.init().then(()=>suite(db)).catch(e=>{console.error(e);process.exitCode=1;});}
module.exports={suite};
