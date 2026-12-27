// CP12 release switch and fail-closed boot. Uses only memory and local ports.
const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {loadCampaign}=require('../campaign-loader'),{Db}=require('../db'),Rooms=require('../rooms');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai');
const {launch,connect}=require('../../scripts/campaign/test-harness');
async function main(){
 const on=await loadCampaign({enabled:true}),off=await loadCampaign({enabled:false});assert.equal(off.runtime.solo,false);assert.equal(off.runtime.coop,false);assert.deepEqual(off.runtime.profiles,on.runtime.profiles);assert.deepEqual(off.catalog.identity,on.catalog.identity);
 const db=new Db(':memory:');await db.init();const user=await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Switch'}),ws={connId:1,userId:user.id,userName:user.displayName,readyState:1,send(){}},manager=new Rooms({D,E,AI,db,campaign:on});manager.drive=()=>{};
 await manager.createCampaign(ws,{stageId:'campaign-baby',challengeIds:[],runType:'solo'});await manager.persistNow();const saved=JSON.parse(JSON.stringify(db.loadRooms())),id=manager.roomOf(ws).campaign.plan.attemptId;await manager.shutdown();
 const disabled=new Rooms({D,E,AI,db,campaign:off});assert.equal(await disabled.restore(saved),0);const receipt=(await db.getCampaignAttemptForUser(id,user.id)).receipt;assert.equal(receipt.outcome,'interrupted');assert.equal(receipt.earned,0);assert.deepEqual(await db.listUnlockedBots(user.id),[]);await disabled.shutdown();
 let server,client;try{
  server=await launch({GG_CAMPAIGN_ENABLED:'false'});const catalogue=await(await fetch(server.url+'/campaign/catalog')).json();assert.equal(catalogue.runtime.solo,false);assert.equal(catalogue.runtime.coop,false);assert(catalogue.runtime.profiles.includes('eris'));
  const response=await fetch(server.url+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'switch@example.test',password:'Release-check-123',displayName:'Release'})});assert.equal(response.status,201);const auth=await response.json();client=await connect(server.url,auth.accessToken);
  for(const runType of ['solo','coop']){client.send({t:'create_campaign',stageId:'campaign-baby',challengeIds:[],runType});assert.equal((await client.next('error')).code,'unsupported_runtime');}
  client.send({t:'create_room',mapId:'tiny'});const room=await client.next('room');assert.equal(room.status,'lobby');assert.equal((await fetch(server.url+'/health')).status,200);
  const progress=await(await fetch(server.url+'/campaign/progress',{headers:{Authorization:'Bearer '+auth.accessToken}})).json();assert.deepEqual(progress,{progress:[],unlockedBots:[]});
 }finally{client?.close();await server?.stop();}
 // The HTTP server must never listen if migration/recovery fails. Inject only
 // Db.init in a child; normal server boot ordering and error handler stay real.
 const code="const http=require('http');http.Server.prototype.listen=function(){process.exit(9)};const {Db}=require('./server/db');Db.prototype.init=async()=>{throw Error('injected migration failure')};require('./server/index');";
 const child=spawnSync(process.execPath,['-e',code],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8',env:{...process.env,PORT:'0',GG_DB_FILE:':memory:',GG_PG_URL:'',DATABASE_URL:''}});assert.equal(child.status,1);assert(child.stderr.includes('injected migration failure'));assert(!child.stdout.includes('online server:'));
 console.log('CP12 RELEASE PASS: explicit capability switch, HTTP/WS new-run denial, zero-award restore, ordinary rooms preserved, DB failure before listen.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
