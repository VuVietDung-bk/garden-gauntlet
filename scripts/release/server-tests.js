const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const directory='docs/release/R01-R03';fs.mkdirSync(directory,{recursive:true});
const results=[],run=(name,cmd,args,env)=>{const start=Date.now(),r=spawnSync(cmd,args,{env:{...process.env,GG_DB_FILE:':memory:',GG_PG_URL:'',DATABASE_URL:'',...env},encoding:'utf8',timeout:180000,maxBuffer:8000000});const item={name,command:[cmd,...args],status:r.status,signal:r.signal,ms:Date.now()-start,stdout:r.stdout,stderr:r.stderr,error:r.error?.message};results.push(item);console.log(name+': '+(r.status===0?'PASS':'FAIL'));if(r.status!==0)console.log((r.stderr||r.stdout||'').slice(-3500));return item;};
run('build','npm',['run','build']);
for(const file of fs.readdirSync('server/test').filter(f=>f.endsWith('.js')).sort()){
 if(file==='db-pg.js'&&!process.env.GG_TEST_PG_URL)throw Error('R01 requires a disposable GG_TEST_PG_URL; PostgreSQL test must not be skipped.');
 run(file,process.execPath,['server/test/'+file]);
}
const deps=JSON.parse(spawnSync('npm',['ls','--depth=0','--json'],{encoding:'utf8'}).stdout);
const files={};for(const dir of ['shared','server','public/game'])for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.js'))){const file=path.join(dir,f);files[file]=createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
const report={date:new Date().toISOString(),node:process.version,platform:process.platform,dependencies:deps.dependencies,passed:results.every(r=>r.status===0),storage:'memory/file per test; db-pg.js uses its own disposable databases on the explicitly provided test cluster, never .env/Supabase',files,results};
fs.writeFileSync(directory+'/server-tests.json',JSON.stringify(report,null,2)+'\n');if(!report.passed)process.exitCode=1;
