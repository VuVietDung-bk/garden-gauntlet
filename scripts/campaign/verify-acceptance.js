// Reproducible CP12 release checks. Uses only an explicitly disposable PG URL.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const dir=process.argv[2]||'server/test/evidence/release';
if(!process.env.GG_TEST_PG_URL)throw Error('Set GG_TEST_PG_URL to a disposable PostgreSQL cluster; do not use production');
fs.mkdirSync(dir,{recursive:true});const results=[];
if(fs.existsSync(path.join(dir,'checks.json')))throw Error('Use a fresh evidence directory; keep previous checks and failures');
function run(name,file,env={}){
 const began=Date.now(),r=spawnSync(process.execPath,[file],{env:{...process.env,GG_DB_FILE:':memory:',GG_PG_URL:'',DATABASE_URL:'',...env},encoding:'utf8',maxBuffer:16e6});
 fs.writeFileSync(path.join(dir,name+'.log'),(r.stdout||'')+(r.stderr||''));results.push({name,command:[process.execPath,file],status:r.status,signal:r.signal,passed:r.status===0,elapsedMs:Date.now()-began});console.log(name,r.status===0?'PASS':'FAIL');
 // Keep every failed result; never silently replace it with a successful rerun.
 fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify({complete:false,results},null,2)+'\n');if(r.status!==0)throw Error(name+' failed: '+(r.stderr||r.stdout).slice(-2000));
 if(name.startsWith('browser-')){const match=(r.stdout||'').match(/"artifacts":\s*"([^"]+)"/);if(match){const target=path.join(dir,name);fs.mkdirSync(target,{recursive:true});for(const file of fs.readdirSync(match[1]))if(file.endsWith('.png')||file==='checks.json')fs.copyFileSync(path.join(match[1],file),path.join(target,file));}}
}
run('build','scripts/build.js');
run('campaign-release','server/test/campaign-release.js');
for(const name of ['campaign-progress','campaign','campaign-export','campaign-replay','campaign-challenges','campaign-rooms','campaign-restore','campaign-coop','campaign-file','campaign-http','eris','eris-budget','eris-expiry','eris-finish','eris-gaps','eris-shop-fallback','eris-strategy','eris-rooms','bot-profiles'])run(name,'server/test/'+name+'.js');
for(const name of ['db-pg','campaign-pg','campaign-postgres-room','eris-pg'])run(name,'server/test/'+name+'.js');
for(const name of ['bootstrap','rooms','auth','intent','modes','movement','maps','persist-rooms','randorder','reclaim','rejoin','kick','spectate','abuse','release-restart','ai-observer','replay'])run(name,'server/test/'+name+'.js');
for(const name of ['campaign-online','campaign-coop-online'])run(name,'server/test/'+name+'.js');
for(const [name,file]of [['catalogue','browser-check'],['solo','solo-browser-check'],['coop','coop-browser-check'],['eris','eris-browser-check']])run('browser-'+name,'scripts/campaign/'+file+'.js');
run('browser-release','scripts/campaign/release-browser-check.js');
run('campaign-cap','server/test/campaign-cap.js');
run('campaign-lifecycle','server/test/campaign-lifecycle.js',{GG_CAMPAIGN_LIFECYCLE_REPORT:path.join(dir,'lifecycle.json')});
run('browser-ordinary','scripts/release/browser-matrix.js',{GG_RELEASE_BROWSER_DIR:path.join(dir,'ordinary-browser')});
run('browser-parity','scripts/release/node-browser-parity.js',{GG_RELEASE_PARITY_REPORT:path.join(dir,'node-browser-parity.json')});
run('avatar-contracts','scripts/ui-fixtures/bot-avatar-contracts.js',{GG_AVATAR_CONTRACT_REPORT:path.join(dir,'avatar-contracts.json')});
run('ordinary-controls','scripts/campaign/ordinary-controls-browser.js',{GG_CONTROLS_REPORT_DIR:path.join(dir,'ordinary-controls')});
const files={};for(const directory of ['shared','server','public/game'])for(const file of fs.readdirSync(directory).filter(f=>f.endsWith('.js'))){const p=path.join(directory,file);files[p]=createHash('sha256').update(fs.readFileSync(p)).digest('hex');}
for(const file of ['public/app.js','public/index.html','public/styles.css','public/net.js','shared/campaign.json','public/maps/eris-map.json','public/art/eris.webp'])files[file]=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
fs.writeFileSync(path.join(dir,'checks.json'),JSON.stringify({complete:true,passed:results.every(r=>r.passed),at:new Date().toISOString(),node:process.version,rules:require('../rules-version')(),files,results},null,2)+'\n');console.log('CP12 RELEASE VALIDATION PASS',results.length);
