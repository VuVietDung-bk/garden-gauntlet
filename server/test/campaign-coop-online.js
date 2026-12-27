// Real HTTP accounts/public WS, two-player complete run and three-player
// process restart with only one returning human. No near-win gameplay fixture.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {launch,connect,actionIntent}=require('../../scripts/campaign/test-harness'),AI=require('../../shared/ai'),Replay=require('../../shared/replay');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-coop-online-')),file=path.join(dir,'db.json');let server;const clients=[];
 try{
  server=await launch({GG_DB_FILE:file});const users=[];
  for(let i=0;i<3;i++){const r=await fetch(server.url+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'online-coop'+i+'@example.test',password:'Campaign-123',displayName:'Runner '+i})});assert.equal(r.status,201);users.push(await r.json());}
  const conn=async i=>{const c=await connect(server.url,users[i].accessToken);clients.push(c);return c;};
  let a=await conn(0),b=await conn(1),c=await conn(2);
  const catalog=(await(await fetch(server.url+'/campaign/catalog')).json()).catalog,stage=catalog.stages[0],ids=stage.challenges.map(c=>c.id);
  a.send({t:'create_campaign',stageId:stage.id,challengeIds:ids,runType:'coop'});let lobby=await a.next(m=>m.t==='room'&&m.campaign?.lobby),code=lobby.code;
  b.send({t:'join_room',code});await b.next('room');c.send({t:'join_room',code});await c.next('room');lobby=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').length===3);
  for(const p of [a,b,c])p.send({t:'campaign_ready',ready:true,revision:lobby.campaign.revision});lobby=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').every(s=>s.ready));a.send({t:'campaign_start',revision:lobby.campaign.revision});let started=await a.next(m=>m.t==='room'&&m.status==='playing'),state=await a.next('state');
  assert.equal(state.game.players[0].gold,54);assert.equal(state.game.players[1].gold,150);const attempt=started.campaign.attemptId;
  // Kill process after saving the live state without disconnecting all humans;
  // graceful all-client closure would correctly abandon an active co-op.
  a.close();await pause(40);await server.call('persist');const before=await server.call('state',{code});assert(before.game.players[0].petrified);await server.stop('SIGKILL');await pause(20);
  server=await launch({GG_DB_FILE:file});b=await conn(1);b.send({t:'join_room',code});started=await b.next('room');state=await b.next('state');assert.equal(started.campaign.attemptId,attempt);assert.equal(state.game.players.filter(p=>p.kind==='human'&&!p.petrified).length,1);
  for(const id of [0,2,3]){assert.equal(state.game.players[id].gold,before.game.players[id].gold);assert.deepEqual(state.game.players[id].items,before.game.players[id].items);}
  // The real boss now continues. Never refill init modifiers on account resume.
  for(let i=0;i<100;i++){const s=await server.call('state',{code});if(s.game.current===2){state={game:s.game};break;}await pause(10);}assert.equal(state.game.current,2);
  b.close();await pause(100);const receipt=await(await fetch(server.url+'/campaign/attempts/'+attempt,{headers:{Authorization:'Bearer '+users[0].accessToken}})).json();assert.equal(receipt.attempt.receipt.outcome,'abandoned');assert.equal(receipt.attempt.receipt.earned,0);
  // Fresh two-human lobby; full authored five-lap game through public intents.
  a=await conn(0);b=await conn(1);a.send({t:'create_campaign',stageId:stage.id,challengeIds:[],runType:'coop'});lobby=await a.next(m=>m.t==='room'&&m.campaign?.lobby);code=lobby.code;b.send({t:'join_room',code});await b.next('room');lobby=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').length===2);
  for(const p of [a,b])p.send({t:'campaign_ready',ready:true,revision:lobby.campaign.revision});lobby=await a.next(m=>m.t==='room'&&m.seats.filter(s=>s.kind==='human').every(s=>s.ready));a.send({t:'campaign_start',revision:lobby.campaign.revision});started=await a.next(m=>m.t==='room'&&m.status==='playing');state=await a.next('state');
  let steps=0,intents=0;
  while(state.game.winner===null&&steps++<12000){
   const g=state.game;if(g.players[g.current].kind==='human'&&g.phase!=='move'){const client=g.current===0?a:b;client.send({t:'intent',...actionIntent(AI.decide(g,{level:'medium'}))});intents++;}
   const next=await a.next(m=>(m.t==='state'||m.t==='step')&&m.seq>state.seq||m.t==='room'&&m.campaign?.result||m.t==='error');
   if(next.t==='error')throw Error(next.code+': '+next.msg);if(next.t==='room'){assert.notEqual(next.campaign.result.outcome,'interrupted');continue;}state=next;
  }
  assert.notEqual(state.game.winner,null);const saved=await a.next(m=>m.t==='room'&&m.campaign?.receipt);assert.equal(saved.campaign.receipt.earned,state.game.winner===1?0:1);
  const savedB=await b.next(m=>m.t==='room'&&m.campaign?.receipt);assert.equal(savedB.campaign.receipt.earned,saved.campaign.receipt.earned);assert.equal(savedB.campaign.receipt.players[0].userId,users[1].user.id);
  a.send({t:'export_match'});const replay=(await a.next('match_export')).data;assert(replay.complete);let rebuilt=replay.initialState;for(const event of replay.events)rebuilt=Replay.applyEvent(rebuilt,event);assert.deepEqual(rebuilt,replay.finalState);
  console.log(JSON.stringify({passed:true,checks:['three-human challenge start over public WS','process restart: one returning human resumes, others stay stone','no initial modifier duplicated','real boss continues','zero humans abandon immediately','full two-human Tiny/5-lap run without fixture','account-specific receipts and exact replay'],winner:state.game.winner,turns:state.game.turn,intents,replayEvents:replay.events.length},null,2));
 }finally{clients.forEach(c=>c.close());await server?.stop();fs.rmSync(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
