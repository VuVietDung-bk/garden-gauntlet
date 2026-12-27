const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Replay=require('../../shared/replay'),Rooms=require('../rooms'),{Db}=require('../db'),{loadCampaign}=require('../campaign-loader');
const copy=x=>JSON.parse(JSON.stringify(x)),wait=ms=>new Promise(r=>setTimeout(r,ms));let seq=0;
const socket=u=>({connId:++seq,userId:u?.id,userName:u?.displayName,readyState:1,messages:[],send(m){this.messages.push(JSON.parse(m));}});
async function request(rm,ws,msg){rm.handle(ws,msg);for(let i=0;i<100&&ws._campaignBusy;i++)await wait(2);assert(!ws._campaignBusy);}
async function main(){
 const db=new Db(':memory:');await db.init();const service=await loadCampaign(),users=[];for(let i=0;i<4;i++)users.push(await db.createUser({email:'coop'+i+'@example.test',passHash:'h',salt:'s',displayName:'H'+i}));
 const rm=new Rooms({D,E,AI,db,campaign:service});rm.scheduleAi=()=>{};const [a,b,c,d]=users.map(socket),stage=service.catalog.getStage('campaign-baby'),ids=stage.challenges.map(c=>c.id);
 await rm.createCampaign(a,{stageId:stage.id,challengeIds:ids.slice(0,3),runType:'coop'});let room=rm.roomOf(a);const code=room.code;
 assert.equal(room.status,'lobby');assert.equal(db.campaignData?.attempts.length||0,0);assert.equal(room.seats[1].aiLevel,'baby');
 rm.handle(socket(),{t:'join_room',code});assert.equal(room.seats.filter(s=>s.kind==='human').length,1);
 rm.handle(b,{t:'join_room',code});const rev=room.campaign.lobby.revision;
 await request(rm,a,{t:'campaign_ready',ready:true,revision:rev});await request(rm,b,{t:'campaign_ready',ready:true,revision:rev});assert(room.seats.filter(s=>s.kind==='human').every(s=>s.ready));
 await request(rm,b,{t:'campaign_config',stageId:stage.id,challengeIds:[]});assert.equal(b.messages.at(-1).code,'not_host');
 await request(rm,a,{t:'campaign_config',stageId:stage.id,challengeIds:ids});assert(room.seats.filter(s=>s.kind==='human').every(s=>!s.ready));
 await request(rm,b,{t:'campaign_ready',ready:true,revision:rev});assert.equal(b.messages.at(-1).code,'stale_ready');
 rm.handle(c,{t:'join_room',code});rm.handle(d,{t:'join_room',code});assert.equal(d.messages.at(-1).code,'room_full');
 await request(rm,a,{t:'campaign_reorder',fromSlot:0,toSlot:1});assert.equal(a.messages.at(-1).code,'bad_seat');
 for(const ws of [a,b,c])await request(rm,ws,{t:'campaign_ready',ready:true,revision:room.campaign.lobby.revision});
 await request(rm,a,{t:'campaign_start',revision:room.campaign.lobby.revision});room=rm.roomOf(a);assert.equal(room.status,'playing');assert.equal(room.code,code);
 assert.deepEqual(room.campaign.plan.roster.filter(p=>p.kind==='human').map(p=>p.userId),users.slice(0,3).map(u=>u.id));assert.equal(room.campaign.plan.runType,'coop');
 assert.deepEqual(room.game.players.map(p=>p.campaignSide),['humans','boss','humans','humans']);assert.equal(room.game.players[0].gold,54);assert.equal(room.game.players[1].gold,150);assert.equal(room.game.players[2].gold,50);
 rm.handle(d,{t:'join_room',code});assert.equal(d.messages.at(-1).code,'campaign_seat_owned');
 // C leaves the active group, is petrified and remains in the original roster.
 rm.leave(c);assert.equal(room.game.players[3].petrified,true);assert.equal(room.campaign.plan.roster.length,4);assert.equal(room.campaign.terminal,null);
 // A disconnects during pending movement. Preserve the reached tile/CP but
 // discard only unconsumed steps, expire the turn once and migrate host to B.
 room.game.phase='move';room.game.pending={stepsLeft:3,forkOptions:null};const tile=room.game.players[0].tile,upkeep=room.game.campaign.ownedUpkeepTicks[0];rm.onClose(a);
 assert.equal(room.game.players[0].tile,tile);assert.equal(room.game.players[0].petrified,true);assert.equal(room.game.current,1);assert.equal(room.game.campaign.ownedUpkeepTicks[0],upkeep);assert.equal(room.hostConnId,b.connId);
 const tickGold=room.game.players[3].gold;room.game.players[3].recharge.sunbud=3;room.game.players[3].shopOwned=true;room.game.players[3].shopStock.heal={n:0,cd:1};room.game.players[3].hp=100;room.game.players[3].effects=[{effect:'poison',turns:3,power:10,appliedTurn:0},{effect:'regen',turns:3,power:10,appliedTurn:0}];
 const plot=room.game.map.plots[0];room.game.fortresses.push({id:'owned-timer',owner:3,type:'puff',plotId:plot.id,x:plot.x,y:plot.y,lifeLeft:3,cooldownLeft:2,disabledTurns:2});room.game.mines.push({owner:3,x:999,y:999,fuse:2,radius:1,damage:50});
 rm.campaignTransition(room,{type:'test-boss-end'},g=>E.endTurn(g)); // H2 (B) gets to act.
 assert.equal(room.game.current,2);rm.intent(b,{a:'endTurn'}); // Skip stone C, then stone A, stop at boss.
 assert.equal(room.game.current,1);assert.equal(room.game.players[3].gold-tickGold,4);assert.equal(room.game.players[3].hp,100);
 assert.equal(room.game.players[3].effects[0].turns,2);assert.equal(room.game.fortresses.find(f=>f.id==='owned-timer').lifeLeft,2);assert.equal(room.game.fortresses.find(f=>f.id==='owned-timer').cooldownLeft,1);assert.equal(room.game.mines[0].fuse,1);assert.equal(room.game.campaign.ownedUpkeepTicks[3],1);assert.equal(room.game.players[3].recharge.sunbud,2);assert.equal(room.game.players[3].shopStock.heal.n,1);assert.equal(room.game.fortresses.find(f=>f.id==='owned-timer').disabledTurns,1);
 // Reconnect C during boss turn: body unstones without altering resources or turn.
 const returning=socket(users[2]),before=copy(room.game.players[3]);rm.handle(returning,{t:'join_room',code,resumeToken:room.seats[3].resumeToken});assert.equal(room.game.current,1);assert.equal(room.game.players[3].petrified,false);assert.equal(room.game.players[3].gold,before.gold);assert.equal(room.game.players[3].hp,before.hp);assert.equal(room.hostConnId,b.connId,'returning teammate does not take host');
 // Leave C again. B finishes through an actual engine step; all three accounts,
 // including offline A/C, receive the same five gold stars, no solo unlock.
 rm.leave(returning);const g=copy(room.game),winner=g.players[2];g.current=2;g.phase='rolled';g.dice=2;g.pending=null;winner.tile=g.map.tiles.find(t=>t.out.includes(g.map.start)).id;winner.cpVisited=Object.fromEntries(g.map.checkpoints.map(id=>[id,true]));winner.laps=g.targetLaps-1;winner.effects=[];g.fortresses=[];g.mines=[];
 rm.campaignTransition(room,{type:'test-final-position'},()=>g);room.game=E.advanceMove(E.commitMove(room.game));assert.equal(room.game.winner,2);rm.maybeEnd(room);await room._campaignFinishPromise;
 assert.equal(room.campaign.receipt.earned,5);assert.equal(room.campaign.receipt.color,'gold');assert.equal(room.campaign.receipt.players.length,3);for(const u of users.slice(0,3)){const records=await db.getCampaignProgress(u.id);assert.equal(records[0].coopBest,5);assert.equal(records[0].soloBest,0);assert.deepEqual(await db.listUnlockedBots(u.id),[]);}
 // Participation and virtual skips are recorder transitions, not invisible
 // rewrites. Snapshot a second run and verify full exact restore/one return.
 await request(rm,b,{t:'campaign_restart'});const lobby=rm.roomOf(b);assert.equal(lobby.status,'lobby');rm.handle(socket(users[0]),{t:'join_room',code:lobby.code});
 const connected=[...lobby.conns.values()];for(const ws of connected)await request(rm,ws,{t:'campaign_ready',ready:true,revision:lobby.campaign.lobby.revision});await request(rm,b,{t:'campaign_start',revision:lobby.campaign.lobby.revision});const run=rm.roomOf(b);assert.equal(run.status,'playing');
 const replay=Replay.exportMatch(run.replay,run.game);let reconstructed=replay.initialState;for(const e of replay.events)reconstructed=Replay.applyEvent(reconstructed,e);assert.deepEqual(reconstructed,replay.finalState);
 await rm.persistNow();const saved=copy(db.loadRooms()),restored=new Rooms({D,E,AI,db,campaign:service});restored.scheduleAi=()=>{};await restored.restore(saved);const resumed=restored.rooms[run.code];assert(resumed.campaign.restoreWait);assert(resumed.campaign.offlineDeadline-Date.now()>599000);assert(resumed.game.players.filter(p=>p.kind==='human').every(p=>p.petrified));
 const only=socket(users[0]);restored.handle(only,{t:'join_room',code:run.code});assert(!resumed.campaign.restoreWait);assert.equal(resumed.reapTimer,null);assert.equal(resumed.game.players.filter(p=>p.kind==='human'&&!p.petrified).length,1);
 const watcher=socket(users[3]);restored.handle(watcher,{t:'spectate',code:run.code});assert.equal(resumed.spectators.size,1);assert.equal(watcher.messages.find(m=>m.t==='room').campaign.receipt,null);restored.leave(only);await resumed._campaignFinishPromise;assert.equal(resumed.campaign.receipt.outcome,'abandoned');assert.equal(resumed.campaign.receipt.earned,0);
 // A newcomer can follow a qualified host into Easy, but inheriting that lobby
 // never bypasses the new host's own prerequisites. Reclaiming the SAME host
 // account does keep host control on its new connection.
 const gates=new Rooms({D,E,AI,db,campaign:service}),host=socket(users[0]),newcomer=socket(users[3]),qualifiedGuest=socket(users[1]);gates.scheduleAi=()=>{};
 await gates.createCampaign(host,{stageId:'campaign-easy',challengeIds:[],runType:'coop'});const lockedLobby=gates.roomOf(host);gates.handle(newcomer,{t:'join_room',code:lockedLobby.code});gates.handle(qualifiedGuest,{t:'join_room',code:lockedLobby.code});assert.equal(lockedLobby.seats.filter(s=>s.kind==='human').length,3);
 gates.leave(host);await request(gates,newcomer,{t:'campaign_start',revision:lockedLobby.campaign.lobby.revision});assert.equal(newcomer.messages.at(-1).code,'stage_locked');
 const replacement=socket(users[3]);gates.handle(replacement,{t:'join_room',code:lockedLobby.code,resumeToken:lockedLobby.seats.find(s=>s.userId===users[3].id).resumeToken});assert.equal(lockedLobby.hostConnId,replacement.connId);
 await request(gates,replacement,{t:'campaign_config',stageId:'campaign-baby',challengeIds:[]});assert.equal(lockedLobby.campaign.lobby.stageId,'campaign-baby');assert(lockedLobby.seats.filter(s=>s.kind==='human').every(s=>!s.ready));
 await gates.shutdown();await rm.shutdown();await restored.shutdown();console.log('CP07 PASS: authenticated 3-human lobby/Ready/config/prerequisite gates, fixed boss/roster, stone/skip timers, host migration/reclaim, reconnect, all-roster gold, restore with one return, zero-online abandon.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
