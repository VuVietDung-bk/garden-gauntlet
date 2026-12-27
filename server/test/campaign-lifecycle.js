// Full authored games over real HTTP/WS. No prerequisite/terminal/game-state
// fixtures. Hard controls the humans; separate passive runs prove boss losses.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{gzipSync}=require('node:zlib');
const {launch,connect,actionIntent}=require('../../scripts/campaign/test-harness'),AI=require('../../shared/ai'),Replay=require('../../shared/replay');
const pause=ms=>new Promise(r=>setTimeout(r,ms)),results=[],reportFile=process.env.GG_CAMPAIGN_LIFECYCLE_REPORT||'/tmp/gg-campaign-lifecycle.json';
async function main(){
 let server;const clients=[];try{
  server=await launch({GG_AI_MS:'1',GG_STEP_MS:'1',GG_RL_WS:'1000000'});const users=[];
  for(let i=0;i<3;i++){const r=await fetch(server.url+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'lifecycle'+i+'@example.test',password:'Campaign-lifecycle-123',displayName:'Runner '+i})});assert.equal(r.status,201);users.push(await r.json());}
  const catalog=await(await fetch(server.url+'/campaign/catalog')).json();
  const conn=async i=>{const c=await connect(server.url,users[i].accessToken);clients.push(c);return c;};
  const retire=c=>{c.close();c.messages.length=0;const i=clients.indexOf(c);if(i>=0)clients.splice(i,1);};
  const overview=async i=>await(await fetch(server.url+'/campaign/progress',{headers:{Authorization:'Bearer '+users[i].accessToken}})).json();
  async function play(stage,humans,{passive=false,refresh=false,restart=false}={}){
   const party=[];for(let i=0;i<humans;i++)party.push(await conn(i));let a=party[0],challengeIds=stage.id==='campaign-eris'?stage.challenges.map(c=>c.id):[];
   a.send({t:'create_campaign',stageId:stage.id,challengeIds,runType:humans===1?'solo':'coop'});let room=await a.next(m=>m.t==='room'&&m.campaign?.stageId===stage.id||m.t==='error');assert.notEqual(room.t,'error',JSON.stringify(room));
   if(humans>1){for(const c of party.slice(1)){c.send({t:'join_room',code:room.code});await c.next('room');}room=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').length===humans);for(const c of party)c.send({t:'campaign_ready',ready:true,revision:room.campaign.revision});room=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').every(s=>s.ready));a.send({t:'campaign_start',revision:room.campaign.revision});room=await a.next(m=>m.t==='room'&&m.status==='playing');}
   let state=await a.next('state'),attemptId=room.campaign.attemptId,steps=0,intents=0,didRefresh=false;const code=room.code;
   assert.equal(state.game.targetLaps,stage.settings.targetLaps);assert.equal(state.game.mapId,stage.mapId);assert.equal(state.game.players[1].profileId,stage.boss.profileId);
   while(state.game.winner===null&&steps++<30000){
    const g=state.game;
    if(refresh&&!didRefresh&&steps>10&&g.current===0&&g.phase==='action'){
     retire(a);await pause(30);const frozen=await server.call('state',{code});a=await conn(0);party[0]=a;a.send({t:'join_room',code,resumeToken:room.youToken});room=await a.next('room');state=await a.next('state');assert.equal(room.campaign.attemptId,attemptId);assert.deepEqual(state.game,frozen.game);didRefresh=true;continue;
    }
    if(g.players[g.current].kind==='human'&&g.phase!=='move'){
     const client=party[g.current===0?0:g.current-1],action=passive?{type:'endTurn'}:AI.decide(g,{level:'hard'});client.send({t:'intent',...actionIntent(action)});intents++;
    }
    const next=await a.next(m=>(m.t==='state'||m.t==='step')&&m.seq>state.seq||m.t==='room'&&m.campaign?.result||m.t==='error',30000);
    if(next.t==='error')throw Error(next.code+': '+next.msg);if(next.t==='room'){assert.notEqual(next.campaign.result.outcome,'interrupted');continue;}state=next;
    // The other humans are controlled from the host's authoritative stream.
    // Retain their account-specific result messages, not thousands of unused
    // full-state frames. This is test-client queue cleanup, not game pruning.
    for(const peer of party.filter(c=>c!==a))for(let i=peer.messages.length-1;i>=0;i--)if(['state','step'].includes(peer.messages[i].t))peer.messages.splice(i,1);
   }
   assert.notEqual(state.game.winner,null,'Full authored run must finish');if(refresh)assert(didRefresh);
   const saved=await a.next(m=>m.t==='room'&&m.campaign?.attemptId===attemptId&&m.campaign?.receipt,30000),receipt=saved.campaign.receipt;
   assert.equal(receipt.earned,state.game.winner===1?0:challengeIds.length+1);assert.equal(receipt.outcome,state.game.winner===1?'lost':'won');
   for(let i=1;i<party.length;i++){const own=await party[i].next(m=>m.t==='room'&&m.campaign?.receipt?.attemptId===attemptId);assert.equal(own.campaign.receipt.players[0].userId,users[i].user.id);assert.equal(own.campaign.receipt.earned,receipt.earned);}
   a.send({t:'export_match'});const replay=(await a.next('match_export',30000)).data;assert(replay.complete);let rebuilt=replay.initialState;for(const event of replay.events)rebuilt=Replay.applyEvent(rebuilt,event);assert.deepEqual(rebuilt,replay.finalState);
   assert.equal(replay.metadata.campaignResult.receipt.earned,receipt.earned);assert.equal(replay.metadata.campaign.stageVersion,stage.version);assert.deepEqual(replay.metadata.campaign.resolvedSnapshot.settings,stage.settings);
   for(const u of users)assert(!JSON.stringify(replay).includes(u.user.id));
   if(stage.id==='campaign-eris'&&humans===1&&receipt.earned===5){fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(path.join(path.dirname(reportFile),'eris-five-blue-full-match.json.gz'),gzipSync(JSON.stringify(replay)));}
   a.send({t:'campaign_retry_result'});await pause(5);const own=await(await fetch(server.url+'/campaign/attempts/'+attemptId,{headers:{Authorization:'Bearer '+users[0].accessToken}})).json();assert.deepEqual(own.attempt.receipt,receipt);
   if(restart){a.send({t:'campaign_restart'});const retry=await a.next(m=>m.t==='room'&&m.campaign?.attemptId&&m.campaign.attemptId!==attemptId);const fresh=await a.next(m=>m.t==='state'&&m.seq===0);assert.equal(fresh.game.turn,1);assert.equal(retry.campaign.stageId,stage.id);assert.equal(retry.campaign.challengeIds.length,challengeIds.length);a.send({t:'leave'});for(let i=0;i<100;i++){const r=await(await fetch(server.url+'/campaign/attempts/'+retry.campaign.attemptId,{headers:{Authorization:'Bearer '+users[0].accessToken}})).json();if(r.attempt.receipt){assert.equal(r.attempt.receipt.earned,0);break;}await pause(5);}}
   const entry={stageId:stage.id,humans,challengeIds,controller:passive?'pass every turn':'Hard through legal human intents',outcome:receipt.outcome,winner:state.game.winner,turns:state.game.turn,intents,transitions:replay.events.length,completeReplay:replay.complete,refresh:didRefresh,restart,earned:receipt.earned};results.push(entry);fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(reportFile,JSON.stringify({complete:false,scope:'Functional lifecycle, not an unbiased strength sample. Retrying a stage until one human win is intentional and every attempt is retained. No game or award fixtures.',results},null,2)+'\n');console.log(JSON.stringify(entry));party.forEach(retire);await pause(15);return entry;
  }
  // Earn prerequisites by actual full games, then unlock Eris with a real solo
  // all-four-challenge win. Every failed attempt remains in the functional log.
  for(const stage of catalog.catalog.stages){let won=false;for(let n=0;n<15&&!won;n++)won=(await play(stage,1,{refresh:true,restart:true})).outcome==='won';assert(won,'No real human-side win after 15 functional attempts: '+stage.id);}
  assert((await overview(0)).unlockedBots.some(b=>b.botId==='eris'));for(const i of [1,2])assert(!(await overview(i)).unlockedBots.some(b=>b.botId==='eris'));
  for(const stage of catalog.catalog.stages)assert.equal((await play(stage,1,{passive:true})).outcome,'lost');
  for(const humans of [2,3])for(const stage of catalog.catalog.stages)await play(stage,humans);
  assert(results.some(r=>r.humans>1&&r.winner!==null&&r.winner>1),'Natural non-host win');
  const report={complete:true,scope:'Functional lifecycle, all retries retained; not a strength sample. All authored maps/laps, solo win/loss, fresh UUID restart, refresh, 2/3-human full games, real solo five-blue Eris unlock, shared awards, privacy and exact replay; no game/award fixtures.',rules:catalog.rules.id,results};fs.writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');console.log('CP11 FULL LIFECYCLE PASS',results.length,'games',reportFile);
 }finally{clients.forEach(c=>c.close());await server?.stop();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
