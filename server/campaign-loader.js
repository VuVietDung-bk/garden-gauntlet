// Catalogue source is repository JSON, not an editable database map or client config.
const fs = require('node:fs/promises');
const path = require('node:path');
const Campaign = require('../shared/campaign');
const { compatibleRules } = require('./campaign-rule-compatibility');
const rulesVersion = require('../scripts/rules-version');
const ROOT = path.resolve(__dirname, '..');
const D = require('../shared/data');
const Rules = require('../shared/campaign-rules');
const Profiles=require('../shared/bot-profiles');

async function loadCampaign({ catalogPath = path.join(ROOT, 'shared/campaign.json'), mapsDir = path.join(ROOT, 'public/maps'), rules = rulesVersion(), enabled = process.env.GG_CAMPAIGN_ENABLED !== 'false' } = {}) {
  const text = await fs.readFile(catalogPath, 'utf8');
  const index = JSON.parse(await fs.readFile(path.join(mapsDir, 'index.json'), 'utf8'));
  const maps = {};
  for (const id of index.maps) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error('Invalid published map ID: ' + id);
    maps[id] = JSON.parse(await fs.readFile(path.join(mapsDir, id + '.json'), 'utf8'));
  }
  let source;try{source=JSON.parse(text);}catch(error){throw new Error('invalid JSON in campaign catalogue: '+error.message);}
  for(const stage of source.stages||[])if(!maps[stage.mapId]&&!source.maps?.[stage.mapId]&&/^[a-z][a-z0-9_-]*$/.test(stage.mapId)){
    const map=JSON.parse(await fs.readFile(path.join(mapsDir,stage.mapId+'.json'),'utf8'));maps[stage.mapId]={...map,id:stage.mapId};
  }
  const catalog = await Campaign.loadCatalog(source, { maps, rules });
  // Register executable support, not catalogue declarations. A preview cannot
  // make a challenge with a missing handler eligible for stars.
  const runtime = Object.freeze({ solo: enabled, coop: enabled, modifiers: Rules.handlers,profiles:Object.freeze(Profiles.available({hardEnabled:process.env.GG_HARD_ENABLED!=='false',erisEnabled:process.env.GG_ERIS_ENABLED!=='false'}).map(p=>p.id)),
    aiLevels: Object.freeze(D.AI_LEVELS.filter(level => level !== 'hard' || process.env.GG_HARD_ENABLED !== 'false')) });
  const publishedMaps = Object.freeze(Object.fromEntries(Object.entries(catalog.mapSources).filter(([id]) => !catalog.source.maps || !Object.prototype.hasOwnProperty.call(catalog.source.maps, id))));
  const publicRuntime = Object.freeze({...runtime, modifiers:Object.freeze(Object.fromEntries(Object.keys(runtime.modifiers).map(type=>[type,true])))});
  const envelope = Object.freeze({ catalog: catalog.source, maps: publishedMaps, rules: catalog.rules, identity: catalog.identity, runtime:publicRuntime });
  // Timing, persistence and lobby IO changed. Resume exactly the reviewed
  // previous release under the same game rules. Any other fingerprint still
  // passes through the normal exact-match restore check.
  return Object.freeze({
    catalog, runtime, envelope, compatibleRules: pinned => compatibleRules(rules, pinned),
    prepareAttempt: spec => catalog.prepareAttempt(spec, runtime),
    restoreAttempt: snapshot => Campaign.restoreAttempt(snapshot, compatibleRules(rules, snapshot?.rulesSnapshot))
  });
}
module.exports = { loadCampaign };
