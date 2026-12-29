const timing = require('./campaign-timing');
const R=require('./campaign-records');
const {transaction}=require('./pg-utils');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const PROGRESS=`user_id AS "userId",stage_id AS "stageId",solo_best AS "soloBest",coop_best AS "coopBest",
  solo_record AS "soloRecord",coop_record AS "coopRecord",unlocked_at::float8 AS "unlockedAt",updated_at::float8 AS "updatedAt"`;
const UNLOCK=`user_id AS "userId",bot_id AS "botId",stage_id AS "stageId",attempt_id AS "attemptId",unlocked_at::float8 AS "unlockedAt"`;
async function attempt(client,id){
  if(!UUID.test(id))throw R.error('invalid_attempt','Invalid attempt ID');
  const {rows:[row]}=await client.query('SELECT plan,status,result,receipt FROM gg_private.campaign_attempts WHERE id=$1 FOR UPDATE',[id]);
  if(!row)throw R.error('attempt_not_found','Campaign attempt not found');
  return row;
}
function install(Store){
  Store.prototype.getCampaignPlan=async function(id){if(!UUID.test(id))return null;const row=await this.one('SELECT plan FROM gg_private.campaign_attempts WHERE id=$1',[id]);return row?row.plan:null;};
  Store.prototype.getCampaignOverview=async function(userId){
    if(!UUID.test(userId))return {progress:[],unlockedBots:[]};
    // One statement/MVCC snapshot: do not mix pre-award progress with a
    // post-award unlock when a concurrent completion commits between reads.
    return this.one(`SELECT
      COALESCE((SELECT jsonb_agg(p ORDER BY p."stageId") FROM (SELECT ${PROGRESS} FROM gg_private.campaign_progress WHERE user_id=$1) p),'[]'::jsonb) AS progress,
      COALESCE((SELECT jsonb_agg(u ORDER BY u."botId") FROM (SELECT ${UNLOCK} FROM gg_private.bot_unlocks WHERE user_id=$1) u),'[]'::jsonb) AS "unlockedBots"`,[userId]);
  };
  Store.prototype.getCampaignProgress=async function(userId){
    if(!UUID.test(userId))return [];
    return this.many(`SELECT ${PROGRESS} FROM gg_private.campaign_progress WHERE user_id=$1 ORDER BY stage_id`,[userId]);
  };
  Store.prototype.listUnlockedBots=async function(userId){
    if(!UUID.test(userId))return [];
    return this.many(`SELECT ${UNLOCK} FROM gg_private.bot_unlocks WHERE user_id=$1 ORDER BY bot_id`,[userId]);
  };
  Store.prototype.getCampaignAttemptForUser=async function(id,userId){
    if(!UUID.test(id)||!UUID.test(userId))return null;
    const row=await this.one(`SELECT a.plan,a.status,a.result,a.receipt FROM gg_private.campaign_attempts a
      JOIN gg_private.campaign_attempt_players p ON p.attempt_id=a.id WHERE a.id=$1 AND p.user_id=$2`,[id,userId]);
    return R.ownAttempt(row,userId);
  };
  Store.prototype.checkCampaignStartAccess=async function(userId,partyIds,prerequisites) {
    return this.one(`
      SELECT
        (SELECT count(*) FROM gg_private.users WHERE id=ANY($2::uuid[])) = cardinality($2::uuid[]) AS "allAccounts",
        (SELECT count(*) FROM gg_private.campaign_progress
         WHERE user_id=$1 AND stage_id=ANY($3::text[]) AND GREATEST(solo_best,coop_best)>0)
          = cardinality($3::text[]) AS qualified
    `,[userId,partyIds,prerequisites]);
  };
  Store.prototype.createCampaignAttempt=async function(input) {
    const plan=await timing.span('attempt.validate',()=>R.validatePlan(input));
    const players=plan.roster.filter(player=>player.kind==='human');
    const userIds=players.map(player=>player.userId);
    const playerIds=players.map(player=>player.playerId);
    // A fresh attempt and all seats commit together in one statement. Retrying
    // a known UUID resolves the stored plan under lock before returning.
    const created=await timing.span('attempt.insert',()=>this.one(`
      WITH created AS (
        INSERT INTO gg_private.campaign_attempts(id,stage_id,stage_version,run_type,plan,created_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING
        RETURNING id,status
      ), participants AS (
        INSERT INTO gg_private.campaign_attempt_players(attempt_id,user_id,player_id)
        SELECT created.id,p.user_id,p.player_id
        FROM created CROSS JOIN unnest($7::uuid[],$8::integer[]) AS p(user_id,player_id)
      )
      SELECT status FROM created
    `,[plan.attemptId,plan.stageId,plan.stageVersion,plan.runType,JSON.stringify(plan),plan.createdAt,userIds,playerIds]));
    if(created)return {attemptId:plan.attemptId,status:created.status};
    return transaction(this.pool,async client=>{
      const row=await attempt(client,plan.attemptId);
      if(!R.same(row.plan,plan))throw R.error('attempt_conflict','Attempt ID is already pinned to another plan');
      await client.query(`INSERT INTO gg_private.campaign_attempt_players(attempt_id,user_id,player_id)
        SELECT $1,p.user_id,p.player_id FROM unnest($2::uuid[],$3::integer[]) AS p(user_id,player_id)
        ON CONFLICT(attempt_id,user_id) DO NOTHING`,[plan.attemptId,userIds,playerIds]);
      return {attemptId:plan.attemptId,status:row.status};
    });
  };
  Store.prototype.queueCampaignResult=async function(id,input){
    return transaction(this.pool,async client=>{
      const row=await attempt(client,id),result=R.validateResult(row.plan,input);
      if(row.result&&!R.sameResult(row.result,result))throw R.error('result_conflict','Terminal result already pinned');
      if(row.status==='playing')await client.query("UPDATE gg_private.campaign_attempts SET status='result_pending',result=$2 WHERE id=$1",[id,JSON.stringify(result)]);
      return {attemptId:id,status:row.status==='playing'?'result_pending':row.status};
    });
  };
  Store.prototype.completeCampaignAttempt=async function(id,input){
    if(input!==undefined)await this.queueCampaignResult(id,input);
    return transaction(this.pool,async client=>{
      const row=await attempt(client,id);
      if(row.receipt)return row.receipt;
      if(row.status!=='result_pending')throw R.error('result_not_pending','No durable terminal result');
      // Stable user lock order prevents concurrent overlapping co-op awards from
      // racing/MAX regressions or deadlocking in a different roster order.
      const ids=row.plan.roster.filter(p=>p.kind==='human').map(p=>p.userId).sort();
      await client.query('SELECT id FROM gg_private.users WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[ids]);
      const {rows:records}=await client.query(`SELECT ${PROGRESS} FROM gg_private.campaign_progress WHERE user_id=ANY($1::uuid[]) AND stage_id=$2`,[ids,row.plan.stageId]);
      const {rows:unlocked}=await client.query(`SELECT ${UNLOCK} FROM gg_private.bot_unlocks WHERE user_id=ANY($1::uuid[])`,[ids]);
      const award=R.award(row.plan,row.result,records,Date.now(),unlocked);
      for(const p of award.updates)await client.query(`INSERT INTO gg_private.campaign_progress(user_id,stage_id,solo_best,coop_best,solo_record,coop_record,unlocked_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,stage_id) DO UPDATE SET
        solo_best=GREATEST(campaign_progress.solo_best,EXCLUDED.solo_best),coop_best=GREATEST(campaign_progress.coop_best,EXCLUDED.coop_best),
        solo_record=CASE WHEN EXCLUDED.solo_best>campaign_progress.solo_best THEN EXCLUDED.solo_record ELSE campaign_progress.solo_record END,
        coop_record=CASE WHEN EXCLUDED.coop_best>campaign_progress.coop_best THEN EXCLUDED.coop_record ELSE campaign_progress.coop_record END,
        unlocked_at=COALESCE(campaign_progress.unlocked_at,EXCLUDED.unlocked_at),updated_at=GREATEST(campaign_progress.updated_at,EXCLUDED.updated_at)`,
      [p.userId,p.stageId,p.soloBest,p.coopBest,p.soloRecord?JSON.stringify(p.soloRecord):null,p.coopRecord?JSON.stringify(p.coopRecord):null,p.unlockedAt,p.updatedAt]);
      for(const p of award.receipt.players)await client.query('UPDATE gg_private.campaign_attempt_players SET earned=$3,color=$4 WHERE attempt_id=$1 AND user_id=$2',[id,p.userId,p.earned,p.color]);
      for(const u of award.unlocks)await client.query(`INSERT INTO gg_private.bot_unlocks(user_id,bot_id,stage_id,attempt_id,source_run_type,source_earned,unlocked_at)
        VALUES($1,$2,$3,$4,'solo',5,$5) ON CONFLICT(user_id,bot_id) DO NOTHING`,[u.userId,u.botId,u.stageId,u.attemptId,u.unlockedAt]);
      await client.query("UPDATE gg_private.campaign_attempts SET status='completed',receipt=$2,completed_at=$3 WHERE id=$1",[id,JSON.stringify(award.receipt),award.receipt.committedAt]);
      return award.receipt;
    });
  };
  Store.prototype.recoverCampaignResults=async function(){
    const rows=await this.many("SELECT id FROM gg_private.campaign_attempts WHERE status='result_pending' ORDER BY created_at,id");
    for(const {id} of rows)await this.completeCampaignAttempt(id);
    return rows.length;
  };
}
module.exports={install};
