// CP02: shared catalogue contract, authored maps, modifier resolution and snapshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../../shared/campaign');
const D = require('../../shared/data');
const { loadCampaign } = require('../campaign-loader');
const rules = require('../../scripts/rules-version')();
const raw = JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../shared/campaign.json'),'utf8'));
const index = require('../../public/maps/index.json');
const maps = Object.fromEntries(index.maps.map(id => [id,JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../public/maps',id+'.json'),'utf8'))]));
maps['eris-map']={...JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../public/maps/eris-map.json'),'utf8')),id:'eris-map'};
const copy = value => JSON.parse(JSON.stringify(value));
const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const spec = (stageId='campaign-baby', challengeIds=[]) => ({attemptId:uuid(9),createdAt:1798273527000,stageId,challengeIds,runType:'solo',participants:[{userId:uuid(1)}],seed:719});
(async () => {
  const unchanged = JSON.stringify(D), original = JSON.stringify({raw,maps});
  const catalog = await C.loadCatalog(raw,{maps,rules});
  assert.deepEqual(catalog.listStages().slice(0,4).map(s=>[s.boss.aiLevel,s.mapId,s.settings.targetLaps]),[['baby','tiny',5],['easy','mini',4],['medium','small',3],['hard','medium',2]]);
  let configurations=0;
  for (const stage of catalog.listStages()) for(let mask=0;mask<16;mask++) {
    const ids=stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id);
    const a=catalog.resolve(stage.id,ids),b=catalog.resolve(stage.id,ids.slice().reverse());
    assert.deepEqual(a,b,'client challenge order cannot alter config');
    assert.equal(a.selectedChallengeIds.length,ids.length);assert.equal(a.actors.humans.startGold,50);
    configurations++;
  }
  const all = id => catalog.getStage(id).challenges.map(c=>c.id);
  const baby = catalog.resolve('campaign-baby',all('campaign-baby'));
  assert.equal(baby.actors.boss.startGold,150);assert.equal(baby.actors.humans.diceStepsOffset,-1);assert.equal(baby.actors.humans.minimumSteps,0);
  assert.equal(Math.max(0,1+baby.actors.humans.diceStepsOffset),0);assert.equal(baby.actors.humans.incomeMultiplier,.9);assert(baby.actors.humans.bans.shopUnlock);assert(!baby.actors.boss.bans.shopUnlock);
  const easy=catalog.resolve('campaign-easy',all('campaign-easy'));assert.equal(easy.actors.boss.startGold,110);assert.equal(easy.actors.boss.diceStepsOffset,1);assert.equal(6+easy.actors.boss.diceStepsOffset,7);assert.deepEqual(easy.actors.humans.bans.plants,['twinsun']);assert.deepEqual(easy.actors.boss.initialEffects,[{effect:'lucky',turns:100,power:1}]);
  const medium=catalog.resolve('campaign-medium',all('campaign-medium'));assert.deepEqual(medium.actors.boss.startItems,{antidote:10,heal:1});assert.deepEqual(medium.actors.boss.plantRechargeOverrides,{sunbud:2});assert.deepEqual(medium.actors.humans.bans.itemUse,['rocket','mine']);assert.deepEqual(medium.actors.boss.bans.itemUse,[]);assert.deepEqual(medium.actors.boss.startingPosition,{tileId:'t41',lastCheckpoint:'t41',cpVisited:{t6:true,t41:true},laps:0});
  const hard=catalog.resolve('campaign-hard',all('campaign-hard'));assert.equal(hard.actors.boss.startGold,75);assert.deepEqual(hard.actors.boss.plantRechargeOverrides,{twinsun:4});assert.equal(hard.actors.humans.maxHp,150);assert.equal(hard.actors.humans.startHp,150);assert.deepEqual(hard.actors.humans.bans.plants,['tallnut']);
  const edited=copy(raw);edited.catalogVersion++;edited.stages[0].version++;edited.stages[0].settings.startGold=77;edited.stages[0].settings.targetLaps=6;edited.stages[0].sideOverrides.boss={startGold:101,startItems:{antidote:0,heal:3}};
  edited.stages[3].sideOverrides.boss={maxHp:301};
  const editedCatalog=await C.loadCatalog(edited,{maps,rules});const changed=editedCatalog.resolve('campaign-baby',all('campaign-baby'));
  assert.equal(changed.actors.humans.startGold,77);assert.equal(changed.actors.boss.startGold,303);assert.deepEqual(changed.actors.boss.startItems,{heal:3});assert.equal(changed.settings.targetLaps,6);assert.equal(editedCatalog.resolve('campaign-easy').actors.boss.startGold,50);assert.equal(editedCatalog.resolve('campaign-hard',all('campaign-hard')).actors.humans.maxHp,150);
  console.log('Catalogue: 4 stages / '+configurations+' challenge subsets, exact modifier values and per-stage/per-side JSON edits');

  let rejected=0;
  async function bad(mutate, expected) { const input=copy(raw);mutate(input);await assert.rejects(C.loadCatalog(input,{maps,rules}),e=>e.name==='CampaignError'&&expected.test(e.message));rejected++; }
  await assert.rejects(C.loadCatalog('{oops',{maps,rules}),/invalid JSON/);rejected++;
  await bad(x=>x.schemaVersion=3,/schemaVersion/);await bad(x=>x.contractVersion=1,/contractVersion/);await bad(x=>x.aiLevelVersion=999,/aiLevelVersion/);
  await bad(x=>x.typo=true,/typo/);await bad(x=>x.stages[0].settings.maxHp=0,/maxHp/);await bad(x=>x.stages[0].settings.targetLaps=1.2,/targetLaps/);await bad(x=>x.stages[0].settings.tileWeights.blank=-1,/tileWeights.blank/);await bad(x=>x.stages[0].settings.tileWeights={...x.stages[0].settings.tileWeights,invalid:1},/invalid/);
  await bad(x=>x.stages[0].settings.startItems.unknown=1,/unknown/);await bad(x=>delete x.stages[0].settings.startGold,/startGold/);await bad(x=>x.stages[0].settings.randomOrder=true,/randomOrder/);await bad(x=>x.stages[0].sideOverrides.boss.targetLaps=9,/targetLaps/);
  await bad(x=>x.stages[1].id=x.stages[0].id,/duplicate stage ID/);await bad(x=>x.stages[1].order=x.stages[0].order,/duplicate stage order/);await bad(x=>x.stages[0].prerequisites=['missing'],/unknown stage/);await bad(x=>x.stages[0].prerequisites=['campaign-hard'],/cycle/);await bad(x=>x.stages[1].prerequisites=['campaign-baby','campaign-baby'],/duplicate/);
  await bad(x=>x.stages[0].boss.profileId='invented',/profileId/);await bad(x=>x.stages[0].boss.aiLevel='normal',/aiLevel/);await bad(x=>x.stages[0].boss.profileVersion=2,/profileVersion/);await bad(x=>x.stages[0].mapId='missing',/map source missing/);
  await bad(x=>x.stages[0].challenges.pop(),/challenges/);await bad(x=>x.stages[1].challenges[0].id=x.stages[0].challenges[0].id,/duplicate challenge/);
  await bad(x=>x.stages[0].challenges[0].modifiers[0].target='player',/target/);await bad(x=>x.stages[0].challenges[0].modifiers[0].type='invented',/type/);await bad(x=>x.stages[0].challenges[0].modifiers[0].operation='set',/operation/);
  await bad(x=>x.stages[0].challenges[1].modifiers[0].minimum=1,/minimum/);await bad(x=>x.stages[1].challenges[2].modifiers[0].plantIds=['unknown'],/plantIds/);await bad(x=>x.stages[1].challenges[3].modifiers[0].effect='unknown',/effect/);await bad(x=>x.stages[1].challenges[3].modifiers[0].turns=0,/turns/);
  await bad(x=>x.stages[2].challenges[0].modifiers[0].itemId='unknown',/itemId/);await bad(x=>x.stages[2].challenges[1].modifiers[0].turns=-1,/turns/);await bad(x=>x.stages[2].challenges[2].modifiers[0].itemIds=['mine','mine'],/duplicate/);await bad(x=>x.stages[2].challenges[3].modifiers[0].checkpointIndex=99,/checkpointIndex/);
  await bad(x=>x.stages[3].challenges[2].modifiers[0].target='boss',/target/);await bad(x=>x.stages[3].challenges[2].modifiers[0].value=0,/value/);await bad(x=>x.stages[0].rules={},/rules/);
  await bad(x=>x.rules.coOp.disconnectBehavior='takeover',/disconnectBehavior/);await bad(x=>x.rules.sporeMine.plantBlastTargets='enemiesOnly',/plantBlastTargets/);
  await bad(x=>x.stages[0].challenges[0].modifiers[0].value=999999,/value/);
  await bad(x=>{x.stages[2].challenges[2].modifiers=[{type:'plantRechargeOverride',target:'boss',plantId:'sunbud',turns:9}];},/conflicting/);
  await bad(x=>x.maps={tiny:copy(maps.tiny)},/shadow/);
  await bad(x=>x.maps=null,/catalogue.maps/);
  const unsafe=JSON.parse(JSON.stringify(raw));unsafe.stages[0].sideOverrides.humans=JSON.parse('{"__proto__":{"polluted":true}}');await assert.rejects(C.loadCatalog(unsafe,{maps,rules}),/unsafe key/);rejected++;
  await assert.rejects(C.loadCatalog(JSON.stringify(unsafe),{maps,rules}),/unsafe key/);rejected++;
  await bad(x=>delete x.stages[0].challenges[1],/sparse arrays/);
  await assert.rejects(C.loadCatalog(raw,{maps:{...maps,small:{...copy(maps.small),checkpoints:[maps.small.checkpoints[0]]}},rules}),/checkpointIndex/);rejected++;
  await assert.rejects(C.loadCatalog(raw,{maps:{...maps,tiny:{...copy(maps.tiny),start:[999,999]}},rules}),/not on a road/);rejected++;
  const dead={id:'dead',name:'Dead end',start:[0,0],checkpoints:[],paths:[{waypoints:[[0,0],[3,0]]}]};await bad(x=>{x.maps={dead};x.stages[0].mapId='dead';},/dead end/);
  const disconnected={id:'disconnected',name:'Disconnected',start:[0,0],checkpoints:[],paths:[{waypoints:[[0,0],[2,0],[2,2],[0,2]],closed:true},{waypoints:[[10,0],[12,0],[12,2],[10,2]],closed:true}]};await bad(x=>{x.maps={disconnected};x.stages[0].mapId='disconnected';},/reachable/);
  console.log('Validation: '+rejected+' malformed JSON/schema/config/profile/map/challenge/prerequisite cases rejected with paths');

  const authored={id:'campaign-garden',name:'Authored Campaign Garden',start:[0,0],checkpoints:[[4,0],[4,4]],requireCheckpoints:true,paths:[{waypoints:[[0,0],[4,0],[4,4],[0,4]],closed:true}]};
  const custom=copy(raw);custom.maps={[authored.id]:authored};custom.stages[0].mapId=authored.id;custom.stages[0].version=2;
  const curated=await C.loadCatalog(custom,{maps,rules});const plan=await curated.snapshot(spec('campaign-baby',all('campaign-baby')));
  custom.maps[authored.id].name='Changed after publication';maps.tiny.name='Mutable library edit';
  delete custom.maps[authored.id];
  assert.equal(curated.maps[authored.id].name,'Authored Campaign Garden');assert.equal(plan.mapSnapshot.name,'Authored Campaign Garden');assert(Object.isFrozen(plan.resolved.actors.boss));assert(Object.isFrozen(curated.source));
  const serialized=JSON.parse(JSON.stringify(plan));const restored=await C.restoreAttempt(serialized,rules);assert.deepEqual(restored,plan);
  assert.notEqual((await editedCatalog.snapshot(spec())).identity.catalogHash,(await catalog.snapshot(spec())).identity.catalogHash);assert.equal((await C.restoreAttempt(serialized,rules)).mapSnapshot.name,'Authored Campaign Garden');
  const corrupt=copy(serialized);corrupt.resolved.actors.boss.startGold=999;await assert.rejects(C.restoreAttempt(corrupt,rules),/snapshot content differs/);
  delete corrupt.snapshotHash;corrupt.snapshotHash=await C.hash(corrupt);await assert.rejects(C.restoreAttempt(corrupt,rules),/inconsistent/);
  await assert.rejects(C.restoreAttempt(serialized,{...rules,id:'f'.repeat(64)}),e=>e.code==='incompatible_rules');
  for(const n of [2,3]){const coop=await catalog.snapshot({...spec(),runType:'coop',participants:Array.from({length:n},(_,i)=>({userId:uuid(i+1)}))});assert.equal(coop.roster[1].kind,'ai');assert.deepEqual(coop.roster.filter(p=>p.kind==='human').map(p=>p.playerId),n===2?[0,2]:[0,2,3]);}
  await assert.rejects(catalog.snapshot({...spec(),runType:'coop'}),/participants/);await assert.rejects(catalog.snapshot({...spec(),runType:'coop',participants:[{userId:uuid(1)},{userId:uuid(1)}]}),/duplicate/);await assert.rejects(catalog.snapshot({...spec(),seed:-1}),/seed/);
  console.log('Snapshots: curated map survives edits/deletion, canonical hashes, JSON restore, separate account/seat IDs, corruption/incompatible rules rejected');

  const service=await loadCampaign();assert(service.catalog.availability('campaign-baby',[],service.runtime).playable);
  assert.equal((await service.prepareAttempt(spec())).status,'prepared');
  for(const stage of service.catalog.listStages())for(let mask=0;mask<16;mask++)assert.equal((await service.prepareAttempt(spec(stage.id,stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id)))).status,'prepared');
  await assert.rejects(catalog.prepareAttempt(spec('campaign-baby',all('campaign-baby')),{solo:true,modifiers:{}}),e=>e.code==='unsupported_runtime');
  const testRuntime={solo:true,modifiers:Object.fromEntries(C.modifierTypes.map(type=>[type,()=>{}]))};assert.equal((await catalog.prepareAttempt(spec('campaign-baby',all('campaign-baby')),testRuntime)).status,'prepared');
  assert.equal(JSON.stringify(D),unchanged,'catalogue must not mutate gameplay definitions');maps.tiny.name=JSON.parse(original).maps.tiny.name;assert.equal(JSON.stringify({raw,maps}),original,'input data must not be mutated');
  assert.throws(()=>catalog.resolve('campaign-baby',['missing']),/unknown challenge/);
  assert.throws(()=>catalog.resolve('campaign-baby',new Array(1)),/sparse arrays/);
  console.log('Runtime gate: all 64 challenge selections enabled; missing handlers rejected; data/engine definitions unchanged');
  console.log('CAMPAIGN CP02 PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
