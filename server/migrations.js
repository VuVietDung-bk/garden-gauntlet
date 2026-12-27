const fs=require('node:fs/promises'),path=require('node:path');
const {transaction,lock}=require('./pg-utils');
const UPGRADES=[{version:3,file:'003-campaign.sql'}];
const LATEST_VERSION=UPGRADES.at(-1).version;
async function migrate(pool,{directory=path.join(__dirname,'migrations')}={}){
  const sql=file=>fs.readFile(path.join(directory,file),'utf8');
  // Legacy lockdown remains committed if import or a later upgrade fails.
  await transaction(pool,async client=>{await lock(client,'garden-gauntlet:migration');await client.query(await sql('001-lock-down-legacy.sql'));});
  await transaction(pool,async client=>{
    await lock(client,'garden-gauntlet:migration');await client.query('SET LOCAL row_security = off');
    const {rows:[schema]}=await client.query("SELECT to_regclass('gg_private.schema_migrations') AS migrations, to_regclass('public.gg_store') AS legacy");
    if(!schema.migrations){
      if(schema.legacy&&process.env.GG_MIGRATE_LEGACY!=='true')throw new Error('Legacy store secured. Stop the old server and set GG_MIGRATE_LEGACY=true to import it.');
      await client.query(await sql('002-normalize-postgres.sql'));
    }else if(schema.legacy)throw new Error('Unexpected Garden Gauntlet migration state');
    const {rows}=await client.query('SELECT version FROM gg_private.schema_migrations ORDER BY version');
    const versions=rows.map(r=>r.version);
    if(!versions.length||versions[0]!==2||versions.some((v,i)=>v!==i+2||v>LATEST_VERSION))throw new Error('Unexpected Garden Gauntlet migration state');
    for(const upgrade of UPGRADES.filter(m=>m.version>versions.at(-1))){
      await client.query(await sql(upgrade.file));
      await client.query('INSERT INTO gg_private.schema_migrations(version) VALUES($1)',[upgrade.version]);
    }
  });
}
module.exports={migrate,LATEST_VERSION};
