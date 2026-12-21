const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Rooms=require('../../server/rooms');
const {archiveRules}=require('../ai-hard/replay-rules'),{hashState}=require('../ai-baseline/runtime');require('../../server/maps-loader').loadMaps(D,require('../../shared/maps'));
const checks=[],rows=[];function manager(db){const r=new Rooms({D,E,AI,db});r.drive=()=>{};r.scheduleReap=()=>{};return r;}
async function main(){
 const frames=[],ws={connId:888,readyState:1,send:x=>frames.push(JSON.parse(x))},rooms=manager();rooms.createRoom(ws,{mapId:'medium',name:'Human'});const room=rooms.roomOf(ws);
 for(const [version,level,expected]of [[undefined,'easy','baby'],[0,'hard','medium'],[1,'easy','baby'],[1,'hard','hard'],[2,'baby','baby'],[2,'medium','medium'],[2,'hard','hard']]){
  rooms.lobbySet(ws,{targetSlot:1,seatKind:'ai',aiLevelVersion:version,clientAiLevelVersion:version,slot:{aiLevel:level}});assert.equal(room.seats[1].aiLevel,expected);rows.push({version,level,expected});
 }
 checks.push('v0/v1 commands preserve old Easy/Hard meanings, v2 IDs explicit');
 rooms.lobbySet(ws,{targetSlot:1,seatKind:'ai',aiLevelVersion:2,slot:{aiLevel:'easy'}});assert.equal(frames.at(-1).code,'bad_ai_version');assert.equal(room.seats[1].aiLevel,'hard');
 rooms.lobbySet(ws,{targetSlot:1,seatKind:'ai',aiLevelVersion:99,slot:{aiLevel:'medium'}});assert.equal(frames.at(-1).code,'bad_ai_version');
 rooms.lobbySet(ws,{targetSlot:1,seatKind:'ai',aiLevelVersion:2,clientAiLevelVersion:2,slot:{aiLevel:'nonsense'}});assert.equal(frames.at(-1).code,'bad_ai_level');
 checks.push('Cached apps echoing room v2 cannot silently opt into new Easy; unsupported versions and IDs rejected');
 rooms.lobbySet(ws,{targetSlot:1,seatKind:'ai',aiLevelVersion:2,clientAiLevelVersion:2,slot:{aiLevel:'easy'}});
 assert.equal(D.EASY_RELEASED?room.seats[1].aiLevel:frames.at(-1).code,D.EASY_RELEASED?'easy':'bad_ai_level');checks.push('Easy selection respects release switch');
 for(const version of [undefined,0,1,2])for(const phase of ['roll','rolled','move','action','fork']){
  let game=E.runUpkeep(E.createGame('medium',D.PLAYERS.slice(0,3).map((p,i)=>({...p,kind:i?'ai':'human',aiLevel:i===2?'hard':'easy'})),2,{seed:517}));
  if(phase==='rolled'||phase==='move'){game=E.rollDice(game);if(phase==='move')game=E.commitMove(game);}else{game.phase=phase;game.pending=phase==='fork'?{forkOptions:game.map.tiles.find(t=>t.out.length>1).out}:null;}game.players[0].aiLevel='easy';if(version!==2)delete game.aiLevelVersion;
  const memory={turn:game.turn,actions:2,builds:1,tried:true,item:'rocket',healed:false};if(version===2)game.players[1].aiEasy=memory;
  const raw={code:'REST'+(rows.length+1),status:'playing',mapId:'medium',targetLaps:2,aiLevelVersion:version,seed:517,seq:8,actionLog:[],config:game.config,game,
   seats:game.players.map((p,i)=>({slot:i,playerId:i,kind:p.kind,name:p.name,aiLevel:p.aiLevel,avatar:p.avatar,ready:true,resumeToken:'token'+i}))};
  const before=hashState(raw),rm=manager();await rm._restoreOne(raw);assert.equal(hashState(raw),before);const restored=rm.rooms[raw.code],g=restored.game;
  assert.equal(g.aiLevelVersion,2);assert.equal(g.players[0].aiLevel,'easy');assert.equal(restored.seats[0].aiLevel,'easy');
  assert.equal(g.players[1].aiLevel,version===2?'easy':'baby');assert.equal(restored.seats[1].aiLevel,g.players[1].aiLevel);
  assert.equal(g.players[2].aiLevel,version==null||version===0?'medium':'hard');
  if(phase==='move')assert.deepEqual(E.advanceMove(g,null),E.advanceMove({...game,aiLevelVersion:2,players:g.players},null));
  assert.equal(g.rng,game.rng);assert.deepEqual(g.pending,game.pending);assert.deepEqual(g.config,game.config);assert.equal(restored.seq,8);assert.equal(restored.seats[0].resumeToken,'token0');
  assert.deepEqual(g.players.map(p=>[p.hp,p.gold,p.items,p.recharge,p.effects]),game.players.map(p=>[p.hp,p.gold,p.items,p.recharge,p.effects]));
  if(version===2)assert.deepEqual(g.players[1].aiEasy,memory);
  const second=manager();let dump;rm.db={saveRooms:arr=>{dump=arr[0];return Promise.resolve();}};await rm.persistNow();await second._restoreOne(dump);assert.deepEqual(second.rooms[raw.code].game,g);rows.push({version,phase,restored:g.players.map(p=>p.aiLevel)});
 }
 checks.push('v0/v1/v2 restore at roll/rolled/move/action/fork is idempotent, preserving humans, RNG, health, items, pending movement, tokens and Easy memory');
 await assert.rejects(manager()._restoreOne({code:'BAD',aiLevelVersion:3}),/Unsupported/);checks.push('Unknown future snapshot contracts rejected');
 let saved;const history=manager({addMatch:m=>{saved=m;return Promise.resolve(m);}});room.game=E.createGame('medium',[{name:'Human',kind:'human'},{name:'Easy',kind:'ai',aiLevel:'easy'}],2,{seed:44});room.game.winner=1;room.seats=room.seats.slice(0,2);room.seats.forEach((s,i)=>{s.playerId=i;s.userId=i?null:'user';s.kind=i?'ai':'human';});history.recordMatch(room);assert.equal(saved.aiLevelVersion,2);assert.equal(saved.players[1].aiLevel,'easy');checks.push('New history retains bot levels and contract without rewriting old matches');
 const vm=require('node:vm'),context={module:{exports:{}}};vm.runInNewContext(fs.readFileSync('shared/data.js','utf8').replace('EASY_RELEASED = true','EASY_RELEASED = false'),context);const rollback=context.module.exports;assert(!rollback.AI_LEVELS.includes('easy'));assert.equal(rollback.migrateAiLevel('easy',2),'easy');assert.equal(rollback.migrateAiGame(room.game,2).players[1].aiLevel,'easy');checks.push('Rollback hides menu selection without changing existing version-2 Easy snapshots');
 assert.equal(D.DEFAULT_AI_LEVEL,'medium');checks.push('Takeover/default stays Medium');
 const runtime=manager();runtime.aiDelay=1;room.status='playing';room.game=E.createGame('medium',[{name:'Human',kind:'human'},{name:'Easy',kind:'ai',aiLevel:'easy'}],2,{seed:88});room.game.current=1;room.game.phase='action';room.seats[1].aiLevel='easy';room.seq=0;runtime.rooms[room.code]=room;
 runtime.scheduleAi(room);for(let i=0;i<100&&!room.game.players[1].aiEasy;i++)await new Promise(resolve=>setTimeout(resolve,2));assert(room.game.players[1].aiEasy);assert.equal(room.game.fortresses[0].type,'sunbud');checks.push('Real RoomManager AI tick dispatches Easy and persists turn memory through AI.apply');
 fs.writeFileSync('docs/ai/easy/contracts.json',JSON.stringify({source:archiveRules(),passed:true,release:D.EASY_RELEASED,checks,rows},null,2)+'\n');console.log('Baby/Easy contract regressions passed: '+checks.length);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
