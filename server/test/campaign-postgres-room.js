// CP05 room→live_rooms→restore→engine winner→Campaign receipt on real PG.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Client}=require('pg');
const {PostgresStore}=require('../db-postgres'),{loadCampaign}=require('../campaign-loader'),Rooms=require('../rooms');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai');
async function main(){
 const url=process.env.GG_TEST_PG_URL;if(!url)throw Error('Set GG_TEST_PG_URL to a disposable PG instance');
 const ssl=process.env.GG_PG_SSL==='false'?false:{rejectUnauthorized:false},admin=new Client({connectionString:url,ssl});await admin.connect();
 const name='gg_cp05_'+randomUUID().replaceAll('-',''),stores=[],managers=[];await admin.query('CREATE DATABASE '+name);const target=new URL(url);target.pathname='/'+name;
 try{
  const make=async()=>{const db=new PostgresStore(target.href,{matchMax:5,avatarMax:200000});stores.push(db);await db.init();return db;};
  const db=await make(),service=await loadCampaign(),u=await db.createUser({email:'room@example.test',passHash:'h',salt:'s',displayName:'PG Player'});
  const ws={connId:1,userId:u.id,userName:u.displayName,readyState:1,send(){}},rm=new Rooms({D,E,AI,db,campaign:service});managers.push(rm);rm.drive=()=>{};
  const sibling = { code: 'OTHER', status: 'lobby', mapId: 'large', createdAt: Date.now(), seq: 3 };
  await db.saveRooms([sibling]);
  await rm.createCampaign(ws,{stageId:'campaign-baby',challengeIds:[],runType:'solo'});const room=rm.roomOf(ws),state=JSON.parse(JSON.stringify(room.game));
  assert.deepEqual(await db.getCampaignPlan(room.campaign.plan.attemptId),room.campaign.plan);
  const beforeShutdown=await make();
  assert.deepEqual(beforeShutdown.loadRooms().find(saved=>saved.code===sibling.code),sibling);
  assert.deepEqual(beforeShutdown.loadRooms().find(saved=>saved.code===room.code).game,state);
  await rm.shutdown();
  const restartedDb=await make(),restored=new Rooms({D,E,AI,db:restartedDb,campaign:service});managers.push(restored);restored.drive=()=>{};
  assert.equal(await restored.restore(restartedDb.loadRooms()),1);const current=restored.rooms[room.code];assert.deepEqual(current.game,state);assert.equal(current.campaign.plan.attemptId,room.campaign.plan.attemptId);
  const back={...ws,connId:2};restored.handle(back,{t:'join_room',code:room.code,resumeToken:room.seats[0].resumeToken});assert.deepEqual(current.game,state);
  // Explicit terminal fixture, then real engine movement and maybeEnd hook.
  const g=current.game,p=g.players[0];p.tile=g.map.tiles.find(t=>t.out.includes(g.map.start)).id;p.cpVisited=Object.fromEntries(g.map.checkpoints.map(id=>[id,true]));p.laps=g.targetLaps-1;g.dice=1;g.phase='rolled';
  current.game=E.advanceMove(E.commitMove(g));assert.equal(current.game.winner,0);assert(restored.maybeEnd(current));await current._campaignFinishPromise;
  const receipt=current.campaign.receipt;assert.equal(receipt.earned,1);assert.equal(receipt.players[0].userId,u.id);assert.equal((await restartedDb.getCampaignOverview(u.id)).progress[0].soloBest,1);
  const after=await make();assert.equal(after.loadRooms().length,0);assert.deepEqual((await after.getCampaignAttemptForUser(receipt.attemptId,u.id)).receipt,receipt);
  await restored.finishCampaign(current);assert.deepEqual(await after.completeCampaignAttempt(receipt.attemptId),receipt);
  // Co-op + all four modifiers through the same SQL live-room boundary. JSONB
  // reorders object keys; restore must compare rule content canonically.
  const party=new Rooms({D,E,AI,db:after,campaign:service});party.scheduleAi=()=>{};managers.push(party);
  const accounts=[u];for(let i=1;i<3;i++)accounts.push(await after.createUser({email:'party'+i+'@example.test',passHash:'h',salt:'s',displayName:'PG teammate '+i}));
  const sockets=accounts.map((a,i)=>({connId:10+i,userId:a.id,userName:a.displayName,readyState:1,send(){}})),ids=service.catalog.getStage('campaign-baby').challenges.map(c=>c.id);
  await party.createCampaign(sockets[0],{stageId:'campaign-baby',challengeIds:ids,runType:'coop'});let group=party.roomOf(sockets[0]);for(const s of sockets.slice(1))party.handle(s,{t:'join_room',code:group.code});
  async function request(s,msg){party.handle(s,msg);for(let n=0;n<100&&s._campaignBusy;n++)await new Promise(r=>setTimeout(r,2));assert(!s._campaignBusy);}
  for(const s of sockets)await request(s,{t:'campaign_ready',ready:true,revision:group.campaign.lobby.revision});await request(sockets[0],{t:'campaign_start',revision:group.campaign.lobby.revision});group=party.roomOf(sockets[0]);assert.equal(group.game.players[0].gold,54);assert.equal(group.game.players[1].gold,150);await party.shutdown();
  const coopDb=await make(),coop=new Rooms({D,E,AI,db:coopDb,campaign:service});coop.scheduleAi=()=>{};managers.push(coop);assert.equal(await coop.restore(coopDb.loadRooms()),1);const run=coop.rooms[group.code];assert(run.campaign.restoreWait);assert.equal(run.game.players.filter(p=>p.petrified).length,3);
  const guest={...sockets[1],connId:20,roomCode:null,slot:null};coop.handle(guest,{t:'join_room',code:run.code});assert(!run.campaign.restoreWait);assert.equal(run.game.players.filter(p=>p.petrified).length,2);assert.equal(run.game.players[2].gold,50);
  const final=run.game,p2=final.players[2];p2.tile=final.map.tiles.find(t=>t.out.includes(final.map.start)).id;p2.cpVisited=Object.fromEntries(final.map.checkpoints.map(id=>[id,true]));p2.laps=final.targetLaps-1;p2.effects=[];final.current=2;final.phase='rolled';final.dice=2;
  run.game=E.advanceMove(E.commitMove(final));assert.equal(run.game.winner,2);coop.maybeEnd(run);await run._campaignFinishPromise;assert.equal(run.campaign.receipt.earned,5);assert.equal(run.campaign.receipt.players.length,3);
  for(const a of accounts){const record=(await coopDb.getCampaignProgress(a.id)).find(p=>p.stageId==='campaign-baby');assert.equal(record.coopBest,5);assert.equal(record.soloBest,a.id===u.id?1:0);}
  assert.deepEqual(await coopDb.completeCampaignAttempt(run.campaign.plan.attemptId),run.campaign.receipt);
  console.log('POSTGRES ROOM PASS: solo + three-human/all-challenge create, JSONB policy restore, one-return co-op, non-host engine finish awards original offline roster, separate records and idempotent receipt.');
 }finally{for(const rm of managers)await rm.shutdown();await Promise.all(stores.map(s=>s.close()));await admin.query('DROP DATABASE '+name+' WITH (FORCE)');await admin.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
