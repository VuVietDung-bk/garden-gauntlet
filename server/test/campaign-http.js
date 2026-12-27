const assert=require('node:assert/strict'),http=require('node:http'),{randomUUID}=require('node:crypto');
const {createRest}=require('../rest'),auth=require('../auth'),{loadCampaign}=require('../campaign-loader');
async function httpSuite(db){
 const users=[];for(let i=0;i<2;i++)users.push(await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Reader'}));
 const {catalog}=await loadCampaign(),plan=await catalog.snapshot({attemptId:randomUUID(),createdAt:Date.now(),stageId:'campaign-baby',challengeIds:[],runType:'coop',participants:users.map(u=>({userId:u.id})),seed:13});
 await db.createCampaignAttempt(plan);await db.queueCampaignResult(plan.attemptId,{outcome:'won',winnerPlayerId:0,finishedAt:Date.now()});
 const rest=createRest(db),server=http.createServer((req,res)=>rest.handle(req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 const get=(url,user=users[0],method='GET')=>fetch(base+url,{method,headers:user?{Authorization:'Bearer '+auth.accessToken(user,db.secret())}:{}});
 try{
  assert.equal((await get('/campaign/progress',null)).status,401);
  const response=await get('/campaign/progress?userId='+users[1].id);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.deepEqual(await response.json(),{progress:[],unlockedBots:[]});
  for(const method of ['POST','PUT','PATCH','DELETE'])for(const path of ['/campaign/progress','/campaign/attempts/'+plan.attemptId])assert.equal((await get(path,users[0],method)).status,405);
  const pending=await (await get('/campaign/attempts/'+plan.attemptId)).json();assert.equal(pending.attempt.status,'result_pending');assert.equal(pending.attempt.receipt,null);
  await db.completeCampaignAttempt(plan.attemptId);
  const own=await (await get('/campaign/attempts/'+plan.attemptId,users[1])).json();assert.equal(own.attempt.receipt.players.length,1);assert.equal(own.attempt.receipt.players[0].userId,users[1].id);assert(!JSON.stringify(own).includes(users[0].id));assert(!JSON.stringify(own).includes('catalogSnapshot'));
  const solo=await catalog.snapshot({attemptId:randomUUID(),createdAt:Date.now(),stageId:'campaign-baby',challengeIds:[catalog.getStage('campaign-baby').challenges[0].id],runType:'solo',participants:[{userId:users[0].id}],seed:15});
  await db.createCampaignAttempt(solo);await db.completeCampaignAttempt(solo.attemptId,{outcome:'won',winnerPlayerId:0,finishedAt:Date.now()});
  const a=await(await get('/campaign/progress?userId='+users[1].id,users[0])).json(),b=await(await get('/campaign/progress?userId='+users[0].id,users[1])).json();
  assert.equal(a.progress.find(p=>p.stageId==='campaign-baby').soloBest,2);assert.equal(b.progress.find(p=>p.stageId==='campaign-baby').soloBest,0,'Query parameters cannot select another account');
  const stranger=await db.createUser({email:randomUUID()+'@example.test',passHash:'h',salt:'s',displayName:'Other'});
  assert.equal((await get('/campaign/attempts/'+plan.attemptId,stranger)).status,404);
  assert.equal((await get('/campaign/attempts/not-a-uuid')).status,404);
  const progress=await (await get('/campaign/progress?userId='+users[0].id,stranger)).json();assert.deepEqual(progress.progress,[]);
  const read=db.getCampaignOverview;db.getCampaignOverview=async()=>{throw Error('database unavailable');};
  try{assert.equal((await get('/campaign/progress')).status,500);}finally{db.getCampaignOverview=read;}
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module){const {Db}=require('../db');httpSuite(new Db(':memory:')).then(()=>console.log('Campaign HTTP PASS: auth, own-account reads/receipts, pending status, no public writes, failure is not saved.')).catch(e=>{console.error(e);process.exitCode=1;});}
module.exports={httpSuite};
