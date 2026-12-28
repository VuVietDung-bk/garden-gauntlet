const timing = require('./campaign-timing');
const {randomUUID}=require('node:crypto'),C=require('../shared/campaign'),R=require('./campaign-records'),protocol=require('./protocol'),Appearance=require('../shared/appearance'),Replay=require('../shared/replay');
const copy=R.copy,deny=(code,msg)=>{throw R.error(code,msg);};
const member=(room,id)=>room.seats.some(s=>s.kind==='human'&&s.userId===id);
function install(Rooms){
 Rooms.prototype.campaignTransition=function(room,action,apply){
  const before=room.game,captured=Replay.capture(this.E,()=>apply(before));if(captured.state===before)return false;
  this.recordReplay(room,before,captured,{source:'campaign',action});room.game=captured.state;room.seq++;this.touch(room);this.broadcast(room,'state',{game:room.game,seq:room.seq});return true;
 };
 Rooms.prototype.campaignCanHost=async function(userId,stage){const records=await timing.span('host.progress',()=>this.db.getCampaignProgress(userId));return stage.prerequisites.every(id=>records.some(p=>p.stageId===id&&Math.max(p.soloBest,p.coopBest)>=1));};
 Rooms.prototype.campaignLobbyCatalog=async function(room){
  if(room._campaignCatalog)return room._campaignCatalog;
  const l=room.campaign.lobby,embedded=l.source.maps||{};
  if(!R.same(l.rules,this.campaignService.catalog.rules))deny('incompatible_rules','This lobby uses unavailable rules. Create a new group.');
  return room._campaignCatalog=await C.loadCatalog(l.source,{maps:Object.fromEntries(Object.entries(l.mapSources).filter(([id])=>!Object.hasOwn(embedded,id))),rules:l.rules});
 };
 Rooms.prototype.setCampaignLobbyDefinition=function(room,catalog,stageId,ids){
  const stage=catalog.getStage(stageId),resolved=catalog.resolve(stageId,ids);
  if(!catalog.availability(stageId,ids,this.campaignService.runtime,'coop').playable)deny('unsupported_runtime','The selected challenges are unavailable.');
  if(!this.campaignBossAvailable({resolved}))deny('boss_unavailable','This stage boss is unavailable.');
  const revision=(room.campaign.lobby?.revision||0)+1;
  room.campaign={lobby:{stageId,challengeIds:resolved.selectedChallengeIds,revision,source:catalog.source,mapSources:catalog.mapSources,rules:catalog.rules},saveStatus:'lobby'};
  room._campaignCatalog=catalog;room._campaignResolved=resolved;room._campaignStage=stage;room._campaignHostQualified=true;
  room.mapId=stage.mapId;room.targetLaps=stage.settings.targetLaps;room.config=copy(stage.settings);room.aiTakeover=false;
  Object.assign(room.seats[1],{kind:'ai',name:stage.name,aiLevel:stage.boss.aiLevel,profileId:stage.boss.profileId,profileVersion:stage.boss.profileVersion,ready:true,connId:null,userId:null,avatar:stage.boss.profileId==='eris'?'profile:eris':Appearance.botAvatar(this.D.AI_LEVELS.indexOf(stage.boss.aiLevel))});
  room.seats.filter(s=>s.kind==='human').forEach(s=>s.ready=false);
 };
 Rooms.prototype.resetCampaignReady=function(room){room.campaign.lobby.revision++;room.seats.filter(s=>s.kind==='human').forEach(s=>s.ready=false);};
 Rooms.prototype.createCampaignLobby=async function(ws,msg,previous,catalog){
  if(this.roomOf(ws)&&this.roomOf(ws)!==previous)deny('already_in_room','Leave your current room first.');
  if(!this.campaignService.runtime.coop)deny('unsupported_runtime','Co-op is unavailable.');
  const active=Object.values(this.rooms).find(r=>r!==previous&&r.campaign&&member(r,ws.userId)&&r.status!=='ended');
  if(active)throw Object.assign(R.error('campaign_active','Resume your existing Campaign.'),{roomCode:active.code});
  const creator=ws.userId;catalog=catalog||this.campaignService.catalog;const stage=catalog.getStage(msg.stageId);
  if(!await this.campaignCanHost(ws.userId,stage))deny('stage_locked','Complete the prerequisite stages before hosting.');
  if(ws.userId!==creator||Object.values(this.rooms).some(r=>r!==previous&&r.campaign&&member(r,creator)&&r.status!=='ended'))deny('campaign_busy','A Campaign is already open for this account.');
  if(ws.readyState!==1)deny('connection_lost','Reconnect before creating a group.');
  const room={code:this.genCode(),status:'lobby',hostConnId:ws.connId,seats:this.makeSeats(),conns:new Map(),spectators:new Map(),game:null,seed:null,seq:0,actionLog:[],createdAt:Date.now(),lastActivity:Date.now(),campaign:{},allowSpectators:true,aiTakeover:false};
  Object.assign(room.seats[0],{kind:'human',connId:ws.connId,resumeToken:randomUUID()});this.identify(room.seats[0],ws,{});
  this.setCampaignLobbyDefinition(room,catalog,msg.stageId,msg.challengeIds||[]);
  if(previous)this.detachCampaign(ws,previous,true);
  this.rooms[room.code]=room;this._campaignUsed=true;this.attach(ws,room,0);this.touch(room);this.broadcastRoom(room);return room;
 };
 Rooms.prototype.joinCampaignLobby=function(ws,msg,room){
  if(!ws.userId){protocol.error(ws,'unauthorized','Sign in to join a Campaign group.');return true;}
  if(this.roomOf(ws)&&this.roomOf(ws)!==room){protocol.error(ws,'already_in_room','Leave your current room first.');return true;}
  let seat=room.seats.find(s=>s.kind==='human'&&s.userId===ws.userId);
  const replacesHost=!!seat&&room.hostConnId===seat.connId;
  if(msg.resumeToken&&(!seat||msg.resumeToken!==seat.resumeToken)){protocol.error(ws,'cannot_resume','That resume token is invalid.');return true;}
  if(!seat){
   const active=Object.values(this.rooms).find(r=>r!==room&&r.campaign&&member(r,ws.userId)&&r.status!=='ended');
   if(active){protocol.error(ws,'already_in_campaign','Finish or leave your other Campaign first.');return true;}
   seat=room.seats.find(s=>s.slot!==1&&s.kind==='open');if(!seat){protocol.error(ws,'room_full','The group already has three human players.');return true;}
   Object.assign(seat,{kind:'human',resumeToken:randomUUID(),ready:false});this.identify(seat,ws,{});this.resetCampaignReady(room);
  }else if(seat.connId!==null&&seat.connId!==ws.connId){const old=room.conns.get(seat.connId);if(old){old.roomCode=null;old.slot=null;protocol.error(old,'seat_reclaimed','Your seat was resumed elsewhere.');}room.conns.delete(seat.connId);}
  seat.connId=ws.connId;seat.ready=false;this.attach(ws,room,seat.slot);if(room.hostConnId===null||replacesHost)room.hostConnId=ws.connId;
  this.refreshCampaignHost(room);this.touch(room);this.broadcastRoom(room);return true;
 };
 Rooms.prototype.detachCampaignLobby=function(ws,room,leaving=false){
  const seat=this.seatOf(ws,room);room.conns.delete(ws.connId);ws.roomCode=null;ws.slot=null;
  if(seat){seat.connId=null;seat.ready=false;if(leaving){const pal=this.paletteSeat(seat.slot);Object.assign(seat,{kind:'open',userId:null,resumeToken:null,playerId:null,...pal});this.resetCampaignReady(room);}}
  if(room.hostConnId===ws.connId)room.hostConnId=room.seats.find(s=>s.kind==='human'&&s.connId!==null)?.connId??null;
  if(!room.seats.some(s=>s.kind==='human')){this.destroyRoom(room);return true;}
  this.refreshCampaignHost(room);this.touch(room);this.broadcastRoom(room);if(!room.conns.size)this.scheduleReap(room);return true;
 };
 Rooms.prototype.refreshCampaignHost=function(room){
  const id=room.hostConnId,host=room.seats.find(s=>s.connId===id),revision=room.campaign.lobby.revision;room._campaignHostQualified=false;
  if(!host)return;
  this.campaignCanHost(host.userId,room._campaignStage).then(ok=>{if(this.rooms[room.code]===room&&room.hostConnId===id&&room.campaign.lobby?.revision===revision){room._campaignHostQualified=ok;this.broadcastRoom(room);}}).catch(()=>{});
 };
 Rooms.prototype.campaignLobbyView=function(room,ws){
  const l=room.campaign.lobby,stage=room._campaignStage,resolved=room._campaignResolved;
  return {lobby:true,stageId:l.stageId,stageName:stage.name,mapName:room._campaignCatalog.maps[stage.mapId].name,runType:'coop',revision:l.revision,
   challengeIds:l.challengeIds,challenges:resolved.selectedChallenges,stageOptions:room._campaignCatalog.listStages().map(s=>({id:s.id,name:s.name})),
   challengeOptions:stage.challenges,hostQualified:room._campaignHostQualified===true,saveStatus:'lobby',prerequisites:stage.prerequisites,boss:stage.boss};
 };
 Rooms.prototype.handleCampaignLobby=function(ws,msg){
  if(!['campaign_ready','campaign_config','campaign_start','campaign_reorder'].includes(msg.t))return false;
  if(ws._campaignBusy){protocol.error(ws,'campaign_busy','Wait for the previous request.');return true;}
  ws._campaignBusy=true;this._campaignTasks??=new Set();
  const task=timing.run(msg.t,timing.id(msg),()=>Promise.resolve().then(async()=>{
   const room=this.roomOf(ws),seat=room&&this.seatOf(ws,room);
   if(!room?.campaign?.lobby||!seat||seat.userId!==ws.userId)deny('not_in_lobby','Join the Campaign lobby first.');
   const allowed={campaign_ready:['t','ready','revision'],campaign_config:['t','stageId','challengeIds'],campaign_start:['t','revision'],campaign_reorder:['t','fromSlot','toSlot']}[msg.t];
   if(Object.keys(msg).some(k=>!allowed.includes(k)))deny('bad_campaign_request','Unsupported Campaign lobby field.');
   if(msg.t==='campaign_ready'){
    if(typeof msg.ready!=='boolean'||msg.revision!==room.campaign.lobby.revision)deny('stale_ready','The group changed; review the rules and ready again.');
    seat.ready=msg.ready;this.touch(room);this.broadcastRoom(room);return;
   }
   if(room.hostConnId!==ws.connId)deny('not_host','Only the host can change/start this group.');
   if(msg.t==='campaign_reorder'){
    const from=room.seats[msg.fromSlot],to=room.seats[msg.toSlot];
    if(!from||!to||from.kind!=='human'||to.kind!=='human'||from===to)deny('bad_seat','Only human seats can be reordered.');
    this.reorder(ws,msg);this.resetCampaignReady(room);this.touch(room);this.broadcastRoom(room);return;
   }
   const catalog=await timing.span('lobby.catalog',()=>this.campaignLobbyCatalog(room)),stageId=msg.stageId||room.campaign.lobby.stageId,stage=catalog.getStage(stageId),revision=room.campaign.lobby.revision;
   if(!await this.campaignCanHost(ws.userId,stage))deny('stage_locked','This host must complete the prerequisite stages.');
   if(this.rooms[room.code]!==room||room.status!=='lobby'||room.hostConnId!==ws.connId||room.campaign.lobby.revision!==revision)deny('lobby_changed','The group changed.');
   if(msg.t==='campaign_config'){this.setCampaignLobbyDefinition(room,catalog,stageId,msg.challengeIds===undefined?room.campaign.lobby.challengeIds:msg.challengeIds);this.touch(room);this.broadcastRoom(room);return;}
   const humans=room.seats.filter(s=>s.kind==='human');
   if(msg.revision!==revision)deny('stale_ready','Review the current rules before starting.');
   if(humans.length<2||humans.length>3)deny('need_humans','Co-op needs two or three human accounts.');
   if(!humans.every(s=>s.connId!==null&&s.ready))deny('not_ready','All humans must be connected and ready.');
   for(const human of humans)if(!await timing.span('lobby.account',()=>this.db.findUserById(human.userId)))deny('unknown_account','A player account is unavailable.');
   return this.createCampaign(ws,{stageId,challengeIds:room.campaign.lobby.challengeIds,runType:'coop'},null,catalog,room);
  }).catch(error=>protocol.error(ws,error.code||'campaign_error',error.code?error.message:'Campaign request failed.')).finally(()=>{ws._campaignBusy=false;this._campaignTasks.delete(task);}));
  this._campaignTasks.add(task);return true;
 };
 Rooms.prototype.restartCampaignLobby=async function(ws,room,catalog){
  const previous=room.campaign.plan,humans=room.seats.filter(s=>s.kind==='human'&&s.connId!==null),sockets=humans.map(s=>room.conns.get(s.connId));
  const lobby=await this.createCampaignLobby(ws,{stageId:previous.stageId,challengeIds:previous.selectedChallengeIds,runType:'coop'},room,catalog);
  for(const other of sockets)if(other!==ws){other.roomCode=null;other.slot=null;this.joinCampaignLobby(other,{},lobby);}return lobby;
 };
 Rooms.prototype.restoreCampaignLobby=async function(data){
  const room={...data,hostConnId:null,conns:new Map(),spectators:new Map(),seats:data.seats.map(s=>({...s,connId:null,ready:s.kind==='ai'}))};
  try{const catalog=await timing.span('lobby.catalog',()=>this.campaignLobbyCatalog(room));this.setCampaignLobbyDefinition(room,catalog,data.campaign.lobby.stageId,data.campaign.lobby.challengeIds);}catch(_){return false;}
  this.rooms[room.code]=room;this._campaignUsed=true;this.scheduleReap(room,this.restoreGraceMs);return true;
 };
}
module.exports={install};
