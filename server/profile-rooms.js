// Account ownership is checked at both selection and Start. The client cache
// only controls presentation; a message can never grant a profile entitlement.
const Profiles=require('../shared/bot-profiles'),protocol=require('./protocol');
function install(Rooms){
 Rooms.prototype.profileOptions=function(){return{hardEnabled:this.hardEnabled,erisEnabled:this.erisEnabled};};
 Rooms.prototype.profileChoices=function(room){const host=room.conns.get(room.hostConnId);return Profiles.choices(room.config?.gameMode||'race',host?._unlockedBots||[],this.profileOptions());};
 Rooms.prototype.profileTask=function(ws,work){
  if(ws._profileBusy){protocol.error(ws,'profile_busy','Wait for the previous bot request.');return true;}
  ws._profileBusy=true;this._profileTasks??=new Set();
  const task=Promise.resolve().then(work).catch(e=>protocol.error(ws,e.code||'profile_error',e.code?e.message:'Could not check bot ownership.')).finally(()=>{ws._profileBusy=false;this._profileTasks.delete(task);});this._profileTasks.add(task);return true;
 };
 Rooms.prototype.authorizeProfiles=async function(ws,room){
  if(!ws.userId||!this.db?.listUnlockedBots)throw Object.assign(Error('Unlock Eris with five Solo blue stars.'),{code:'bot_locked'});
  const userId=ws.userId,ids=(await this.db.listUnlockedBots(userId)).map(p=>p.botId);
  if(this.shuttingDown||ws.userId!==userId||this.roomOf(ws)!==room||room.status!=='lobby'||room.hostConnId!==ws.connId)throw Object.assign(Error('The account, room or host changed.'),{code:'not_host'});
  ws._unlockedBots=ids;
  return ids;
 };
 const set=Rooms.prototype.lobbySet;
 Rooms.prototype.lobbySet=function(ws,msg){
  const id=msg.slot?.profileId;if(!id||!Profiles.get(id)?.unlockStageId)return set.call(this,ws,msg);
  const room=this.roomOf(ws);if(!room||room.hostConnId!==ws.connId||room.campaign){protocol.error(ws,'not_host','Only a normal lobby host can choose this bot.');return true;}
  return this.profileTask(ws,async()=>{const ids=await this.authorizeProfiles(ws,room);if(!ids.includes(id))throw Object.assign(Error('Win Eris solo with five blue stars to unlock this bot.'),{code:'bot_locked'});ws._profileGrant=id;try{return set.call(this,ws,msg);}finally{delete ws._profileGrant;}});
 };
 const start=Rooms.prototype.start;
 Rooms.prototype.start=function(ws,msg){
  const room=this.roomOf(ws);if(!room||!room.seats.some(s=>s.kind==='ai'&&s.profileId==='eris'))return start.call(this,ws,msg);
  return this.profileTask(ws,async()=>{const ids=await this.authorizeProfiles(ws,room);if(!ids.includes('eris'))throw Object.assign(Error('This host has not unlocked Eris.'),{code:'bot_locked'});return start.call(this,ws,msg);});
 };
 const shutdown=Rooms.prototype.shutdown;
 Rooms.prototype.shutdown=async function(){const saved=shutdown.call(this);await Promise.allSettled([...(this._profileTasks||[])]);await saved;return this.persistNow();};
}
module.exports={install};
