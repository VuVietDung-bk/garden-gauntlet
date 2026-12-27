// Test-only worker. Parent kills this real process after the durable boundary.
const {Db}=require('../db'),{PostgresStore}=require('../db-postgres');
(async()=>{
 const {backend,target,attemptId,result,commit}=JSON.parse(process.env.GG_CAMPAIGN_CRASH_CASE);
 const db=backend==='pg'?new PostgresStore(target,{matchMax:5,avatarMax:200000}):new Db(target);
 await db.init();await db.queueCampaignResult(attemptId,result);
 if(commit)await db.completeCampaignAttempt(attemptId);
 process.send({durable:true});setInterval(()=>{},1000);
})().catch(e=>{console.error(e);process.exit(1);});
