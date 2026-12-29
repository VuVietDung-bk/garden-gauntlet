// IPC-only integration harness; no test route is exposed by the application.
if(require.main===module&&process.send){
 const {loadCampaign}=require('../../server/campaign-loader');
 if(process.env.GG_CAMPAIGN_TEST_SOURCE)require('../../server/campaign-loader').loadCampaign=()=>loadCampaign({catalogPath:process.env.GG_CAMPAIGN_TEST_SOURCE});
 const app=require('../../server/index'),E=require('../../shared/engine');
 app.server.once('listening',()=>process.send({ready:true,url:'http://127.0.0.1:'+app.server.address().port}));
 process.on('message',async message=>{
  try{
   const rm=app.rooms,room=rm.rooms[message.code];let output;
   if(message.command==='grant-prerequisites'){
    const {randomUUID}=require('node:crypto');
    if(!await rm.db.findUserById(message.userId))throw Error('unknown fixture user');
    for(const stage of rm.campaignService.catalog.listStages().slice(0,4)){
     const plan=await rm.campaignService.prepareAttempt({attemptId:randomUUID(),createdAt:Date.now(),stageId:stage.id,challengeIds:[],runType:'solo',participants:[{userId:message.userId}],seed:19});
     await rm.db.createCampaignAttempt(plan);await rm.db.completeCampaignAttempt(plan.attemptId,{outcome:'won',winnerPlayerId:0,finishedAt:Date.now(),reason:'test-prerequisite-fixture'});
    }output=true;
   }else if(message.command==='expired-auth'){
    const auth=require('../../server/auth');
    if(!await rm.db.findUserById(message.userId))throw Error('unknown fixture user');
    output={
     accessToken:auth.sign({sub:message.userId,typ:'access'},rm.db.secret(),-60),
     refreshToken:auth.sign({sub:message.userId,typ:'refresh'},rm.db.secret(),-60)
    };
   }else if(message.command==='close-room'){
    if(!room)throw Error('missing test room');
    rm.destroyRoom(room);output=true;
   }else if(message.command==='state')output=room?{game:room.game,seq:room.seq,campaign:room.campaign,code:room.code}:null;
   else if(message.command==='persist'){await rm.persistNow();output=true;}
   else if(message.command==='near-win'){
    if(room.aiTimer){clearTimeout(room.aiTimer);room.aiTimer=null;}room.pumping=false;
    const id=message.player||0,g=JSON.parse(JSON.stringify(room.game)),p=g.players[id];
    p.tile=g.map.tiles.find(t=>t.out.includes(g.map.start)).id;p.laps=g.targetLaps-1;p.cpVisited=Object.fromEntries(g.map.checkpoints.map(id=>[id,true]));p.hp=p.maxHp;p.effects=[];
    g.current=id;g.phase='rolled';g.pending=null;g.dice=message.dice||1;g.chosenRoll=true;
    rm.recordReplay(room,room.game,{state:g,logs:[],combat:[]},{source:'test-fixture',action:{type:'test-final-position'}});room.game=g;room.seq++;
    rm.broadcast(room,'state',{game:g,seq:room.seq});if(id!==0)rm.drive(room);output={seq:room.seq};
   }else if(message.command==='fail-result'){
    rm._testComplete??=rm.db.completeCampaignAttempt.bind(rm.db);
    rm.db.completeCampaignAttempt=message.fail?async()=>{throw Object.assign(Error('injected outage'),{code:'ECONNREFUSED'});}:rm._testComplete;output=true;
   }else if(message.command==='fail-policy'){
    rm.AI={decide(){throw Error('injected test policy failure');},apply:require('../../shared/ai').apply};output=true;
   }else throw Error('unknown IPC command');
   process.send({id:message.id,output});
  }catch(error){process.send({id:message.id,error:error.message});}
 });
}
