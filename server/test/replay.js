// JSON exports preserve every official transition without changing engine state/RNG.
const assert=require('node:assert/strict');
const D=require('../../shared/data'), E=require('../../shared/engine'), AI=require('../../shared/ai');
const R=require('../../shared/replay'), M=require('../../shared/maps'), RoomManager=require('../rooms');
require('../maps-loader').loadMaps(D,M);
function create(mode='race',level='medium') {
 return E.runUpkeep(E.createGame('tiny',Array.from({length:mode==='2v2'?4:2},(_,i)=>({...D.PLAYERS[i],kind:'ai',aiLevel:level})),1,{seed:7714,gameMode:mode}));
}
function reconstruct(data){let s=data.initialState;for(const event of data.events)s=R.applyEvent(s,event);assert.deepEqual(s,data.finalState);return s;}
(async()=>{
 // Each action matches the unobserved engine, including dice, events, items and upkeep.
 for(const mode of ['race','2v2','survival']){
  let game=create(mode), rec=R.create(game,{runtime:'test',catalog:R.catalog(D)}), rebuilt=rec.initialState;
  for(let n=0;n<12000&&game.winner===null;n++){
   const action=game.phase==='move'?{type:'advanceMove'}:AI.decide(game,{random:()=>0.37});
   const apply=()=>action.type==='advanceMove'?E.advanceMove(game,null):AI.apply(game,action);
   const expected=apply(), captured=R.capture(E,apply);
   assert.deepEqual(captured.state,expected,mode+': observers must not affect physics/RNG');
   assert.notEqual(captured.state,game,mode+': accepted action');
   R.record(rec,game,captured.state,{source:action.type==='advanceMove'?'automatic':'ai',action,...captured});
   game=captured.state;rebuilt=R.applyEvent(rebuilt,rec.events.at(-1));assert.deepEqual(rebuilt,R.snapshot(game));
   if(n===20){rec=JSON.parse(JSON.stringify(rec));} // recorder continuity across persisted JSON
  }
  assert.notEqual(game.winner,null,mode+': finishes');
  const data=R.exportMatch(rec,game);assert(data.complete);assert(data.outcome.finished);reconstruct(data);
  assert.equal(data.log.length,game.logSeq);assert.equal(new Set(data.log.map(l=>l.seq)).size,data.log.length);
  console.log(mode+': '+data.events.length+' transitions, '+data.log.length+' full log entries, winner '+game.winner);
 }
 // One atomic action can emit more than the 200-line display log.
 const game=create();game.fortresses=Array.from({length:350},(_,i)=>({id:'expiry'+i,type:'puff',owner:0,plotId:'p'+i,lifeLeft:1}));
 const rec=R.create(game,{}), captured=R.capture(E,()=>E.runUpkeep(game));
 assert.equal(captured.logs.length,350);assert.equal(captured.state.log.length,200);
 assert.deepEqual(captured.state,E.runUpkeep(game));
 R.record(rec,game,captured.state,{source:'automatic',action:{type:'upkeep'},...captured});
 reconstruct(R.exportMatch(rec,captured.state));assert.equal(rec.log.length,352);
 let called=0;E.observeLog(()=>called++,()=>{E.rollDice(create());try{E.observeLog(()=>{},()=>{throw Error('test');});}catch(_){}E.rollDice(create());});
 assert(called>=2);const count=called;E.rollDice(create());assert.equal(called,count,'observer removed after callback');
 const late=create();late.turn=50;assert.equal(R.create(late).complete,false);
 const safe=create();safe.players[0].avatar='data:image/png;base64,private';safe.players[0].userId='private-id';safe.resumeToken='private-token';
 const json=JSON.stringify(R.exportMatch(R.create(safe),safe));assert(!json.includes('private'));assert(!json.includes('distToStart'));
 assert.deepEqual(R.action({a:'advance',tile:'t7',resumeToken:'secret'}),{type:'fork',tileId:'t7'});
 let id=0;const socket=()=>({connId:++id,readyState:1,messages:[],send(raw){this.messages.push(JSON.parse(raw));}});
 const rm=new RoomManager({D,E,AI,aiDelay:1});rm.drive=()=>{};rm.schedulePersist=()=>{};rm.scheduleReap=()=>{};
 const host=socket(),other=socket(),stranger=socket(),watcher=socket();
 rm.handle(host,{t:'create_room',mapId:'tiny'});const room=rm.rooms[host.roomCode];
 rm.handle(other,{t:'join_room',code:room.code});rm.handle(host,{t:'lobby_set',slot:{ready:true}});rm.handle(other,{t:'lobby_set',slot:{ready:true}});rm.handle(host,{t:'start'});
 assert(room.replay.complete);assert.equal(room.replay.events.length,0);
 rm.handle(host,{t:'export_match'});assert.equal(host.messages.at(-1).t,'match_export_error');
 rm.handle(host,{t:'intent',a:'roll'});assert.equal(room.replay.events.length,1);assert.equal(room.replay.events[0].controller,'human');
 rm.handle(host,{t:'intent',a:'roll'});assert.equal(room.replay.events.length,1,'rejected intents are not training actions');
 // Save/restore through the actual room snapshot path, keeping recording separate from game.
 let saved;rm.db={saveRooms:async rows=>{saved=JSON.parse(JSON.stringify(rows));}};await rm.persistNow();
 const restored=new RoomManager({D,E,AI});restored.scheduleReap=()=>{};await restored.restore(saved);
 assert.deepEqual(restored.rooms[room.code].replay.events,room.replay.events);
 let resumed=restored.rooms[room.code], before=resumed.game, next=R.capture(E,()=>E.commitMove(before));restored.recordReplay(resumed,before,next,{source:'human',action:{type:'move'}});resumed.game=next.state;assert(resumed.replay.complete);
 // Medium takeover and rejected-policy fallback record the action actually applied.
 room.game=E.endTurn(room.game);room.game.phase='action';room.seats[room.game.current].connId=null;
 rm.AI={decide:()=>({type:'build',plotId:'invalid',typeId:'pea'}),apply:g=>g};
 rm.scheduleAi(room);await new Promise(r=>setTimeout(r,30));
 const event=room.replay.events.at(-1);assert.equal(event.controller,'takeover');assert.equal(event.aiLevel,D.DEFAULT_AI_LEVEL);assert.equal(event.action.type,'endTurn');assert.equal(event.attemptedAction.type,'build');assert.equal(event.reason,'engine-rejected');
 // Force a fixture result: recorder truthfully labels the unrecorded change partial.
 room.game={...room.game,winner:0};room.status='ended';
 rm.handle(stranger,{t:'export_match',code:room.code});assert.equal(stranger.messages.at(-1).t,'match_export_error');
 room.spectators.set(watcher.connId,watcher);watcher.spectateCode=room.code;
 rm.handle(watcher,{t:'export_match'});const data=watcher.messages.at(-1).data;assert(data);assert.equal(data.complete,false);reconstruct(data);
 rm.handle(host,{t:'export_match'});assert.deepEqual(host.messages.at(-1).data.events,data.events);
 assert(!JSON.stringify(data).includes(room.seats[0].resumeToken));
 console.log('REPLAY PASS: all modes, exact transitions, full logs, restore, privacy, authorization, takeover and fallbacks');
})().catch(e=>{console.error(e);process.exitCode=1;});
