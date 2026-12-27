// Requires an explicitly disposable PG instance; creates/drops its own databases.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Client}=require('pg'),{PostgresStore}=require('../db-postgres'),{migrate}=require('../migrations');
const {suite}=require('./campaign-store-suite'),{httpSuite}=require('./campaign-http'),{crashAtBoundary}=require('./campaign-crash');
const url=process.env.GG_TEST_PG_URL,ssl=process.env.GG_PG_SSL==='false'?false:{rejectUnauthorized:false};
async function isolated(admin,run){
 const name='gg_campaign_'+randomUUID().replaceAll('-','');await admin.query('CREATE DATABASE '+name);const target=new URL(url);target.pathname='/'+name;
 const client=new Client({connectionString:target.href,ssl}),stores=[];
 const store=()=>{const db=new PostgresStore(target.href,{matchMax:5,avatarMax:200000});stores.push(db);return db;};
 try{await client.connect();await run({client,store,target:target.href});}finally{await Promise.all(stores.map(s=>s.close()));await client.end();await admin.query('DROP DATABASE '+name+' WITH (FORCE)');}
}
async function denied(client,sql){for(const role of ['anon','authenticated','service_role']){await client.query('SET ROLE '+role);try{await assert.rejects(client.query(sql),{code:'42501'});}finally{await client.query('RESET ROLE');}}}
async function main(){
 if(!url)throw Error('Set GG_TEST_PG_URL to a disposable PostgreSQL instance');
 const admin=new Client({connectionString:url,ssl});await admin.connect();
 try{
  await admin.query("DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF; IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF; IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF; END $$");
  await isolated(admin,async({client,store,target})=>{
   const db=store(),other=store();await Promise.all([db.init(),other.init()]);
   assert.deepEqual((await client.query('SELECT version FROM gg_private.schema_migrations ORDER BY version')).rows.map(r=>r.version),[2,3]);
   const tools=await suite(db,other);await httpSuite(db);
   for(const table of ['campaign_attempts','campaign_attempt_players','campaign_progress','bot_unlocks']){
     assert.equal((await client.query('SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass',['gg_private.'+table])).rows[0].relrowsecurity,true);
     await denied(client,'SELECT * FROM gg_private.'+table);await denied(client,'DELETE FROM gg_private.'+table);
   }
   const {users,prepare,result}=tools;
   const goldSource=(await client.query("SELECT id FROM gg_private.campaign_attempts WHERE run_type='coop' AND receipt->>'earned'='5' LIMIT 1")).rows[0].id;
   await assert.rejects(client.query("INSERT INTO gg_private.bot_unlocks(user_id,bot_id,stage_id,attempt_id,source_run_type,source_earned,unlocked_at) VALUES($1,'fake','campaign-baby',$2,'solo',5,1)",[users[0].id,goldSource]),{code:'23503'});
   await assert.rejects(client.query('INSERT INTO gg_private.campaign_progress(user_id,stage_id,solo_best) VALUES($1,\'invalid\',6)',[users[0].id]),{code:'23514'});
   const coop=await prepare(4,'coop',users,'campaign-medium');await db.queueCampaignResult(coop.attemptId,result(coop));
   const before=await db.getCampaignProgress(users[1].id);
   await client.query(`CREATE FUNCTION gg_private.fail_award() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id='${users[1].id}'::uuid THEN RAISE EXCEPTION 'test award failure'; END IF; RETURN NEW; END $$;
     CREATE TRIGGER fail_award BEFORE INSERT OR UPDATE ON gg_private.campaign_progress FOR EACH ROW EXECUTE FUNCTION gg_private.fail_award()`);
   await assert.rejects(db.completeCampaignAttempt(coop.attemptId),/test award failure/);
   assert.deepEqual(await other.getCampaignProgress(users[1].id),before);
   for(const u of users)assert(!(await other.getCampaignProgress(u.id)).some(p=>p.stageId==='campaign-medium'),'no partial first-player award survives');
   assert((await client.query('SELECT earned FROM gg_private.campaign_attempt_players WHERE attempt_id=$1',[coop.attemptId])).rows.every(p=>p.earned===null));
   assert.equal((await db.getCampaignAttemptForUser(coop.attemptId,users[0].id)).status,'result_pending');
   await client.query('DROP TRIGGER fail_award ON gg_private.campaign_progress');const recovered=store();await recovered.init();assert.equal((await recovered.completeCampaignAttempt(coop.attemptId)).players.length,3);
   // An unlock failure must roll back progress and all receipt writes as well.
   const single=await prepare(4,'solo',[users[1]],'campaign-eris');await db.queueCampaignResult(single.attemptId,result(single));
   await client.query("CREATE TRIGGER fail_unlock BEFORE INSERT ON gg_private.bot_unlocks FOR EACH ROW EXECUTE FUNCTION gg_private.fail_award()");
   await assert.rejects(db.completeCampaignAttempt(single.attemptId),/test award failure/);
   assert.equal((await db.getCampaignProgress(users[1].id)).find(p=>p.stageId===single.stageId).soloBest,0);assert.deepEqual(await db.listUnlockedBots(users[1].id),[]);
   await client.query('DROP TRIGGER fail_unlock ON gg_private.bot_unlocks');await db.recoverCampaignResults();assert.equal((await db.listUnlockedBots(users[1].id))[0].botId,'eris');
   // Lost COMMIT response: receipt is already durable, retry gets the same one.
   const lost=await prepare(1);await db.queueCampaignResult(lost.attemptId,result(lost));const connect=db.pool.connect.bind(db.pool);let once=true;
   db.pool.connect=async()=>{const c=await connect(),query=c.query.bind(c);c.query=async(...args)=>{const output=await query(...args);if(args[0]==='COMMIT'&&once){once=false;throw Object.assign(Error('lost commit response'),{code:'ECONNRESET'});}return output;};const release=c.release.bind(c);c.release=(...a)=>{c.query=query;c.release=release;release(...a);};return c;};
   try{await assert.rejects(db.completeCampaignAttempt(lost.attemptId),{code:'ECONNRESET'});}finally{db.pool.connect=connect;}
   const receipt=await other.completeCampaignAttempt(lost.attemptId);assert.equal(receipt.earned,2);assert.deepEqual(await db.completeCampaignAttempt(lost.attemptId),receipt);
   const down=await prepare(1),terminal=result(down);db.pool.connect=async()=>{throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});};
   try{await assert.rejects(db.completeCampaignAttempt(down.attemptId,terminal),{code:'ECONNREFUSED'});}finally{db.pool.connect=connect;}
   assert.equal((await other.getCampaignAttemptForUser(down.attemptId,users[0].id)).status,'playing');await db.completeCampaignAttempt(down.attemptId,terminal);
   for(const commit of [false,true]){const p=await prepare(2);await crashAtBoundary({backend:'pg',target,attemptId:p.attemptId,result:result(p),commit});const restart=store();await restart.init();const r=await restart.completeCampaignAttempt(p.attemptId);assert.equal(r.earned,3);assert.deepEqual(await db.completeCampaignAttempt(p.attemptId),r);}
   for(let i=0;i<8;i++)await db.addMatch({mapId:'tiny',players:[{slot:0,userId:users[0].id,name:'Human',kind:'human'}]});
   assert.equal((await db.listMatchesForUser(users[0].id,100)).length,5);assert.equal((await db.listUnlockedBots(users[0].id)).length,1);assert.deepEqual(await db.completeCampaignAttempt(lost.attemptId),receipt);
   console.log('Campaign PG: conformance, API auth, RLS, transaction/unlock rollback, lost COMMIT response, DB outage, SIGKILL recovery, match retention passed');
  });
  await isolated(admin,async({client,store})=>{
   const migrationDir=path.join(__dirname,'../migrations');await client.query(fs.readFileSync(path.join(migrationDir,'002-normalize-postgres.sql'),'utf8'));
   const db=store(),user=await db.createUser({email:'v2@example.test',passHash:'h',salt:'s',displayName:'V2'});
   await client.query("INSERT INTO gg_private.settings(signing_secret) VALUES('v2-secret')");
   await db.createPreset({ownerId:user.id,name:'V2',config:{value:7}});await db.createMap({ownerId:user.id,json:{value:9}});await db.addMatch({seed:55,players:[]});await db.saveRooms([{code:'ABC23',status:'playing',mapId:'tiny',createdAt:1,seq:17}]);
   const tables=['users','maps','presets','matches','match_players','live_rooms','settings'];
   const dump=async()=>{const out={};for(const table of tables)out[table]=(await client.query('SELECT * FROM gg_private.'+table)).rows;return out;};const original=await dump();
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-campaign-migration-'));try{
    for(const file of ['001-lock-down-legacy.sql','002-normalize-postgres.sql','003-campaign.sql'])fs.copyFileSync(path.join(migrationDir,file),path.join(dir,file));fs.appendFileSync(path.join(dir,'003-campaign.sql'),'\nSELECT missing_campaign_test_function();');
    await assert.rejects(migrate(db.pool,{directory:dir}),{code:'42883'});assert.deepEqual(await dump(),original);assert.equal((await client.query("SELECT to_regclass('gg_private.campaign_attempts') AS table")).rows[0].table,null);
    assert.deepEqual((await client.query('SELECT version FROM gg_private.schema_migrations')).rows,[{version:2}]);
   }finally{fs.rmSync(dir,{recursive:true,force:true});}
   const other=store();await Promise.all([db.init(),other.init()]);await db.init();assert.deepEqual(await dump(),original);assert.equal(db.secret(),'v2-secret');assert.deepEqual((await client.query('SELECT version FROM gg_private.schema_migrations ORDER BY version')).rows,[{version:2},{version:3}]);
   console.log('Migration v2→v3: injected SQL failure rolls back, concurrent retry/restart is idempotent, users/maps/presets/matches/rooms/secret unchanged');
  });
  console.log('CAMPAIGN POSTGRES CP04 PASS');
 }finally{await admin.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
