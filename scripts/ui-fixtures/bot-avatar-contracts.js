// Identity regression: portraits follow bots rather than palette/turn position.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const D=require('../../shared/data');
const E=require('../../shared/engine');
const AI=require('../../shared/ai');
const A=require('../../shared/appearance');
const {Db}=require('../../server/db');
const Rooms=require('../../server/rooms');
require('../../server/maps-loader').loadMaps(D,require('../../shared/maps'));
function manager(db){const r=new Rooms({D,E,AI,db});r.drive=()=>{};r.scheduleReap=()=>{};return r;}
async function main(){
 const db=new Db(':memory:'),rooms=manager(db),frames=[];
 const photo='data:image/png;base64,human-photo-preserved';
 const host={connId:1,readyState:1,send:raw=>frames.push(JSON.parse(raw))};
 rooms.createRoom(host,{mapId:'medium',name:'Human with a photo',avatar:photo,config:{randomOrder:true}});
 const room=rooms.roomOf(host);
 for(const slot of [1,2,3])rooms.lobbySet(host,{targetSlot:slot,seatKind:'ai',slot:{aiLevel:D.AI_LEVELS[slot-1]},aiLevelVersion:D.AI_LEVEL_VERSION,clientAiLevelVersion:D.AI_LEVEL_VERSION});
 const original=Object.fromEntries(room.seats.filter(s=>s.kind==='ai').map(s=>[s.name,s.avatar]));
 assert.equal(new Set(Object.values(original)).size,3);assert(Object.values(original).every(x=>A.botId(x)));
 rooms.reorder(host,{fromSlot:1,toSlot:3});
 assert.deepEqual(Object.fromEntries(room.seats.filter(s=>s.kind==='ai').map(s=>[s.name,s.avatar])),original);
 const bot=room.seats.find(s=>s.kind==='ai');const portrait=bot.avatar;
 rooms.lobbySet(host,{targetSlot:bot.slot,seatKind:'ai',slot:{aiLevel:'hard'},aiLevelVersion:D.AI_LEVEL_VERSION,clientAiLevelVersion:D.AI_LEVEL_VERSION});assert.equal(bot.avatar,portrait);
 room.seats[0].ready=true;room.config.randomOrder=true;rooms.newSeed=()=>20261215;
 const originalRandom=Math.random;try{Math.random=()=>.1;rooms.start(host,{});}finally{Math.random=originalRandom;}
 assert.equal(room.status,'playing');assert.notEqual(room.seats[0].playerId,0,'fixture must actually shuffle');
 for(const seat of room.seats.filter(s=>s.kind==='ai'))assert.equal(room.game.players[seat.playerId].avatar,original[seat.name]);
 assert.equal(room.seats[0].avatar,photo);
 await rooms.persistNow();const snapshot=structuredClone(db.loadRooms());
 const reloaded=manager(db);await reloaded.restore(snapshot);const restored=reloaded.rooms[room.code];
 assert.deepEqual(restored.game,JSON.parse(JSON.stringify(room.game)));assert.equal(restored.seats[0].avatar,photo);
 const viewer={connId:7,readyState:1,send:()=>{}};reloaded.spectate(viewer,{code:room.code});
 for(const seat of reloaded.roomView(restored).seats.filter(s=>s.kind==='ai'))assert.equal(seat.avatar,original[seat.name]);
 restored.game.current=restored.seats[0].playerId;assert.equal(reloaded.needsAI(restored),true);assert.equal(restored.seats[0].avatar,photo);assert.equal(restored.game.players[restored.game.current].kind,'human');
 const legacy=structuredClone(snapshot);for(const seat of legacy[0].seats.filter(s=>s.kind==='ai')){seat.avatar=D.PLAYERS[seat.slot].avatar;legacy[0].game.players[seat.playerId].avatar=seat.avatar;}
 const old=manager(new Db(':memory:'));await old.restore(legacy);const migrated=old.rooms[room.code];
 assert.equal(new Set(migrated.seats.filter(s=>s.kind==='ai').map(s=>s.avatar)).size,3);
 assert.equal(migrated.seats[0].avatar,photo);
 const strip=x=>{const c=structuredClone(x);c.players.forEach(p=>delete p.avatar);return c;};assert.deepEqual(strip(migrated.game),strip(legacy[0].game));
 const four=[0,1,2,3].map(slot=>({slot,kind:'ai',avatar:'🌱'}));A.assignBotAvatars(four);assert.equal(new Set(four.map(s=>s.avatar)).size,4);
 const report={passed:true,checks:['Three online bots have distinct botanical IDs','Reorder preserves character while palette remains on slot','Difficulty change preserves avatar','Forced turn-order shuffle preserves slot-to-player portrait','Save/restore preserves complete game and human photo','Spectator sees same identities','Medium takeover retains human identity','Legacy emoji bots receive unique portraits without changing gameplay fields','Four same-level local bots can have four unique portraits'],portraits:original};
 const file=process.env.GG_AVATAR_CONTRACT_REPORT||'docs/design/U09/identity-contracts.json';fs.mkdirSync(require('node:path').dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
