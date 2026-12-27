// Completion gate: inspect actual artifacts and current application bytes.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto'),{gunzipSync}=require('node:zlib');
const Replay=require('../../shared/replay');
const [dir,experiment]=process.argv.slice(2);if(!dir||!experiment)throw Error('Usage: review-acceptance.js CHECK_DIRECTORY MEASUREMENT_DIRECTORY');
const read=file=>JSON.parse(fs.readFileSync(path.join(dir,file))),checks=read('checks.json'),life=read('lifecycle.json'),matrix=read('ordinary-browser/matrix.json'),parity=read('node-browser-parity.json'),avatar=read('avatar-contracts.json'),controls=read('ordinary-controls/checks.json');
assert(checks.complete&&checks.passed&&checks.results.every(r=>r.passed));for(const [file,hash]of Object.entries(checks.files))assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash,'Validated source changed: '+file);
assert(life.complete);assert.equal(life.rules,checks.rules.id);
for(const stage of ['baby','easy','medium','hard','eris']){
 const runs=life.results.filter(r=>r.stageId==='campaign-'+stage);assert(runs.some(r=>r.humans===1&&r.outcome==='won'&&r.refresh&&r.restart));assert(runs.some(r=>r.humans===1&&r.outcome==='lost'));
 for(const n of [2,3])assert(runs.some(r=>r.humans===n));assert(runs.every(r=>r.completeReplay));
}
assert(life.results.some(r=>r.humans>1&&r.winner>1));assert(matrix.passed&&matrix.errors.length===0);for(const width of [1440,390])for(const surface of ['Local','Online','Spectator','Preferences'])assert(matrix.checks.some(r=>r.width===width&&r.surface===surface));
assert(parity.passed&&parity.rows.length===68&&parity.errors.length===0);assert(avatar.passed&&avatar.checks.length===9);assert(controls.passed&&controls.checks.length===7&&controls.errors.length===0);
assert(fs.readFileSync(path.join(dir,'campaign-cap.log'),'utf8').includes('CP11 CAP PASS'));
assert(fs.readFileSync(path.join(dir,'eris-rooms.log'),'utf8').includes('ERIS ROOMS PASS'));
assert(fs.readFileSync(path.join(dir,'eris-pg.log'),'utf8').includes('ERIS'));
const data=JSON.parse(gunzipSync(fs.readFileSync(path.join(dir,'eris-five-blue-full-match.json.gz'))));assert(data.complete&&data.schemaVersion===1);assert(!data.events.some(e=>e.controller==='test-fixture'||e.controller==='synchronization'));
assert.equal(data.initialState.targetLaps,2);assert.equal(data.initialState.mapId,'eris-map');assert.equal(data.initialState.players[1].profileId,'eris');assert.equal(data.initialState.players[1].campaignRules.plantCostOverrides.chomper,300);assert.equal(data.initialState.players[1].campaignRules.plantRechargeOverrides.chomper,3);
assert.equal(data.metadata.campaign.challengeIds.length,4);assert.equal(data.metadata.campaignResult.earned,5);assert.equal(data.metadata.campaignResult.receipt.color,'blue');assert.equal(data.finalState.winner,0);
let rebuilt=data.initialState;for(const e of data.events)rebuilt=Replay.applyEvent(rebuilt,e);assert.deepEqual(rebuilt,data.finalState);
const banned=new Set(['userId','accountId','ownerId','email','accessToken','refreshToken','resumeToken','passHash','salt','secret','signingSecret','signing_secret','token','authorization']);
function privateFields(value){if(!value||typeof value!=='object')return;for(const [key,nested]of Object.entries(value)){assert(!banned.has(key),'Private export key '+key);privateFields(nested);}}privateFields(data);
const summary=JSON.parse(fs.readFileSync(path.join(experiment,'summary.json'))),audit=JSON.parse(fs.readFileSync(path.join(experiment,'audit.json')));assert(summary.complete&&audit.passed);assert.equal(summary.recorded,1200);assert.equal(summary.cells.length,240);assert(summary.cells.every(c=>c.n===5));assert.equal(summary.failures.length,0);assert.equal(audit.outliers.length,summary.outliers.length);
const requirements={
 'CP10.1':['campaign-http','campaign-rooms','browser-catalogue','campaign-coop'],
 'CP10.2':['campaign-http','campaign-rooms','campaign-file','campaign-pg'],
 'CP10.3':['campaign-export','campaign-lifecycle','eris-five-blue-full-match.json.gz'],
 'CP10.4':['campaign-export','campaign-replay','replay','campaign-lifecycle'],
 'CP10.5':['eris-rooms','eris-pg','campaign-file','campaign-pg'],
 'CP10.6':['campaign-replay','campaign-coop-online','campaign-restore'],
 'CP11.1':['campaign-progress','browser-catalogue'],
 'CP11.2':['campaign-file','campaign-pg','campaign-postgres-room','eris-pg','campaign-http'],
 'CP11.3':['db-pg','campaign-pg','campaign-file'],
 'CP11.4':['campaign-lifecycle','browser-catalogue','browser-eris'],
 'CP11.5':['campaign-coop','campaign-coop-online','browser-coop','campaign-lifecycle'],
 'CP11.6':['campaign-challenges','campaign-coop','eris-strategy'],
 'CP11.7':['campaign-challenges','eris','campaign-export','browser-eris'],
 'CP11.8':['ordinary-browser/matrix.json','ordinary-controls/checks.json','avatar-contracts.json','node-browser-parity.json','bot-profiles','modes','replay'],
 'CP11.9':[experiment+'/manifest.json',experiment+'/summary.json',experiment+'/README.md'],
 'CP11.10':[experiment+'/audit.json','campaign-cap.log','campaign-restore','eris-gaps'],
 'CP11.11':['browser-catalogue','browser-solo','browser-coop','browser-eris','campaign-lifecycle']};
const report={passed:true,reviewedAt:new Date().toISOString(),rulesId:checks.rules.id,requirements,checks:checks.results.length,lifecycleGames:life.results.length,gameplayFixturesInFiveBlueReplay:0,measuredGames:summary.recorded,outliers:summary.outliers.length,browserMatrix:matrix.checks.length,nodeBrowserParity:parity.rows.length,avatarChecks:avatar.checks.length,controlsChecks:controls.checks.length,source:checks.files,limits:'Medium-controlled human samples; five independent seeds per challenge/party cell, no predefined win-rate target or human playtest. All outcomes retained. Lifecycle retries are functional coverage, not a strength estimate. The 1200-game historical summary/audit retains its own frozen source identity; raw rows are reproducible and were retired in CP12. These checks do not relabel that strength sample to changed application bytes. No deployment or Android/iOS.'};
fs.writeFileSync(path.join(dir,'review.json'),JSON.stringify(report,null,2)+'\n');console.log('CP12 REVIEW PASS: current-source lifecycle, export privacy and ordinary modes; historical 240-cell / 1200-outcome summary and audit retained.');
