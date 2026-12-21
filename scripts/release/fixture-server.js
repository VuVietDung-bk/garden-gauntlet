// IPC-only fixture control for acceptance tests. No QA HTTP route is shipped.
const assert=require('node:assert/strict'),app=require('../../server/index'),E=require('../../shared/engine'),D=require('../../shared/data');
const base=require('../ui-fixtures/scenarios').scenes(),fixtures=[...base,...require('../ui-fixtures/u04')(base),...require('../ui-fixtures/u07')(base)];
app.server.on('listening',()=>process.send?.({ready:true,url:'http://127.0.0.1:'+app.server.address().port}));
process.on('message',async message=>{try{
 const room=app.rooms.rooms[message.code];let result;
 if(message.op==='report')result=app.rooms.aiReport();
 else if(message.op==='rooms')result=Object.values(app.rooms.rooms).map(r=>({code:r.code,status:r.status,seq:r.seq,game:r.game}));
 else{assert(room,'Unknown test room');
  if(message.op==='fixture'){
   assert(!room.pumping,'Wait for automatic movement before replacing a fixture');
   if(room.aiTimer){clearTimeout(room.aiTimer);room.aiTimer=null;}
   const fixture=fixtures.find(s=>s.id===message.scene);assert(fixture,'Unknown fixture');const game=structuredClone(fixture.game);assert.equal(game.players.length,room.game.players.length);
   game.players=game.players.map((p,i)=>({...p,...Object.fromEntries(['name','kind','aiLevel','avatar','color','accent'].map(k=>[k,room.game.players[i][k]]))}));
   if(message.takeover!==undefined)room.aiTakeover=message.takeover;
   room.game=game;room.status='playing';room.config=game.config;room.targetLaps=game.targetLaps;room.mapId=game.mapId;room.seq++;app.rooms.broadcastRoom(room);app.rooms.broadcast(room,'state',{game,seq:room.seq});if(message.drive)app.rooms.drive(room);result={game,seq:room.seq};
  }else if(message.op==='endTurn'){room.game=E.endTurn(room.game);room.seq++;app.rooms.broadcast(room,'state',{game:room.game,seq:room.seq});result=room.game;}
  else if(message.op==='meta'){room.game=E.advanceMove(room.game,room.game.pending.forkOptions[0]);assert.equal(room.game.lastEvent.kind,'meta');room.seq++;app.rooms.broadcast(room,'step',{game:room.game,seq:room.seq});result=room.game;}
  else if(message.op==='state')result={game:room.game,seq:room.seq,view:app.rooms.roomView(room)};
  else if(message.op==='persist'){await app.rooms.persistNow();result={game:room.game,seq:room.seq};}
  else if(message.op==='takeover'){room.aiTakeover=message.enabled;app.rooms.broadcastRoom(room);result=app.rooms.roomView(room);}
  else if(message.op==='aiTick'){const original=app.rooms.drive,delay=app.rooms.aiDelay;if(room.aiTimer){clearTimeout(room.aiTimer);room.aiTimer=null;}app.rooms.aiDelay=1;app.rooms.drive=()=>{};room.game.current=message.player;room.game.phase='action';const seq=room.seq;app.rooms.scheduleAi(room);for(let i=0;i<150&&room.seq===seq;i++)await new Promise(r=>setTimeout(r,2));app.rooms.drive=original;app.rooms.aiDelay=delay;assert(room.seq>seq);result=app.rooms.aiReport();}
  else throw Error('Unknown operation');
 }
 process.send?.({id:message.id,result});
 }catch(error){process.send?.({id:message.id,error:error.stack});}});
