const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {launch,connect,actionIntent}=require('../../scripts/campaign/test-harness'),AI=require('../../shared/ai'),R=require('../../shared/replay');
async function main(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp05-online-')),file=path.join(dir,'db.json');let server,clients=[];try{
  server=await launch({GG_DB_FILE:file});
  const response=await fetch(server.url+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'online@example.test',password:'Campaign-123',displayName:'Runner'})});assert.equal(response.status,201);const auth=await response.json();
  const headers={Authorization:'Bearer '+auth.accessToken},a=await connect(server.url,auth.accessToken);clients.push(a);
  a.send({t:'create_campaign',stageId:'campaign-baby',challengeIds:[],runType:'solo'});
  let room=await a.next(m=>m.t==='room'&&m.campaign);assert.equal(room.seats[0].userId,auth.user.id);assert.equal(room.campaign.runType,'solo');let state=await a.next('state');
  const code=room.code,attemptId=room.campaign.attemptId;assert.equal(state.game.targetLaps,5);
  // Disconnect/restart mid-stage; same account and token preserve exact state.
  const before=await server.call('state',{code});a.close();await new Promise(r=>setTimeout(r,30));await server.call('persist');await server.stop();
  const saved=JSON.parse(fs.readFileSync(file.replace('.json','.rooms.json'))).find(r=>r.code===code);assert.deepEqual(saved.game,before.game);
  server=await launch({GG_DB_FILE:file});const b=await connect(server.url,auth.accessToken);clients.push(b);b.send({t:'join_room',code,resumeToken:room.youToken});const resumed=await b.next('room');state=await b.next('state');assert.deepEqual(state.game,before.game);assert.equal(resumed.campaign.attemptId,attemptId);
  let transitions=0,intents=0;
  // Full authored Baby/Tiny/5-lap run. Human actions use the existing Medium
  // planner but travel through the PUBLIC intent protocol; no gameplay fixture.
  while(transitions++<10000){
    const g=state.game;if(g.winner!==null)break;
    if(g.current===0&&g.phase!=='move'){
      const action=AI.decide(g,{level:'medium'});b.send({t:'intent',...actionIntent(action)});intents++;
    }
    const next=await b.next(m=>(m.t==='state'||m.t==='step')&&m.seq>state.seq||m.t==='room'&&m.campaign?.result||m.t==='error');
    if(next.t==='error')throw Error(next.code+': '+next.msg);
    if(next.t==='room'){assert.notEqual(next.campaign.result.outcome,'interrupted','ordinary full run must not silently lose certification');continue;}
    state=next;
  }
  assert.notEqual(state.game.winner,null,'full run finishes');
  room=await b.next(m=>m.t==='room'&&m.campaign?.receipt);const receipt=room.campaign.receipt;
  assert.equal(receipt.outcome,state.game.winner===0?'won':'lost');assert.equal(receipt.earned,state.game.winner===0?1:0);
  const progress=await (await fetch(server.url+'/campaign/progress',{headers})).json();assert.equal(progress.progress.find(p=>p.stageId==='campaign-baby')?.soloBest||0,receipt.earned);
  b.send({t:'export_match'});const exported=(await b.next('match_export')).data;assert(exported.complete);let rebuilt=exported.initialState;for(const event of exported.events)rebuilt=R.applyEvent(rebuilt,event);assert.deepEqual(rebuilt,exported.finalState);
  b.send({t:'campaign_restart'});const restarted=await b.next(m=>m.t==='room'&&m.campaign?.attemptId!==attemptId);await b.next(m=>m.t==='state'&&m.seq===0);assert.notEqual(restarted.campaign.attemptId,attemptId);assert.equal(restarted.campaign.stageId,receipt.stageId);
  // Explicit boundary fixture: actual final Move crosses START in engine.
  await server.call('near-win',{code:restarted.code});b.send({t:'intent',a:'move'});const final=await b.next(m=>m.t==='room'&&m.campaign?.receipt);assert.equal(final.campaign.receipt.earned,1);
  const oldReceipt=await (await fetch(server.url+'/campaign/attempts/'+attemptId,{headers})).json();assert.equal(oldReceipt.attempt.receipt.attemptId,attemptId);
  b.send({t:'campaign_retry_result'});await new Promise(r=>setTimeout(r,20));const stored=await (await fetch(server.url+'/campaign/attempts/'+final.campaign.attemptId,{headers})).json();assert.deepEqual(stored.attempt.receipt,final.campaign.receipt);
  console.log(JSON.stringify({passed:true,map:'tiny',laps:5,fullRunWinner:state.game.winner,transitions,intents,replayEvents:exported.events.length,checks:['real auth/create/state/intents','exact process restart/resume','full authored run without fixture','engine outcome and account stars','complete replay reconstructs','new UUID on restart','real final engine move + idempotent receipt']},null,2));
 }finally{clients.forEach(c=>c.close());await server?.stop();fs.rmSync(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
