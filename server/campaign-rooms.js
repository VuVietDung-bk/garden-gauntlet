const timing = require('./campaign-timing');
const Profiles=require('../shared/bot-profiles');
// Campaign room lifecycle. Normal lobby games retain their existing rules.
const {randomUUID}=require('node:crypto');
const C=require('../shared/campaign'),R=require('./campaign-records'),protocol=require('./protocol');
const Appearance=require('../shared/appearance'),Replay=require('../shared/replay');
const Rules=require('../shared/campaign-rules');
const copy=R.copy;
const deny=(code,message)=>{throw R.error(code,message);};
function exact(message,keys){if(!message||Object.keys(message).some(k=>!keys.includes(k)))deny('bad_campaign_request','Send only stage ID, challenge IDs and run type.');}
function account(room){return room.campaign.plan?.roster.find(p=>p.kind==='human').userId||room.seats.find(s=>s.kind==='human')?.userId;}
function member(room,userId){return room.campaign.plan?room.campaign.plan.roster.some(p=>p.kind==='human'&&p.userId===userId):room.seats.some(s=>s.kind==='human'&&s.userId===userId);}
function install(Rooms){
  Rooms.prototype.campaignConnected=function(room){return room.seats.some(s=>s.kind==='human'&&s.connId!==null&&room.conns.has(s.connId));};
  Rooms.prototype.campaignBossAvailable=function(plan){const boss=plan.resolved.boss,p=Profiles.get(boss.profileId);return !!p&&p.version===boss.profileVersion&&this.campaignService.runtime.profiles.includes(p.id)&&Profiles.available(this.profileOptions()).some(q=>q.id===p.id);};
  Rooms.prototype.handleCampaign=function(ws,msg){
    if(this.handleCampaignLobby(ws,msg))return true;
    if(!['create_campaign','resume_campaign','campaign_restart','campaign_retry_result'].includes(msg.t))return false;
    if(ws._campaignBusy){protocol.error(ws,'campaign_busy','A Campaign request is already in progress.');return true;}
    ws._campaignBusy=true;
    this._campaignTasks??=new Set();
    const task=timing.run(msg.t,timing.id(msg),()=>Promise.resolve().then(async()=>{
      if(!ws.userId||!this.db||!await timing.span('request.account',()=>this.db.findUserById(ws.userId)))deny('unauthorized','Sign in to play Campaign.');
      if(msg.t==='create_campaign'){
        exact(msg,['t','stageId','challengeIds','runType']);
        return this.createCampaign(ws,msg);
      }
      if(msg.t==='resume_campaign'){
        exact(msg,['t']);
        const room=Object.values(this.rooms).find(r=>r.campaign&&member(r,ws.userId)&&r.status!=='ended')||
          Object.values(this.rooms).filter(r=>r.campaign&&member(r,ws.userId)).sort((a,b)=>b.createdAt-a.createdAt)[0];
        if(!room)deny('no_campaign','No Campaign is waiting to resume.');
        return this.joinCampaign(ws,{},room);
      }
      exact(msg,['t']);const room=this.roomOf(ws);
      if(!room?.campaign||!member(room,ws.userId))deny('not_in_campaign','Join your Campaign first.');
      if(msg.t==='campaign_retry_result'){if(!room.campaign.terminal)deny('not_finished','This stage has not finished.');return this.finishCampaign(room);}
      if(room.status!=='ended'||!room.campaign.receipt)deny('result_not_saved','Wait for the result to save before restarting.');
      if(room.campaign.plan.runType==='coop'&&room.hostConnId!==ws.connId)deny('not_host','Only the host can prepare the next co-op run.');
      // Retry retains the pinned stage configuration, with a fresh UUID/seed.
      await this.campaignService.restoreAttempt(room.campaign.plan);
      const pinned=room.campaign.plan,embedded=pinned.catalogSnapshot.maps||{};
      const catalog=await C.loadCatalog(pinned.catalogSnapshot,{maps:Object.fromEntries(Object.entries(pinned.mapSources).filter(([id])=>!Object.hasOwn(embedded,id))),rules:pinned.rulesSnapshot});
      if(pinned.runType==='coop')return this.restartCampaignLobby(ws,room,catalog);
      return this.createCampaign(ws,{stageId:pinned.stageId,challengeIds:pinned.selectedChallengeIds,runType:pinned.runType},room,catalog);
    }).catch(error=>{
      protocol.send(ws,'error',{code:error.code||'campaign_error',msg:error.name==='CampaignError'||error.code?error.message:'Could not start Campaign. Please try again.',
        ...(error.roomCode?{roomCode:error.roomCode}:{})});
    }).finally(()=>{ws._campaignBusy=false;this._campaignTasks.delete(task);}));
    this._campaignTasks.add(task);
    return true;
  };
  Rooms.prototype.createCampaign=async function(ws,msg,previous,catalog,partyRoom){
    if(!this.campaignService)deny('campaign_unavailable','Campaign is unavailable.');
    if(this.roomOf(ws)&&this.roomOf(ws)!==previous&&this.roomOf(ws)!==partyRoom)deny('already_in_room','Leave your current room first.');
    if(msg.runType==='coop'&&!partyRoom)return this.createCampaignLobby(ws,msg,previous,catalog);
    const userId=ws.userId;this._campaignStartingUsers??=new Set();
    if(this._campaignStartingUsers.has(userId))deny('campaign_busy','A Campaign is already being prepared.');
    const active=Object.values(this.rooms).find(r=>r!==previous&&r!==partyRoom&&r.campaign&&member(r,userId)&&r.status!=='ended');
    if(active)throw Object.assign(R.error('campaign_active','Resume your existing Campaign.'),{roomCode:active.code});
    this._campaignStartingUsers.add(userId);
    try{
      catalog=catalog||this.campaignService.catalog;
      const stage=catalog.getStage(msg.stageId),selection=msg.challengeIds===undefined?[]:msg.challengeIds;
      const party=partyRoom?partyRoom.seats.filter(s=>s.kind==='human').sort((a,b)=>a.slot-b.slot):null;
      const revision=partyRoom?.campaign.lobby.revision;
      const spec={attemptId:randomUUID(),createdAt:Date.now(),stageId:stage.id,challengeIds:selection,runType:msg.runType,participants:party?party.map(s=>({userId:s.userId})):[{userId}],seed:this.newSeed()};
      // Gate mode and handler support BEFORE preparing any live state/DB attempt.
      const availability=catalog.availability(stage.id,selection,this.campaignService.runtime,msg.runType);
      if(!availability.playable)deny('unsupported_runtime','This mode or challenge is not available yet.');
      if (party && this.db.checkCampaignStartAccess) {
        const access = await timing.span('start.accountAndProgress', () =>
          this.db.checkCampaignStartAccess(userId, party.map(seat => seat.userId), stage.prerequisites));
        if (!access.allAccounts) deny('unknown_account', 'A player account is unavailable.');
        if (!access.qualified) deny('stage_locked', 'Earn a star in each prerequisite stage first.');
      } else {
        const known = party ? await timing.span('start.accounts', () =>
          Promise.all(party.map(seat => this.db.findUserById(seat.userId)))) : [];
        if (known.some(user => !user)) deny('unknown_account', 'A player account is unavailable.');
        if (!await this.campaignCanHost(userId, stage)) deny('stage_locked', 'Earn a star in each prerequisite stage first.');
      }
      timing.counter('partySize',spec.participants.length);
      const plan=await timing.span('plan.prepare',()=>catalog.prepareAttempt(spec,this.campaignService.runtime));
      timing.counter('mapTiles',plan.mapSnapshot.tiles.length);
      if(!this.campaignBossAvailable(plan))deny('boss_unavailable','This stage boss is unavailable.');
      if(ws.readyState!==1||ws.userId!==userId||this.shuttingDown)deny('connection_lost','Reconnect before starting a stage.');
      if(partyRoom && (partyRoom.campaign.lobby.revision!==revision||partyRoom.hostConnId!==ws.connId||party.some(s=>!s.ready||s.connId===null)))deny('lobby_changed','The group changed; everyone must ready again.');
      const room={code:partyRoom?partyRoom.code:this.genCode(),hostConnId:ws.connId,status:'playing',mapId:plan.resolved.mapId,
        targetLaps:plan.resolved.settings.targetLaps,config:copy(plan.resolved.settings),aiTakeover:false,allowSpectators:true,
        seats:this.makeSeats(),game:null,seed:plan.seed,seq:0,actionLog:[],conns:new Map(),spectators:new Map(),createdAt:plan.createdAt,lastActivity:Date.now(),
        campaign:{plan,starting:true,saveStatus:'playing',terminal:null,receipt:null,petrified:{},ownedUpkeepTicks:{},offlineDeadline:null}};
      const human=room.seats[0];Object.assign(human,{kind:'human',userId,connId:ws.connId,ready:true,playerId:0,resumeToken:randomUUID()});this.identify(human,ws,{});
      Object.assign(room.seats[1],{kind:'ai',name:stage.name,aiLevel:stage.boss.aiLevel,profileId:stage.boss.profileId,profileVersion:stage.boss.profileVersion,playerId:1,ready:true,avatar:stage.boss.profileId==='eris'?'profile:eris':Appearance.botAvatar(this.D.AI_LEVELS.indexOf(stage.boss.aiLevel))});
      if(party)party.forEach((source,i)=>{const slot=i===0?0:i+1;Object.assign(room.seats[slot],{kind:'human',userId:source.userId,name:source.name,avatar:source.avatar,connId:source.connId,ready:true,playerId:slot,resumeToken:source.resumeToken||randomUUID()});});
      const players=room.seats.filter(s=>s.kind==='human'||s.kind==='ai').map(s=>({name:s.name,color:s.color,accent:s.accent,avatar:String(s.avatar).startsWith('data:')?this.paletteSeat(s.slot).avatar:s.avatar,kind:s.kind,aiLevel:s.aiLevel,profileId:s.profileId||undefined,profileVersion:s.profileVersion||undefined}));
      timing.span('game.initialize', () => {
        const game=this.E.createGame(room.mapId,players,room.targetLaps,{...room.config,seed:plan.seed},plan.mapSnapshot);
        room.game=this.E.runUpkeep(Rules.initialize(game,plan));
        room.replay=this.newReplay(room);
      });
      await timing.span('attempt.create',()=>this.db.createCampaignAttempt(plan));
      if(partyRoom && (partyRoom.campaign.lobby.revision!==revision||partyRoom.hostConnId!==ws.connId||party.some(s=>!s.ready||s.connId===null))){await this.db.completeCampaignAttempt(plan.attemptId,{outcome:'interrupted',winnerPlayerId:null,finishedAt:Date.now(),reason:'lobby-changed'});deny('lobby_changed','The group changed; everyone must ready again.');}
      this._campaignUsed=true;this.rooms[room.code]=room;
      if(previous)this.detachCampaign(ws,previous,true);
      if(ws.readyState!==1||ws.userId!==userId){human.connId=null;await this.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'disconnected-before-start'});return;}
      if(ws.spectateCode)this.stopSpectating(ws);
      if(party){if(partyRoom.reapTimer)clearTimeout(partyRoom.reapTimer);for(const seat of room.seats.filter(s=>s.kind==='human'))this.attach(partyRoom.conns.get(seat.connId),room,seat.slot);}else this.attach(ws,room,0);
      try {
        await this.persistCampaignStart(room);
      } catch (error) {
        for (const connection of room.conns.values()) {
          if (connection !== ws) protocol.error(connection,'campaign_start_failed','The stage could not be saved. Return to the catalogue to try again.');
        }
        room.campaign.closeAfterSave=true;
        this.interruptCampaign(room,'initial-snapshot-failed');
        throw error;
      }
      if(room.campaign.terminal)return;
      room.campaign.starting=false;this.touch(room);this.broadcastRoom(room);
      this.broadcast(room,'state',{game:room.game,seq:room.seq});this.drive(room);
    }finally{this._campaignStartingUsers.delete(userId);}
  };
  Rooms.prototype.joinCampaign=function(ws,msg,room){
    if(room.campaign.lobby)return this.joinCampaignLobby(ws,msg,room);
    const seat=room.seats.find(s=>s.kind==='human'&&s.userId===ws.userId);
    if(!ws.userId||!seat){protocol.error(ws,'campaign_seat_owned','Sign in to the account that started this Campaign.');return true;}
    if(msg.resumeToken&&msg.resumeToken!==seat.resumeToken){protocol.error(ws,'cannot_resume','That resume token is not valid.');return true;}
    if(this.roomOf(ws)&&this.roomOf(ws)!==room){protocol.error(ws,'already_in_room','Leave your current room first.');return true;}
    if(room.campaign.starting&&room.campaign.terminal){
      protocol.error(ws,'campaign_start_failed','The stage could not be saved. Return to the catalogue to try again.');
      return true;
    }
    const replacesHost=room.hostConnId===seat.connId;
    if(seat.connId!==null&&seat.connId!==ws.connId){const old=room.conns.get(seat.connId);if(old){old.roomCode=null;old.slot=null;protocol.error(old,'seat_reclaimed','Your Campaign was resumed in another connection.');}room.conns.delete(seat.connId);}
    if(ws.spectateCode)this.stopSpectating(ws);
    seat.connId=ws.connId;if(room.hostConnId===null||replacesHost)room.hostConnId=ws.connId;this.attach(ws,room,seat.slot);room.campaign.offlineDeadline=null;
    // Store ownership/tick state independently of connection IDs. CP07 owns the
    // skip/upkeep engine; a single returning human releases the restore wait.
    if(room.campaign.plan.runType==='coop'){room.campaign.restoreWait=false;this.campaignTransition(room,{type:'participation',playerId:seat.playerId,petrified:false},g=>this.E.setParticipation(g,seat.playerId,false));}
    this.touch(room);
    if(room.campaign.starting)return true;
    this.broadcastRoom(room);protocol.send(ws,'state',{game:room.game,seq:room.seq});
    if(room.campaign.terminal&&!room.campaign.receipt)this.finishCampaign(room);else this.drive(room);
    return true;
  };
  Rooms.prototype.campaignView=function(room,ws){
    if(room.campaign.lobby)return this.campaignLobbyView(room,ws);
    const c=room.campaign,plan=c.plan;
    const own=R.ownAttempt({plan,status:c.saveStatus,result:c.terminal,receipt:c.receipt},ws?.userId);
    return {attemptId:plan.attemptId,stageId:plan.stageId,stageName:plan.resolved.name,runType:plan.runType,boss:plan.resolved.boss,
      challengeIds:plan.selectedChallengeIds,saveStatus:c.saveStatus,result:c.terminal,receipt:own?.receipt||null,
      paused:!this.campaignConnected(room)||!!c.terminal,petrified:copy(c.petrified),offlineDeadline:c.offlineDeadline,challenges:plan.resolved.selectedChallenges,roles:plan.roster.map(p=>({playerId:p.playerId,side:p.side})),stageVersion:plan.stageVersion};
  };
  Rooms.prototype.interruptCampaign=function(room,reason){return this.finishCampaign(room,{outcome:'interrupted',winnerPlayerId:null,finishedAt:Date.now(),reason});};
  Rooms.prototype.finishCampaign=function(room,result){
    if(room.campaign.receipt)return Promise.resolve(room.campaign.receipt);
    if(room._campaignFinishPromise)return room._campaignFinishPromise;
    const c=room.campaign;
    if(!c.terminal)c.terminal=R.validateResult(c.plan,result||R.resultForGame(c.plan,room.game));
    if(room.aiTimer){clearTimeout(room.aiTimer);room.aiTimer=null;}
    room._campaignFinishPromise=timing.run('campaign_result',undefined,async()=>{
      const savingAt=performance.now();
      c.saveStatus='saving';this.broadcastRoom(room);
      try{
        // Keep the terminal game in live_rooms until its own durable queue is
        // written. File snapshots use strict fsync/rename for Campaign rooms.
        await this.persistNow();
        await timing.span('result.queue',()=>this.db.queueCampaignResult(c.plan.attemptId,c.terminal));c.queued=true;
        const receipt=await timing.span('result.commit',()=>this.db.completeCampaignAttempt(c.plan.attemptId));
        c.receipt=receipt;c.saveStatus='saved';room.status='ended';
        timing.counter('resultSavedMs',Math.round((performance.now()-savingAt)*100)/100);
        this.broadcastRoom(room);this.broadcast(room,'ended',{winnerSlot:room.game.winner===null?null:this.slotOfPlayer(room,room.game.winner)});
        if(room.game.winner!==null)this.recordMatch(room);
        await this.persistNow();
        if(c.closeAfterSave)this.destroyRoom(room);else if(!this.campaignConnected(room))this.scheduleCampaignReap(room);
        return receipt;
      }catch(error){
        if(c.receipt){this.schedulePersist();if(c.closeAfterSave)this.destroyRoom(room);else if(!this.campaignConnected(room))this.scheduleCampaignReap(room);return c.receipt;}
        c.saveStatus='error';this.broadcastRoom(room);this.schedulePersist();
        if(!this.shuttingDown&&!room.campaignRetryTimer){room.campaignRetryTimer=setTimeout(()=>{room.campaignRetryTimer=null;this.finishCampaign(room);},1500);room.campaignRetryTimer.unref?.();}
        return null;
      }finally{room._campaignFinishPromise=null;}
    });return room._campaignFinishPromise;
  };
  Rooms.prototype.leaveCampaign=function(ws,room){
    if(room.campaign.lobby)return this.detachCampaignLobby(ws,room,true);
    if(room.campaign.plan.runType==='solo'){
      if(!room.campaign.terminal&&room.status==='playing')this.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'left-stage'});
      room.campaign.closeAfterSave=true;
    }
    this.detachCampaign(ws,room);return true;
  };
  Rooms.prototype.detachCampaign=function(ws,room,restarting=false){
    if(room.campaign.lobby)return this.detachCampaignLobby(ws,room,restarting);
    const seat=this.seatOf(ws,room);room.conns.delete(ws.connId);ws.roomCode=null;ws.slot=null;
    if(seat)seat.connId=null;
    if(room.hostConnId===ws.connId)room.hostConnId=room.seats.find(s=>s.kind==='human'&&s.connId!==null)?.connId??null;
    if(room.aiTimer){clearTimeout(room.aiTimer);room.aiTimer=null;}
    if(restarting||room.campaign.receipt&&room.campaign.closeAfterSave){this.destroyRoom(room);return;}
    if(room.campaign.plan.runType==='coop'&&!room.campaign.terminal&&room.status==='playing'){
      room.pumpEpoch=(room.pumpEpoch||0)+1;room.pumping=false;
      if(seat)this.campaignTransition(room,{type:'participation',playerId:seat.playerId,petrified:true},g=>this.E.setParticipation(g,seat.playerId,true));
      if(!this.campaignConnected(room)){room.campaign.closeAfterSave=true;this.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'all-humans-offline'});return;}
      this.touch(room);this.broadcastRoom(room);this.drive(room);return;
    }
    this.touch(room);this.broadcastRoom(room);
    if(!this.campaignConnected(room))this.scheduleCampaignReap(room);
  };
  Rooms.prototype.scheduleCampaignReap=function(room,ms){
    if(room.reapTimer)return;
    const c=room.campaign,rules=c.plan.catalogSnapshot.rules;
    const duration=ms||rules.solo.reconnectGraceSeconds*1000;
    c.offlineDeadline=c.offlineDeadline||Date.now()+duration;
    room.reapTimer=setTimeout(()=>{
      room.reapTimer=null;
      if(this.campaignConnected(room))return;
      if(c.receipt){this.destroyRoom(room);return;}
      c.closeAfterSave=true;
      if(c.terminal)this.finishCampaign(room);else this.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'reconnect-timeout'});
    },Math.max(1,c.offlineDeadline-Date.now()));room.reapTimer.unref?.();this.schedulePersist();
  };
  Rooms.prototype.restoreCampaign=async function(data){
    if(data.campaign.lobby)return this.restoreCampaignLobby(data);
    if(!this.campaignService||!this.db)throw Error('Campaign restore needs its catalogue and database');
    const saved=copy(data.campaign),persisted=await this.db.getCampaignPlan(saved.plan?.attemptId);
    if(!persisted)return false;
    const owner=persisted.roster.find(p=>p.kind==='human').userId;
    // A completed DB receipt wins over any older room snapshot (lost reply).
    const stored=await this.db.getCampaignAttemptForUser(saved.plan.attemptId,owner);
    if(!stored)return false;
    const interrupted=async reason=>{await this.db.completeCampaignAttempt(saved.plan.attemptId,{outcome:'interrupted',winnerPlayerId:null,finishedAt:Date.now(),reason});return false;};
    if(stored.status==='completed')return false;
    if(!R.same(persisted,saved.plan))return interrupted('inconsistent-plan');
    let plan;try{plan=await this.campaignService.restoreAttempt(saved.plan);}catch(error){return interrupted('incompatible-rules');}
    if(!this.campaignBossAvailable(plan))return interrupted('boss-unavailable');
    if(!this.campaignService.runtime[plan.runType])return interrupted('unsupported-runtime');
    // Use pinned catalogue for the old stage; today's JSON can change/remove it.
    if(plan.resolved.selectedChallenges.some(c=>c.modifiers.some(m=>typeof this.campaignService.runtime.modifiers[m.type]!=='function')))return interrupted('unsupported-challenge');
    const game=data.game?copy(data.game):null,expectedConfig={...this.D.CONFIG,...plan.resolved.settings,seed:plan.seed};
    try{if(game)Profiles.validateGame(game);}catch(error){return interrupted('incompatible-profile');}
    if(!game||game.mapId!==plan.resolved.mapId||!R.same(game.map,plan.mapSnapshot)||!R.same(game.config,expectedConfig)||data.seed!==plan.seed||data.targetLaps!==plan.resolved.settings.targetLaps||
      game.targetLaps!==plan.resolved.settings.targetLaps||game.gameMode!=='race'||game.aiLevelVersion!==plan.aiLevelVersion||!Array.isArray(game.players)||!Array.isArray(data.seats)||game.players.length!==plan.roster.length||!plan.roster.every(p=>{
        const seat=data.seats.find(s=>s.playerId===p.playerId),actor=game.players[p.playerId];
        return actor&&actor.id===p.playerId&&actor.kind===p.kind&&seat&&seat.kind===p.kind&&(p.kind==='human'?seat.userId===p.userId:seat.aiLevel===p.aiLevel&&actor.aiLevel===p.aiLevel&&Profiles.resolve(actor).id===p.profileId&&Profiles.resolve(actor).version===(p.profileVersion||1));
      })||!Rules.matches(game,plan))return interrupted('inconsistent-snapshot');
    const room={...data,game,campaign:saved,config:copy(plan.resolved.settings),hostConnId:null,aiTakeover:false,
      conns:new Map(),spectators:new Map(),seats:data.seats.map(s=>({...s,connId:null})),lastActivity:Date.now()};
    room.campaign.plan=copy(plan);room.campaign.starting=false;room.campaign.offlineDeadline=null;
    room.campaign.petrified=room.campaign.petrified||{};room.campaign.ownedUpkeepTicks=room.campaign.ownedUpkeepTicks||{};
    for(const seat of room.seats){if(seat.userId){const user=await this.db.findUserById(seat.userId);if(!user)return interrupted('missing-account');seat.avatar=user.avatar||this.paletteSeat(seat.slot).avatar;}else if(seat.kind==='ai')seat.avatar=seat.profileId==='eris'?'profile:eris':Appearance.botAvatar(this.D.AI_LEVELS.indexOf(seat.aiLevel));}
    this._campaignUsed=true;this.rooms[room.code]=room;
    if(plan.runType==='coop'){room.campaign.restoreWait=true;for(const p of plan.roster.filter(p=>p.kind==='human'))this.campaignTransition(room,{type:'participation',playerId:p.playerId,petrified:true},g=>this.E.setParticipation(g,p.playerId,true));}
    if(saved.terminal||game.winner!==null){await this.finishCampaign(room,saved.terminal||undefined);return true;}
    this.scheduleCampaignReap(room,(plan.runType==='coop'?plan.catalogSnapshot.rules.coOp:plan.catalogSnapshot.rules.solo).restoreGraceSeconds*1000);
    return true;
  };
  require('./campaign-lobby').install(Rooms);
  const oldSend=Rooms.prototype.sendRoom;
  Rooms.prototype.sendRoom=function(ws,room){
    if(!room.campaign)return oldSend.call(this,ws,room);
    const seat=room.seats.find(s=>s.connId===ws.connId);
    protocol.send(ws,'room',{...this.roomView(room),campaign:this.campaignView(room,ws),youSlot:seat?.slot??null,youToken:seat?.resumeToken??null});
  };
  const oldReap=Rooms.prototype.scheduleReap;
  Rooms.prototype.scheduleReap=function(room,ms){return room.campaign&&!room.campaign.lobby?this.scheduleCampaignReap(room,ms):oldReap.call(this,room,ms);};
  const oldDestroy=Rooms.prototype.destroyRoom;
  Rooms.prototype.destroyRoom=function(room){
    if(room.campaign&&!room.campaign.lobby&&!room.campaign.receipt){room.campaign.closeAfterSave=true;if(!room.campaign.terminal)this.finishCampaign(room,{outcome:'abandoned',winnerPlayerId:null,finishedAt:Date.now(),reason:'room-closed'});else this.finishCampaign(room);return;}
    if(room.campaignRetryTimer)clearTimeout(room.campaignRetryTimer);return oldDestroy.call(this,room);
  };
  const oldShutdown=Rooms.prototype.shutdown;
  Rooms.prototype.shutdown=async function(){const persisted=oldShutdown.call(this);await persisted;await Promise.all([...(this._campaignTasks||[])]);await Promise.all(Object.values(this.rooms).map(r=>r._campaignFinishPromise).filter(Boolean));return this.persistNow();};
}
module.exports={install};
