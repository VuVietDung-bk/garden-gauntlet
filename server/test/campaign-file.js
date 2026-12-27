const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
process.env.GG_MATCH_MAX='5';
const {Db}=require('../db'),{suite}=require('./campaign-store-suite');
async function main(){
 await suite(new Db(':memory:'));console.log('Campaign memory: shared conformance passed');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp04-file-'));try{
  const file=path.join(dir,'db.json');
  fs.writeFileSync(file,JSON.stringify({schemaVersion:2,secret:'old-secret',users:[],maps:[],presets:[],matches:[],matchSeq:0}));
  const db=new Db(file);await db.init();const other=new Db(file);await other.init();
  const tools=await suite(db,other);const {users,prepare,result}=tools;
  assert.equal(db.secret(),'old-secret');assert.equal(JSON.parse(fs.readFileSync(file)).schemaVersion,2);
  const pending=await prepare(3,'solo',[users[1]]);await db.queueCampaignResult(pending.attemptId,result(pending));
  const rename=fs.renameSync;
  fs.renameSync=function(a,b){if(b===db.campaignFile)throw Object.assign(Error('disk full'),{code:'ENOSPC'});return rename(a,b);};
  try{await assert.rejects(db.completeCampaignAttempt(pending.attemptId),{code:'ENOSPC'});}
  finally{fs.renameSync=rename;}
  assert.equal((await other.getCampaignAttemptForUser(pending.attemptId,users[1].id)).status,'result_pending');
  assert.equal((await other.getCampaignProgress(users[1].id)).find(p=>p.stageId==='campaign-baby').soloBest,3,'failed award changes nobody');
  const restart=new Db(file);await restart.init();const recovered=await restart.completeCampaignAttempt(pending.attemptId);
  assert.equal(recovered.earned,4);assert.equal((await restart.getCampaignProgress(users[1].id)).find(p=>p.stageId==='campaign-baby').soloBest,4);
  const afterCommit=new Db(file);await afterCommit.init();assert.deepEqual(await afterCommit.completeCampaignAttempt(pending.attemptId),recovered);
  for(let i=0;i<8;i++)await db.addMatch({mapId:'tiny',players:[{userId:users[0].id,slot:0}]});
  assert.equal((await db.listMatchesForUser(users[0].id,100)).length,5);assert.deepEqual(await db.completeCampaignAttempt(pending.attemptId),recovered);assert.equal((await db.listUnlockedBots(users[0].id)).length,1);
  const {crashAtBoundary}=require('./campaign-crash');
  for(const commit of [false,true]){
    const p=await prepare(2,'solo',[users[2]]);
    await crashAtBoundary({backend:'file',target:file,attemptId:p.attemptId,result:result(p),commit});
    const afterCrash=new Db(file);await afterCrash.init();const receipt=await afterCrash.completeCampaignAttempt(p.attemptId);
    assert.equal(receipt.earned,3);assert.deepEqual(await afterCrash.completeCampaignAttempt(p.attemptId),receipt);
  }
  // A failed first terminal write cannot claim pending/saved.
  const notQueued=await prepare(0);fs.renameSync=function(a,b){if(b===db.campaignFile)throw Object.assign(Error('io error'),{code:'EIO'});return rename(a,b);};
  try{await assert.rejects(db.completeCampaignAttempt(notQueued.attemptId,result(notQueued)),{code:'EIO'});}finally{fs.renameSync=rename;}
  assert.equal((await db.getCampaignAttemptForUser(notQueued.attemptId,users[0].id)).status,'playing');
  // Actual shipped Eris unlock: failed atomic replacement cannot expose five
  // blue stars without its entitlement, or an entitlement without the receipt.
  const eris=await prepare(4,'solo',[users[1]],'campaign-eris');await db.queueCampaignResult(eris.attemptId,result(eris));
  fs.renameSync=function(a,b){if(b===db.campaignFile)throw Object.assign(Error('disk full at Eris award'),{code:'ENOSPC'});return rename(a,b);};
  try{await assert.rejects(db.completeCampaignAttempt(eris.attemptId),{code:'ENOSPC'});}finally{fs.renameSync=rename;}
  assert.equal((await other.getCampaignProgress(users[1].id)).find(p=>p.stageId==='campaign-eris').soloBest,0);assert(!(await other.listUnlockedBots(users[1].id)).some(b=>b.botId==='eris'));assert.equal((await other.getCampaignAttemptForUser(eris.attemptId,users[1].id)).status,'result_pending');
  const erisRestart=new Db(file);await erisRestart.init();const erisReceipt=await erisRestart.completeCampaignAttempt(eris.attemptId);assert.equal(erisReceipt.players[0].unlockBotId,'eris');assert.equal((await erisRestart.getCampaignProgress(users[1].id)).find(p=>p.stageId==='campaign-eris').soloBest,5);assert.equal((await erisRestart.listUnlockedBots(users[1].id)).filter(b=>b.botId==='eris').length,1);assert.deepEqual(await db.completeCampaignAttempt(eris.attemptId),erisReceipt);
  const original=fs.readFileSync(db.campaignFile,'utf8');fs.writeFileSync(db.campaignFile,'{broken');
  await assert.rejects(new Db(file).init(),/JSON/);assert.equal(fs.readFileSync(db.campaignFile,'utf8'),'{broken');fs.writeFileSync(db.campaignFile,original);
  console.log('Campaign file: v2 defaults, concurrent instances, atomic failure, SIGKILL before/after award commit, pending restart, lost reply, corrupt file rejection passed');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
