const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),C=require('../../shared/campaign');
const {Db}=require('../db'),Rooms=require('../rooms'),{loadCampaign}=require('../campaign-loader');
require('../maps-loader').loadMaps(D,require('../../shared/maps'));
const copy=x=>JSON.parse(JSON.stringify(x)),delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){for(let i=0;i<500;i++){if(fn())return;await delay(4);}throw Error('Timeout: '+label);}
let connection=0;
const socket=user=>({connId:++connection,readyState:1,userId:user?.id,userName:user?.displayName,messages:[],send(raw){this.messages.push(JSON.parse(raw));}});
async function grant(db,catalog,user,stageId){const p=await catalog.snapshot({attemptId:randomUUID(),createdAt:Date.now(),stageId,challengeIds:[],runType:'solo',participants:[{userId:user.id}],seed:9});await db.createCampaignAttempt(p);await db.completeCampaignAttempt(p.attemptId,{outcome:'won',winnerPlayerId:0,finishedAt:Date.now()});}
async function main(){
 const db=new Db(':memory:');await db.init();const service=await loadCampaign();
 const user=await db.createUser({email:'campaign-rooms@example.test',passHash:'h',salt:'s',displayName:'Owner'}),other=await db.createUser({email:'other@example.test',passHash:'h',salt:'s',displayName:'Other'});
 const rm=new Rooms({D,E,AI,db,campaign:service,aiDelay:1,stepDelay:1});rm.drive=()=>{};
 const ws=socket(user),request={stageId:'campaign-baby',challengeIds:[],runType:'solo'};
 async function rejected(message,code,who=ws){const before=who.messages.length;rm.handle(who,message);await until(()=>!who._campaignBusy,'request');assert(who.messages.slice(before).some(m=>m.t==='error'&&m.code===code),JSON.stringify(who.messages.slice(before)));}
 await rejected({t:'create_campaign',...request},'unauthorized',socket());
 await rejected({t:'create_campaign',...request,config:{targetLaps:1}},'bad_campaign_request');
 await rejected({t:'create_campaign',...request,seed:0},'bad_campaign_request');
 for(const field of ['earnedStars','soloBest','coopBest','unlockBotId','outcome','winnerPlayerId','participants','profileId'])await rejected({t:'create_campaign',...request,[field]:5},'bad_campaign_request');
 await rejected({t:'create_campaign',...request,challengeIds:['unknown-challenge']},'invalid_campaign');
 await rejected({t:'create_campaign',...request,runType:'coop',stageId:'campaign-easy'},'stage_locked');
 await rejected({t:'create_campaign',...request,stageId:'campaign-easy'},'stage_locked');
 const registry=copy(D.MAPS),firstGold=D.CONFIG.startGold;
 await rm.createCampaign(ws,request);const room=rm.roomOf(ws),plan=copy(room.campaign.plan);
 assert.deepEqual(room.game.players.map(p=>[p.id,p.kind,p.aiLevel,p.gold,p.hp]),[[0,'human','medium',55,300],[1,'ai','baby',50,300]]);
 assert.equal(room.targetLaps,5);assert.equal(room.mapId,'tiny');assert.equal(plan.roster[0].userId,user.id);assert.equal(room.aiTakeover,false);assert.deepEqual(copy(D.MAPS),registry);assert.equal(D.CONFIG.startGold,firstGold);
 for(const t of ['start','lobby_config','lobby_set','reorder','kick']){rm.handle(ws,{t,config:{targetLaps:1},fromSlot:0,toSlot:1});assert.equal(ws.messages.at(-1).code,'campaign_fixed');}
 const attacker=socket(other);rm.handle(attacker,{t:'join_room',code:room.code,resumeToken:room.seats[0].resumeToken});assert.equal(attacker.messages.at(-1).code,'campaign_seat_owned');
 const same=socket(user);rm.handle(same,{t:'join_room',code:room.code,resumeToken:'wrong'});assert.equal(same.messages.at(-1).code,'cannot_resume');
 await assert.rejects(rm.createCampaign(socket(user),request),e=>e.code==='campaign_active');
 // Store an exact mid-action state, inventory, turn memory and future co-op tick metadata.
 room.game=E.rollDice(room.game);room.game=E.commitMove(room.game);room.game.players[0].gold=321;room.game.players[0].items.rocket=2;
 room.game.players[1].aiEasy={turn:17,phase:'economy'};room.game.campaign.ownedUpkeepTicks={0:17,1:16};rm.touch(room);
 const frozen=copy(room.game),seq=room.seq,attemptId=plan.attemptId;
 rm.onClose(ws);await delay(12);assert.deepEqual(room.game,frozen,'no takeover, movement or RNG during disconnect');assert(room.campaign.offlineDeadline-Date.now()>119000);
 rm.handle(same,{t:'join_room',code:room.code,resumeToken:room.seats[0].resumeToken});assert.deepEqual(room.game,frozen);assert.equal(room.seq,seq);assert.equal(room.campaign.plan.attemptId,attemptId);
 assert.equal(same.messages.filter(m=>m.t==='state').at(-1).game.players[0].items.rocket,2);
 // A graceful snapshot/restore uses pinned settings, even if today's stage disappears.
 await rm.persistNow();const snapshot=copy(db.loadRooms());
 const raw=copy(service.catalog.source);raw.catalogVersion++;raw.stages=[raw.stages[0]];raw.stages[0].id='replacement';raw.stages[0].settings.startGold=999;raw.stages[0].settings.targetLaps=1;
 const edited=await C.loadCatalog(raw,{maps:service.catalog.mapSources,rules:service.catalog.rules});
 const service2={...service,catalog:edited};
 const restored=new Rooms({D,E,AI,db,campaign:service2});restored.drive=()=>{};assert.equal(await restored.restore(snapshot),1);
 const resumed=restored.rooms[room.code];assert.deepEqual(resumed.game,frozen);assert.deepEqual(resumed.campaign.ownedUpkeepTicks,{0:17,1:16});assert(resumed.campaign.offlineDeadline-Date.now()>599000);assert.equal(resumed.seats[0].userId,user.id);
 const back=socket(user);restored.handle(back,{t:'join_room',code:resumed.code});assert.deepEqual(resumed.game,frozen);assert.equal(resumed.campaign.plan.attemptId,attemptId);
 await restored.finishCampaign(resumed,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test-end'});
 const originalReceipt=copy(resumed.campaign.receipt);await restored.finishCampaign(resumed);assert.deepEqual(resumed.campaign.receipt,originalReceipt);assert.equal(originalReceipt.earned,0);
 restored.handle(back,{t:'campaign_restart'});await until(()=>!back._campaignBusy,'restart');const retry=restored.roomOf(back);
 assert.notEqual(retry.campaign.plan.attemptId,attemptId);assert.equal(retry.game.players[0].gold,55);assert.equal(retry.targetLaps,5);assert.equal(retry.campaign.plan.stageId,'campaign-baby');
 assert.notEqual(retry.seed,plan.seed);await restored.finishCampaign(retry,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test'});
 // All four bosses use the existing dispatcher and pinned JSON map/lap values.
 await rm.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test-end'});rm.destroyRoom(room);for(const stage of service.catalog.listStages())await grant(db,service.catalog,user,stage.id);
 const expected=[['baby','tiny',5],['easy','mini',4],['medium','small',3],['hard','medium',2]];
 for(const [level,map,laps]of expected){const s=socket(user);await rm.createCampaign(s,{stageId:'campaign-'+level,challengeIds:[],runType:'solo'});const r=rm.roomOf(s);assert.equal(r.game.players[1].aiLevel,level);assert.equal(r.mapId,map);assert.equal(r.targetLaps,laps);
   r.game.current=1;r.game.phase='action';const beforeSeq=r.seq;rm.scheduleAi(r);await until(()=>r.seq>beforeSeq||r.campaign.terminal,'boss tick');assert.equal(rm.aiReport().metrics['race:'+level].decisions,1);assert.equal(r.campaign.terminal,null);
   await rm.finishCampaign(r,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test'});rm.destroyRoom(r);
 }
 // Disabled or faulty bosses never silently become Medium in a Campaign.
 rm.hardEnabled=false;await assert.rejects(rm.createCampaign(socket(user),{stageId:'campaign-hard',challengeIds:[],runType:'solo'}),e=>e.code==='boss_unavailable');rm.hardEnabled=true;
 const hard=socket(user);await rm.createCampaign(hard,{stageId:'campaign-hard',challengeIds:[],runType:'solo'});const hardRoom=rm.roomOf(hard);rm.hardEnabled=false;rm.intent(hard,{a:'roll'});await hardRoom._campaignFinishPromise;assert.equal(hardRoom.campaign.receipt.outcome,'interrupted');assert.equal(hardRoom.campaign.receipt.earned,0);rm.destroyRoom(hardRoom);rm.hardEnabled=true;
 const bad=socket(user);await rm.createCampaign(bad,request);const badRoom=rm.roomOf(bad),oldAI=rm.AI;rm.AI={decide(){throw Error('private detail');},apply:AI.apply};badRoom.game.current=1;rm.scheduleAi(badRoom);await until(()=>badRoom.campaign.receipt,'policy failure');assert.equal(badRoom.campaign.receipt.outcome,'interrupted');assert.equal(badRoom.campaign.terminal.reason,'policy-error');rm.AI=oldAI;rm.destroyRoom(badRoom);
 // Terminal engine wins/losses, durable retry and idempotence; no client outcome.
 const ending=socket(user);await rm.createCampaign(ending,request);const endRoom=rm.roomOf(ending);endRoom.game.winner=0;endRoom.game.phase='gameover';
 const complete=db.completeCampaignAttempt.bind(db);let fail=true;db.completeCampaignAttempt=async(...args)=>{if(fail)throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});return complete(...args);};
 assert(rm.maybeEnd(endRoom));await endRoom._campaignFinishPromise;assert.equal(endRoom.campaign.saveStatus,'error');assert.equal(endRoom.status,'playing');assert.equal((await db.getCampaignAttemptForUser(endRoom.campaign.plan.attemptId,user.id)).status,'result_pending');
 fail=false;await rm.finishCampaign(endRoom);const receipt=copy(endRoom.campaign.receipt);assert.equal(receipt.earned,1);assert.equal(receipt.players[0].userId,user.id);await rm.finishCampaign(endRoom);assert.deepEqual(endRoom.campaign.receipt,receipt);db.completeCampaignAttempt=complete;rm.destroyRoom(endRoom);
 const losing=socket(user);await rm.createCampaign(losing,request);const loss=rm.roomOf(losing);loss.game.winner=1;loss.game.phase='gameover';rm.maybeEnd(loss);await loss._campaignFinishPromise;assert.equal(loss.campaign.receipt.earned,0);assert.equal(loss.campaign.receipt.outcome,'lost');rm.destroyRoom(loss);
 // Side settings are applied once, before own-turn upkeep, not globally.
 const side=copy(service.catalog.source);side.stages[0].sideOverrides={humans:{maxHp:250,startGold:70,passiveIncome:2,startItems:{heal:3}},boss:{maxHp:450,startGold:90,passiveIncome:11,startItems:{antidote:4}}};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp05-side-'));try{const file=path.join(dir,'campaign.json');fs.writeFileSync(file,JSON.stringify(side));const custom=await loadCampaign({catalogPath:file});const customRM=new Rooms({D,E,AI,db,campaign:custom});customRM.drive=()=>{};const s=socket(user);await customRM.createCampaign(s,request);const r=customRM.roomOf(s);assert.deepEqual(r.game.players.map(p=>[p.hp,p.gold,E.passiveIncome(r.game,p)]),[[250,72,2],[450,90,11]]);let next=E.endTurn({...r.game,phase:'action'});assert.equal(next.players[1].gold,101);assert.equal(r.game.players[1].items.antidote,4);assert.equal(r.game.players[0].items.heal,3);await customRM.finishCampaign(r,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test'});await customRM.shutdown();}finally{fs.rmSync(dir,{recursive:true,force:true});}
 const paced=new Rooms({D,E,AI,db,campaign:service,stepDelay:20,aiDelay:20}),moving=socket(other);
 await paced.createCampaign(moving,request);const walking=paced.roomOf(moving);paced.intent(moving,{a:'roll'});paced.intent(moving,{a:'move'});
 const walkState=copy(walking.game),walkSeq=walking.seq;paced.onClose(moving);await delay(60);assert.deepEqual(walking.game,walkState,'an already scheduled movement tick must pause too');
 const returning=socket(other);paced.handle(returning,{t:'join_room',code:walking.code,resumeToken:walking.seats[0].resumeToken});await until(()=>returning.messages.some(m=>m.t==='step'&&m.seq===walkSeq+1),'resumed step');
 assert.deepEqual(returning.messages.find(m=>m.t==='step'&&m.seq===walkSeq+1).game,E.advanceMove(walkState));
 await paced.finishCampaign(walking,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'test-end'});await paced.shutdown();
 await rm.shutdown();await restored.shutdown();
 console.log('CP05 ROOMS PASS: auth/fixed configuration, locks/gates, four real boss dispatches, pause/account resume, pinned restore/restart, exact resources/RNG/turn memory, policy invalidation, one-time win/loss/retry.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
