// Run the actual build in a disposable copy; never rewrite the user's source JSON.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'gg-cp02-build-'));
function copy(file){const dest=path.join(dir,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.cpSync(path.join(root,file),dest,{recursive:true});}
try{
 for(const file of ['shared','art','public/art/eris.webp','public/maps','public/index.html','public/app.js','public/styles.css','public/board-marks.png','scripts/build.js','scripts/build-art.js','scripts/sync-shared.js','scripts/rules-version.js','server/campaign-loader.js','server/gameloop.js','server/campaign-rooms.js','server/campaign-lobby.js'])copy(file);
 function build(){const result=spawnSync(process.execPath,['scripts/build.js'],{cwd:dir,encoding:'utf8',timeout:30000});if(result.error)throw result.error;return result;}
 let result=build();assert.equal(result.status,0,result.stdout+result.stderr);assert(fs.existsSync(path.join(dir,'public/game/campaign.js')));assert.equal(fs.readFileSync(path.join(dir,'public/game/campaign.json'),'utf8'),fs.readFileSync(path.join(root,'shared/campaign.json'),'utf8'));
 const catalog=JSON.parse(fs.readFileSync(path.join(dir,'shared/campaign.json'),'utf8'));catalog.stages[0].settings.targetLaps=7;catalog.stages[0].settings.startGold=99;fs.writeFileSync(path.join(dir,'shared/campaign.json'),JSON.stringify(catalog));result=build();assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'public/game/campaign.json'),'utf8')).stages[0].settings.targetLaps,7);
 catalog.stages[0].settings.targetLaps=-1;fs.writeFileSync(path.join(dir,'shared/campaign.json'),JSON.stringify(catalog));result=build();assert.notEqual(result.status,0);assert(result.stderr.includes('targetLaps'),JSON.stringify({status:result.status,signal:result.signal,error:result.error,stdout:result.stdout,stderr:result.stderr}));
 fs.writeFileSync(path.join(dir,'shared/campaign.json'),'{broken');result=build();assert.notEqual(result.status,0);assert(result.stderr.includes('invalid JSON'),JSON.stringify({status:result.status,signal:result.signal,error:result.error,stdout:result.stdout,stderr:result.stderr}));
 console.log('CAMPAIGN BUILD PASS: publish shared module/JSON, JSON-only edit, invalid setting/JSON fail the real build.');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
