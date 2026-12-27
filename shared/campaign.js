/* Campaign catalogue, validation and immutable attempt plans. No engine/AI mutation.
 * Node and browser consume the same JSON and map sources. Runtime start is gated
 * separately: declaring a modifier is not evidence that the engine implements it. */
(function (root) {
  'use strict';
  var node = typeof module !== 'undefined' && module.exports;
  var D = node ? require('./data') : root.GGData;
  var M = node ? require('./maps') : root.GGMaps;
  var Profiles = node ? require('./bot-profiles') : root.GGBotProfiles;
  var VERSION = 1;
  var own = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var plain = function (o) { return !!o && typeof o === 'object' && !Array.isArray(o) && (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null); };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var forbidden = ['__proto__', 'prototype', 'constructor'];
  var actorKeys = ['maxHp', 'startGold', 'passiveIncome', 'startRerolls', 'startItems'];
  var settingsKeys = actorKeys.concat(['gameMode', 'targetLaps', 'deathHpBonus', 'randomOrder', 'shovelCost', 'shovelUpgradeBase', 'shopUnlockCost', 'spammableUnder', 'tileMix', 'tileWeights']);
  var modifierKeys = {
    startingGold: ['operation', 'value'], diceStepsOffset: ['value', 'minimum'],
    incomeMultiplier: ['value', 'sources', 'rounding'], forbidShopUnlock: [],
    forbidPlants: ['plantIds'], initialEffect: ['effect', 'turns', 'power'],
    initialItemCount: ['itemId', 'count'], plantRechargeOverride: ['plantId', 'turns'], plantCostOverride: ['plantId','cost'],
    forbidItemUse: ['itemIds'], startingCheckpoint: ['checkpointIndex', 'markVisited', 'setRespawnCheckpoint', 'triggerLanding'],
    initialMaxHpRatio: ['reference', 'value', 'rounding', 'minimum', 'setCurrentHpToMax']
  };
  var itemIds = D.SUPPORT_ITEMS.map(function (x) { return x.id; });
  var plantIds = D.FORTRESSES.map(function (x) { return x.id; });
  var tileKinds = D.TILE_KINDS.map(function (x) { return x.kind; });

  function fail(path, message, code) {
    var e = new Error(path + ': ' + message); e.name = 'CampaignError'; e.code = code || 'invalid_campaign'; e.path = path; throw e;
  }
  function object(value, path, allowed, required) {
    if (!plain(value)) fail(path, 'expected a JSON object');
    Object.keys(value).forEach(function (key) { if (forbidden.indexOf(key) >= 0 || allowed.indexOf(key) < 0) fail(path + '.' + key, 'unknown field'); });
    (required || allowed).forEach(function (key) { if (!own(value, key)) fail(path + '.' + key, 'required field missing'); });
  }
  function text(value, path, max) { if (typeof value !== 'string' || !value.trim() || value.length > (max || 120)) fail(path, 'expected nonempty text (max ' + (max || 120) + ')'); }
  function id(value, path) { text(value, path, 100); if (!/^[a-z][a-z0-9:_-]*$/.test(value) || forbidden.indexOf(value) >= 0) fail(path, 'invalid ID'); }
  function number(value, path, min, max, integer) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail(path, 'expected ' + (integer ? 'integer' : 'number') + ' from ' + min + ' to ' + max);
  }
  function integer(value, path, min, max) { number(value, path, min, max, true); }
  function oneOf(value, values, path) { if (values.indexOf(value) < 0) fail(path, 'expected one of ' + values.join(', ')); }
  function equal(value, expected, path) { if (value !== expected) fail(path, 'expected ' + JSON.stringify(expected)); }
  function array(value, path, min, max) {
    if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, 'expected array of length ' + min + '..' + max);
    for (var i=0;i<value.length;i++) if (!own(value,i)) fail(path+'['+i+']','sparse arrays are not JSON data');
  }
  function unique(values, path) { if (new Set(values).size !== values.length) fail(path, 'duplicate values'); }
  function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.keys(value).forEach(function (k) { deepFreeze(value[k]); }); Object.freeze(value); }
    return value;
  }
  function jsonCopy(value, path) {
    // Reject non-JSON input rather than silently losing fields/functions in snapshots.
    function check(v, p) {
      if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
      if (typeof v === 'number' && Number.isFinite(v)) return;
      if (Array.isArray(v)) { array(v, p, 0, Number.MAX_SAFE_INTEGER); return v.forEach(function (x, i) { check(x, p + '[' + i + ']'); }); }
      if (!plain(v)) fail(p, 'expected JSON data');
      Object.keys(v).forEach(function (k) { if (forbidden.indexOf(k) >= 0) fail(p + '.' + k, 'unsafe key'); check(v[k], p + '.' + k); });
    }
    try { check(value, path); return clone(value); }
    catch (e) { if (e.name === 'CampaignError') throw e; fail(path, 'invalid/cyclic JSON data'); }
  }
  function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(value[k]); }).join(',') + '}';
  }
  async function hash(value) {
    var crypto = node ? require('node:crypto').webcrypto : root.crypto;
    if (!crypto || !crypto.subtle) fail('hash', 'SHA-256 requires HTTPS or localhost');
    var bytes = new TextEncoder().encode(canonical(value));
    var digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }
  function counts(value, path) {
    object(value, path, itemIds, []);
    Object.keys(value).forEach(function (k) { integer(value[k], path + '.' + k, 0, 99); });
  }
  function actorSettings(value, path, partial) {
    object(value, path, partial ? actorKeys : settingsKeys, partial ? [] : settingsKeys);
    var bounds = { maxHp: [1,9999], startGold: [0,999999], passiveIncome: [0,9999], startRerolls: [0,99], deathHpBonus: [0,9999], targetLaps: [1,20], shovelCost: [0,999999], shovelUpgradeBase: [1,999999], shopUnlockCost: [0,999999], spammableUnder: [0,999999] };
    Object.keys(bounds).forEach(function (key) { if (own(value, key)) integer(value[key], path + '.' + key, bounds[key][0], bounds[key][1]); });
    if (own(value, 'startItems')) counts(value.startItems, path + '.startItems');
    if (!partial) {
      equal(value.gameMode, 'race', path + '.gameMode'); equal(value.randomOrder, false, path + '.randomOrder');
      oneOf(value.tileMix, ['balanced','random'], path + '.tileMix');
      object(value.tileWeights, path + '.tileWeights', tileKinds);
      var sum = 0; tileKinds.forEach(function (k) { integer(value.tileWeights[k], path + '.tileWeights.' + k, 0, 99); sum += value.tileWeights[k]; });
      if (!sum) fail(path + '.tileWeights', 'at least one weight must be positive');
    }
  }
  function validateRules(rules) {
    object(rules, 'rules', ['maxChallenges','maxStars','coOp','solo','sporeMine']);
    equal(rules.maxChallenges, 4, 'rules.maxChallenges'); equal(rules.maxStars, 5, 'rules.maxStars');
    object(rules.coOp, 'rules.coOp', ['minHumans','maxHumans','disconnectBehavior','abandonWhenAllHumansOffline','reconnectResume','petrifiedImmuneToDamage','petrifiedImmuneToEffects','petrifiedUpkeep','restoreGraceSeconds']);
    var fixed = { minHumans:2, maxHumans:3, disconnectBehavior:'petrify', abandonWhenAllHumansOffline:true, reconnectResume:'nextOwnTurn', petrifiedImmuneToDamage:true, petrifiedImmuneToEffects:true, petrifiedUpkeep:'advanceOwnedResourcesAndTimers' };
    Object.keys(fixed).forEach(function (k) { equal(rules.coOp[k], fixed[k], 'rules.coOp.' + k); });
    integer(rules.coOp.restoreGraceSeconds, 'rules.coOp.restoreGraceSeconds', 1, 3600);
    object(rules.solo, 'rules.solo', ['disconnectBehavior','reconnectGraceSeconds','restoreGraceSeconds']);
    equal(rules.solo.disconnectBehavior, 'pause', 'rules.solo.disconnectBehavior');
    integer(rules.solo.reconnectGraceSeconds, 'rules.solo.reconnectGraceSeconds', 1, 3600); integer(rules.solo.restoreGraceSeconds, 'rules.solo.restoreGraceSeconds', 1, 3600);
    object(rules.sporeMine, 'rules.sporeMine', ['immuneAlliedPlayers','plantBlastTargets']);
    equal(rules.sporeMine.immuneAlliedPlayers, true, 'rules.sporeMine.immuneAlliedPlayers'); equal(rules.sporeMine.plantBlastTargets, 'allOwners', 'rules.sporeMine.plantBlastTargets');
  }
  function validateModifier(m, path, map) {
    if (!plain(m) || !own(modifierKeys, m.type)) fail(path + '.type', 'unknown modifier type');
    object(m, path, ['type','target'].concat(modifierKeys[m.type])); oneOf(m.target, ['humans','boss'], path + '.target');
    switch (m.type) {
      case 'startingGold': oneOf(m.operation, ['multiply','add'], path + '.operation'); integer(m.value, path + '.value', m.operation === 'multiply' ? 0 : -999999, m.operation === 'multiply' ? 100 : 999999); break;
      case 'diceStepsOffset': integer(m.value, path + '.value', -6, 6); equal(m.minimum, 0, path + '.minimum'); break;
      case 'incomeMultiplier':
        number(m.value, path + '.value', 0, 10); array(m.sources, path + '.sources', 2, 2); unique(m.sources, path + '.sources'); m.sources.forEach(function (x) { oneOf(x, ['passive','plants'], path + '.sources'); }); equal(m.rounding, 'floorPerUpkeep', path + '.rounding'); break;
      case 'forbidShopUnlock': break;
      case 'forbidPlants': case 'forbidItemUse':
        var key = m.type === 'forbidPlants' ? 'plantIds' : 'itemIds', known = m.type === 'forbidPlants' ? plantIds : itemIds;
        array(m[key], path + '.' + key, 1, known.length); unique(m[key], path + '.' + key); m[key].forEach(function (x) { oneOf(x, known, path + '.' + key); }); break;
      case 'initialEffect': oneOf(m.effect, Object.keys(D.EFFECTS), path + '.effect'); integer(m.turns, path + '.turns', 1, 10000); integer(m.power, path + '.power', 1, 10000); break;
      case 'initialItemCount': oneOf(m.itemId, itemIds, path + '.itemId'); integer(m.count, path + '.count', 0, 99); break;
      case 'plantCostOverride': oneOf(m.plantId,plantIds,path+'.plantId');integer(m.cost,path+'.cost',0,999999);break;
      case 'plantRechargeOverride': oneOf(m.plantId, plantIds, path + '.plantId'); integer(m.turns, path + '.turns', 0, 10000); break;
      case 'startingCheckpoint':
        integer(m.checkpointIndex, path + '.checkpointIndex', 1, map.checkpoints.length); equal(m.markVisited, 'throughSpawn', path + '.markVisited'); equal(m.setRespawnCheckpoint, true, path + '.setRespawnCheckpoint'); equal(m.triggerLanding, false, path + '.triggerLanding'); break;
      case 'initialMaxHpRatio':
        equal(m.target, 'humans', path + '.target'); equal(m.reference, 'boss', path + '.reference'); number(m.value, path + '.value', 0.0001, 100); equal(m.rounding, 'floor', path + '.rounding'); equal(m.minimum, 1, path + '.minimum'); equal(m.setCurrentHpToMax, true, path + '.setCurrentHpToMax'); break;
    }
  }
  function compileMap(source, mapId, path) {
    if (!plain(source)) fail(path, 'map source missing');
    equal(source.id, mapId, path + '.id');
    // Bound expansion before the shared builder allocates its graph/plots.
    var cells = 0, xs = [], ys = [];
    array(source.paths, path + '.paths', 1, 200);
    var waypointCount = 0;
    source.paths.forEach(function(p) {
      if (!plain(p)) fail(path + '.paths', 'each path must be an object');
      array(p.waypoints, path + '.waypoints', 2, 4000);
      waypointCount += p.waypoints.length;
      if (waypointCount > 4000) fail(path, 'too many waypoints (max 4000)');
    });
    if (Array.isArray(source.paths)) source.paths.forEach(function (p) {
      if (!p || !Array.isArray(p.waypoints)) return;
      p.waypoints.forEach(function (xy) { if (!Array.isArray(xy) || xy.length !== 2) return; integer(xy[0], path + '.x', -512, 512); integer(xy[1], path + '.y', -512, 512); xs.push(xy[0]); ys.push(xy[1]); });
      for (var i=1;i<p.waypoints.length;i++) { var a=p.waypoints[i-1], b=p.waypoints[i]; if (Array.isArray(a) && Array.isArray(b)) cells += Math.abs(a[0]-b[0]) + Math.abs(a[1]-b[1]); }
      if (p.closed) { var first=p.waypoints[0],last=p.waypoints[p.waypoints.length-1]; if(Array.isArray(first)&&Array.isArray(last))cells+=Math.abs(first[0]-last[0])+Math.abs(first[1]-last[1]); }
    });
    if (cells > 20000 || (xs.length && (Math.max.apply(null,xs)-Math.min.apply(null,xs)+5)*(Math.max.apply(null,ys)-Math.min.apply(null,ys)+5)>65536)) fail(path, 'map exceeds campaign graph/plot limits');
    var result = M.validateMap(source); if (!result.ok) fail(path, result.error);
    var map = result.built, byId = new Map(map.tiles.map(function (t) { return [t.id,t]; })), reverse = new Map();
    unique(map.checkpoints, path + '.checkpoints'); if (map.checkpoints.indexOf(map.start)>=0) fail(path + '.checkpoints', 'start cannot also be a checkpoint');
    map.tiles.forEach(function(t){if (!t.out.length) fail(path, 'dead end at ' + t.id); t.out.forEach(function(next){if (!byId.has(next)) fail(path,'missing road '+next);if (!reverse.has(next))reverse.set(next,[]);reverse.get(next).push(t.id);});});
    function reachable(backwards) { var seen=new Set([map.start]),queue=[map.start]; for(var i=0;i<queue.length;i++)(backwards?reverse.get(queue[i])||[]:byId.get(queue[i]).out).forEach(function(next){if(!seen.has(next)){seen.add(next);queue.push(next);}});return seen.size; }
    if(reachable(false)!==map.tiles.length||reachable(true)!==map.tiles.length)fail(path,'all roads/checkpoints must be reachable from start and able to return to start');
    return map;
  }
  function validateIdentity(value) {
    object(value, 'rulesIdentity', ['id','files']);
    if (typeof value.id!=='string'||!/^[a-f0-9]{64}$/.test(value.id))fail('rulesIdentity.id','expected SHA-256');
    var required=['shared/data.js','shared/maps.js','shared/engine.js','shared/ai.js','shared/ai-hard.js','server/gameloop.js','shared/campaign.js','shared/campaign-progress.js','server/campaign-rooms.js','shared/campaign-rules.js','server/campaign-lobby.js','shared/bot-profiles.js','shared/ai-eris.js'];
    object(value.files,'rulesIdentity.files',required);
    required.forEach(function(k){if(typeof value.files[k]!=='string'||!/^[a-f0-9]{64}$/.test(value.files[k]))fail('rulesIdentity.files.'+k,'expected SHA-256');});
  }
  function parse(textValue) {
    try { return JSON.parse(textValue); } catch (e) { fail('catalogue', 'invalid JSON: ' + e.message); }
  }
  function mergeActor(settings, overrides, map) {
    var actor = {}; actorKeys.forEach(function(k){actor[k]=clone(settings[k]);});
    Object.keys(overrides).forEach(function(k){actor[k]=k==='startItems'?Object.assign({},actor[k],overrides[k]):clone(overrides[k]);});
    Object.keys(actor.startItems).forEach(function(k){if(actor.startItems[k]===0)delete actor.startItems[k];});
    return Object.assign(actor, { startHp:actor.maxHp, initialEffects:[], startingPosition:{tileId:map.start,lastCheckpoint:map.start,cpVisited:{},laps:0}, diceStepsOffset:0, minimumSteps:0, incomeMultiplier:1, plantRechargeOverrides:{}, plantCostOverrides:{}, bans:{shopUnlock:false,plants:[],itemUse:[]} });
  }
  function resolveStage(stage, map, selection) {
    array(selection, 'challengeIds', 0, 4); unique(selection, 'challengeIds');
    selection.forEach(function(id){if(!stage.challenges.some(function(c){return c.id===id;}))fail('challengeIds','unknown challenge '+id+' for '+stage.id);});
    var selected=stage.challenges.filter(function(c){return selection.indexOf(c.id)>=0;}), actors={humans:mergeActor(stage.settings,stage.sideOverrides.humans,map),boss:mergeActor(stage.settings,stage.sideOverrides.boss,map)},deferred=[],assigned={};
    function assign(target,key,value,path){var marker=target+'.'+key;if(own(assigned,marker)&&canonical(assigned[marker])!==canonical(value))fail(path,'conflicting modifiers for '+marker);assigned[marker]=value;}
    selected.forEach(function(c){c.modifiers.forEach(function(m){
      var a=actors[m.target],path=stage.id+'.'+c.id;
      switch(m.type){
        case 'startingGold':a.startGold=m.operation==='multiply'?a.startGold*m.value:a.startGold+m.value;break;
        case 'diceStepsOffset':a.diceStepsOffset+=m.value;break;
        case 'incomeMultiplier':a.incomeMultiplier*=m.value;break;
        case 'forbidShopUnlock':a.bans.shopUnlock=true;break;
        case 'forbidPlants':a.bans.plants=Array.from(new Set(a.bans.plants.concat(m.plantIds)));break;
        case 'forbidItemUse':a.bans.itemUse=Array.from(new Set(a.bans.itemUse.concat(m.itemIds)));break;
        case 'initialEffect':assign(m.target,'effect:'+m.effect,m,path);if(!a.initialEffects.some(function(e){return e.effect===m.effect;}))a.initialEffects.push({effect:m.effect,turns:m.turns,power:m.power});break;
        case 'initialItemCount':assign(m.target,'item:'+m.itemId,m.count,path);if(m.count===0)delete a.startItems[m.itemId];else a.startItems[m.itemId]=m.count;break;
        case 'plantCostOverride':assign(m.target,'cost:'+m.plantId,m.cost,path);a.plantCostOverrides[m.plantId]=m.cost;break;
        case 'plantRechargeOverride':assign(m.target,'recharge:'+m.plantId,m.turns,path);a.plantRechargeOverrides[m.plantId]=m.turns;break;
        case 'startingCheckpoint':assign(m.target,'spawn',m.checkpointIndex,path);var at=map.checkpoints[m.checkpointIndex-1],visited={};map.checkpoints.slice(0,m.checkpointIndex).forEach(function(id){visited[id]=true;});a.startingPosition={tileId:at,lastCheckpoint:at,cpVisited:visited,laps:0};break;
        case 'initialMaxHpRatio':assign(m.target,'maxHp',m,path);deferred.push(m);break;
      }
    });});
    deferred.forEach(function(m){actors[m.target].maxHp=Math.max(m.minimum,Math.floor(actors[m.reference].maxHp*m.value));actors[m.target].startHp=actors[m.target].maxHp;});
    Object.keys(actors).forEach(function(role){var a=actors[role];integer(a.startGold,stage.id+'.'+role+'.resolved.startGold',0,999999);integer(a.maxHp,stage.id+'.'+role+'.resolved.maxHp',1,9999);});
    return { stageId:stage.id,stageVersion:stage.version,name:stage.name,boss:clone(stage.boss),mapId:stage.mapId,settings:clone(stage.settings),actors:actors,selectedChallengeIds:selected.map(function(c){return c.id;}),selectedChallenges:clone(selected) };
  }

  async function loadCatalog(input, options) {
    options=options||{};var raw=jsonCopy(typeof input==='string'?parse(input):input,'catalogue');
    object(raw,'catalogue',['schemaVersion','catalogVersion','contractVersion','campaignId','aiLevelVersion','rules','stages','maps'],['schemaVersion','catalogVersion','contractVersion','campaignId','aiLevelVersion','rules','stages']);
    equal(raw.schemaVersion,VERSION,'schemaVersion');integer(raw.catalogVersion,'catalogVersion',1,1000000);equal(raw.contractVersion,2,'contractVersion');id(raw.campaignId,'campaignId');equal(raw.aiLevelVersion,D.AI_LEVEL_VERSION,'aiLevelVersion');validateRules(raw.rules);
    var sources=jsonCopy(options.maps||{},'maps');object(sources,'maps',Object.keys(sources),[]);
    var embedded=own(raw,'maps')?raw.maps:{};object(embedded,'catalogue.maps',plain(embedded)?Object.keys(embedded):[],[]);
    Object.keys(embedded).forEach(function(key){id(key,'catalogue.maps.'+key);if(own(sources,key))fail('catalogue.maps.'+key,'cannot shadow a published built-in map; use a new ID');sources[key]=clone(embedded[key]);});
    var rules=jsonCopy(options.rules,'rulesIdentity');validateIdentity(rules);
    array(raw.stages,'stages',1,100);var stages=new Map(),orders=new Set(),challengeIds=new Set(),compiled={},usedSources={};
    raw.stages.forEach(function(stage,i){
      var path='stages['+i+']';object(stage,path,['id','version','order','name','mapId','boss','prerequisites','unlockBotId','settings','sideOverrides','challenges']);
      id(stage.id,path+'.id');if(stages.has(stage.id))fail(path+'.id','duplicate stage ID');integer(stage.version,path+'.version',1,1000000);integer(stage.order,path+'.order',1,10000);if(orders.has(stage.order))fail(path+'.order','duplicate stage order');orders.add(stage.order);text(stage.name,path+'.name');id(stage.mapId,path+'.mapId');
      if(!own(compiled,stage.mapId)){compiled[stage.mapId]=compileMap(sources[stage.mapId],stage.mapId,path+'.mapId('+stage.mapId+')');usedSources[stage.mapId]=clone(sources[stage.mapId]);}
      object(stage.boss,path+'.boss',['profileId','profileVersion','aiLevel']);oneOf(stage.boss.aiLevel,D.AI_LEVELS,path+'.boss.aiLevel');var profile=Profiles.get(stage.boss.profileId);if(!profile)fail(path+'.boss.profileId','unknown profileId');equal(stage.boss.profileVersion,profile.version,path+'.boss.profileVersion');equal(stage.boss.aiLevel,profile.baseLevel,path+'.boss.aiLevel');if(!Profiles.supports(profile,'race'))fail(path+'.boss','profile does not support Race');
      if(stage.unlockBotId!==null)oneOf(stage.unlockBotId,Profiles.profiles.map(function(p){return p.id;}),path+'.unlockBotId');
      array(stage.prerequisites,path+'.prerequisites',0,99);unique(stage.prerequisites,path+'.prerequisites');stage.prerequisites.forEach(function(x){id(x,path+'.prerequisites');});
      actorSettings(stage.settings,path+'.settings',false);object(stage.sideOverrides,path+'.sideOverrides',['humans','boss']);actorSettings(stage.sideOverrides.humans,path+'.sideOverrides.humans',true);actorSettings(stage.sideOverrides.boss,path+'.sideOverrides.boss',true);
      array(stage.challenges,path+'.challenges',4,4);
      stage.challenges.forEach(function(c,j){var p=path+'.challenges['+j+']';object(c,p,['id','version','title','description','modifiers']);id(c.id,p+'.id');if(challengeIds.has(c.id))fail(p+'.id','duplicate challenge ID');challengeIds.add(c.id);integer(c.version,p+'.version',1,1000000);text(c.title,p+'.title');text(c.description,p+'.description',1200);array(c.modifiers,p+'.modifiers',1,16);c.modifiers.forEach(function(m,k){validateModifier(m,p+'.modifiers['+k+']',compiled[stage.mapId]);});});
      for(var mask=0;mask<16;mask++)resolveStage(stage,compiled[stage.mapId],stage.challenges.filter(function(_,n){return mask&(1<<n);}).map(function(c){return c.id;}));
      stages.set(stage.id,stage);
    });
    var visiting=new Set(),visited=new Set();function visit(stage){if(visiting.has(stage.id))fail('prerequisites','cycle at '+stage.id);if(visited.has(stage.id))return;visiting.add(stage.id);stage.prerequisites.forEach(function(id){if(!stages.has(id))fail(stage.id+'.prerequisites','unknown stage '+id);visit(stages.get(id));});visiting.delete(stage.id);visited.add(stage.id);}stages.forEach(visit);
    var ordered=Array.from(stages.values()).sort(function(a,b){return a.order-b.order;}),mapHashes={},policyHashes={};
    for(var mapId of Object.keys(compiled))mapHashes[mapId]=await hash({source:usedSources[mapId],compiled:compiled[mapId]});
    for(var stage of ordered)policyHashes[stage.id]=await hash({profile:stage.boss,aiLevelVersion:raw.aiLevelVersion,ai:rules.files['shared/ai.js'],hard:stage.boss.aiLevel==='hard'?rules.files['shared/ai-hard.js']:null,registry:rules.files['shared/bot-profiles.js'],eris:stage.boss.profileId==='eris'?rules.files['shared/ai-eris.js']:null});
    var identity={catalogHash:await hash(raw),rulesHash:rules.id,mapHashes:mapHashes,policyHashes:policyHashes};
    deepFreeze(raw);deepFreeze(compiled);deepFreeze(usedSources);deepFreeze(rules);deepFreeze(identity);
    function getStage(id){if(!stages.has(id))fail('stageId','unknown stage '+id);return stages.get(id);}
    function resolve(id,selected){var stage=getStage(id);return deepFreeze(resolveStage(stage,compiled[stage.mapId],selected===undefined?[]:selected));}
    function availability(id,selected,runtime,runType){
      var config=resolve(id,selected),reasons=[],missing=[];runtime=runtime||{};runType=runType||'solo';oneOf(runType,['solo','coop'],'runType');
      if(runtime.profiles&&!runtime.profiles.includes(config.boss.profileId))reasons.push('profile:'+config.boss.profileId);
      if(runtime[runType]!==true)reasons.push('mode:'+runType);
      config.selectedChallenges.forEach(function(c){c.modifiers.forEach(function(m){if(!runtime.modifiers||typeof runtime.modifiers[m.type]!=='function'){if(missing.indexOf(m.type)<0)missing.push(m.type);}});});
      return {playable:reasons.length===0&&missing.length===0,missingModes:reasons,missingModifiers:missing};
    }
    async function snapshot(spec){
      object(spec,'attempt',['attemptId','createdAt','stageId','challengeIds','runType','participants','seed']);
      if(typeof spec.attemptId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(spec.attemptId))fail('attemptId','expected UUID');
      integer(spec.createdAt,'createdAt',0,Number.MAX_SAFE_INTEGER);integer(spec.seed,'seed',0,4294967295);oneOf(spec.runType,['solo','coop'],'runType');
      array(spec.participants,'participants',spec.runType==='solo'?1:raw.rules.coOp.minHumans,spec.runType==='solo'?1:raw.rules.coOp.maxHumans);
      var accounts=[];spec.participants.forEach(function(p,i){object(p,'participants['+i+']',['userId']);if(typeof p.userId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(p.userId))fail('participants['+i+'].userId','expected account UUID');accounts.push(p.userId.toLowerCase());});unique(accounts,'participants');
      var config=resolve(spec.stageId,spec.challengeIds),stage=getStage(spec.stageId),roster=[];
      accounts.forEach(function(userId,i){roster.push({playerId:i===0?0:i+1,kind:'human',side:'humans',userId:userId});});roster.splice(1,0,{playerId:1,kind:'ai',side:'boss',profileId:stage.boss.profileId,profileVersion:stage.boss.profileVersion,aiLevel:stage.boss.aiLevel});
      var out={format:'garden-gauntlet-campaign-attempt',schemaVersion:VERSION,status:'prepared',attemptId:spec.attemptId,createdAt:spec.createdAt,campaignId:raw.campaignId,stageId:stage.id,stageVersion:stage.version,catalogVersion:raw.catalogVersion,contractVersion:raw.contractVersion,aiLevelVersion:raw.aiLevelVersion,runType:spec.runType,seed:spec.seed,selectedChallengeIds:config.selectedChallengeIds,roster:roster,catalogSnapshot:clone(raw),mapSources:clone(usedSources),mapSnapshot:clone(compiled[stage.mapId]),rulesSnapshot:clone(rules),resolved:clone(config),identity:{catalogHash:identity.catalogHash,mapHash:mapHashes[stage.mapId],rulesHash:identity.rulesHash,policyHash:policyHashes[stage.id],resolvedHash:await hash(config)}};
      out.snapshotHash=await hash(out);return deepFreeze(out);
    }
    async function prepareAttempt(spec,runtime){var plan=await snapshot(spec),a=availability(plan.stageId,plan.selectedChallengeIds,runtime,plan.runType);if(!a.playable)fail('runtime','campaign mode/modifier handlers are unavailable: '+a.missingModes.concat(a.missingModifiers).join(', '),'unsupported_runtime');return plan;}
    return Object.freeze({source:raw,identity:identity,rules:rules,maps:compiled,mapSources:usedSources,listStages:function(){return ordered.slice();},getStage:getStage,resolve:resolve,availability:availability,snapshot:snapshot,prepareAttempt:prepareAttempt});
  }
  async function restoreAttempt(input,currentRules){
    var saved=jsonCopy(input,'snapshot');equal(saved.format,'garden-gauntlet-campaign-attempt','snapshot.format');equal(saved.schemaVersion,VERSION,'snapshot.schemaVersion');equal(saved.status,'prepared','snapshot.status');
    var digest=saved.snapshotHash;delete saved.snapshotHash;if(await hash(saved)!==digest)fail('snapshotHash','snapshot content differs','invalid_snapshot');
    validateIdentity(currentRules);if(currentRules.id!==saved.rulesSnapshot.id||canonical(currentRules.files)!==canonical(saved.rulesSnapshot.files))fail('rulesIdentity','pinned gameplay/policy version is unavailable','incompatible_rules');
    var catalog=await loadCatalog(saved.catalogSnapshot,{maps:Object.fromEntries(Object.entries(saved.mapSources).filter(function(pair){return !saved.catalogSnapshot.maps||!own(saved.catalogSnapshot.maps,pair[0]);})),rules:saved.rulesSnapshot});
    var participants=saved.roster.filter(function(p){return p.kind==='human';}).map(function(p){return{userId:p.userId};});
    var verified=await catalog.snapshot({attemptId:saved.attemptId,createdAt:saved.createdAt,stageId:saved.stageId,challengeIds:saved.selectedChallengeIds,runType:saved.runType,participants:participants,seed:saved.seed});
    if(canonical(verified)!==canonical(input))fail('snapshot','pinned context is inconsistent','invalid_snapshot');
    // Return context only. Never initialize or modify an existing engine game on restore.
    return verified;
  }
  async function load(options){
    options=options||{};var fetcher=options.fetch||root.fetch;if(typeof fetcher!=='function')fail('fetch','fetch is unavailable');
    var response=await fetcher(options.url||'/campaign/catalog',{cache:'no-store'});if(!response.ok)fail('catalogue','HTTP '+response.status,'catalogue_unavailable');
    var envelope=await response.json();object(envelope,'response',['catalog','maps','rules','identity','runtime']);
    object(envelope.runtime,'response.runtime',['solo','coop','modifiers','aiLevels','profiles']);
    array(envelope.runtime.profiles,'response.runtime.profiles',0,Profiles.profiles.length);unique(envelope.runtime.profiles,'response.runtime.profiles');envelope.runtime.profiles.forEach(function(id){oneOf(id,Profiles.profiles.map(function(p){return p.id;}),'response.runtime.profiles');});
    array(envelope.runtime.aiLevels,'response.runtime.aiLevels',0,D.AI_LEVELS.length);unique(envelope.runtime.aiLevels,'response.runtime.aiLevels');envelope.runtime.aiLevels.forEach(function(level){oneOf(level,D.AI_LEVELS,'response.runtime.aiLevels');});
    ['solo','coop'].forEach(function(k){if(typeof envelope.runtime[k]!=='boolean')fail('response.runtime.'+k,'expected boolean');});
    object(envelope.runtime.modifiers,'response.runtime.modifiers',Object.keys(modifierKeys),[]);
    Object.keys(envelope.runtime.modifiers).forEach(function(k){if(typeof envelope.runtime.modifiers[k]!=='boolean')fail('response.runtime.modifiers.'+k,'expected boolean');});
    if(!node&&root.GGReplayRules&&canonical(root.GGReplayRules)!==canonical(envelope.rules))fail('rulesIdentity','reload the page to use the server gameplay version','catalogue_mismatch');
    var catalog=await loadCatalog(envelope.catalog,{maps:envelope.maps,rules:envelope.rules});
    if(canonical(catalog.identity)!==canonical(envelope.identity))fail('response.identity','server/browser catalogue identity differs','catalogue_mismatch');
    return {catalog:catalog,runtime:deepFreeze(envelope.runtime)};
  }
  var API={VERSION:VERSION,modifierTypes:Object.freeze(Object.keys(modifierKeys)),loadCatalog:loadCatalog,restoreAttempt:restoreAttempt,load:load,hash:hash,canonical:canonical};
  root.GGCampaign=API;if(node)module.exports=API;
})(typeof window!=='undefined'?window:globalThis);
