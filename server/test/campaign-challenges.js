const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Rules=require('../../shared/campaign-rules'),{loadCampaign}=require('../campaign-loader');
const copy=x=>JSON.parse(JSON.stringify(x));
async function main(){const service=await loadCampaign(),catalog=service.catalog,unchanged=JSON.stringify(D);let cases=0;
 async function game(stage,mask,size=1){const ids=stage.challenges.filter((_,i)=>mask&(1<<i)).map(c=>c.id),plan=await catalog.prepareAttempt({attemptId:randomUUID(),createdAt:Date.now(),stageId:stage.id,challengeIds:ids,runType:size===1?'solo':'coop',participants:Array.from({length:size},()=>({userId:randomUUID()})),seed:712+mask},service.runtime);
  const players=plan.roster.map(r=>({kind:r.kind,profileId:r.profileId,profileVersion:r.profileVersion,aiLevel:r.aiLevel||'medium',name:r.side+r.playerId}));
  const g=Rules.initialize(E.createGame(stage.mapId,players,stage.settings.targetLaps,{...stage.settings,seed:plan.seed},plan.mapSnapshot),plan);return {g,plan};
 }
 for(const stage of catalog.listStages())for(let mask=0;mask<16;mask++)for(const size of [1,2,3]){
  const {g,plan}=await game(stage,mask,size);assert(Rules.matches(g,plan));assert.throws(()=>Rules.initialize(g,plan),/already/);
  for(const r of plan.roster){const p=g.players[r.playerId],a=plan.resolved.actors[r.side];assert.equal(p.hp,a.startHp);assert.equal(p.gold,a.startGold);assert.deepEqual(p.items,a.startItems);assert.equal(p.tile,a.startingPosition.tileId);assert.equal(p.laps,0);assert.deepEqual(p.cpVisited,a.startingPosition.cpVisited);assert.deepEqual(p.campaignRules.bans,a.bans);assert.deepEqual(p.campaignRules.plantRechargeOverrides,a.plantRechargeOverrides);}
  const before=g.players[0].gold,up=E.runUpkeep(g);assert.equal(up.players[0].gold-before,Math.floor(g.players[0].passiveIncome*g.players[0].campaignRules.incomeMultiplier));assert.strictEqual(E.runUpkeep(up),up,'upkeep at same owner turn is not repeated');
  if(size>1){assert(E.areAllies(up,0,2));assert(!E.areAllies(up,1,2));if(size===3)assert(E.areAllies(up,0,3));}
  cases++;
 }
 const stage=id=>catalog.getStage('campaign-'+id);
 let {g}=await game(stage('baby'),15);g=E.runUpkeep(g);g=E.rollDice(g,1);assert.equal(E.commitMove(g).pending,null);assert.equal(E.commitMove(g).players[0].tile,g.players[0].tile);assert.equal(E.commitMove(g).phase,'action');E.addEffect(g,g.players[0],'slow',2,2);assert.equal(E.commitMove(g).players[0].tile,g.players[0].tile,'Slow cannot turn zero dice steps back into one');
 g.phase='roll';g.players[0].items.gamble=1;g=E.useItem(g,'gamble',{steps:1});assert.equal(E.commitMove(g).players[0].tile,g.players[0].tile);
 ({g}=await game(stage('easy'),15));g.current=1;g=E.runUpkeep(g);g=E.rollDice(g,6);assert.equal(E.commitMove(g).pending.stepsLeft,7);g.phase='roll';g.players[1].items.gamble=1;g=E.useItem(g,'gamble',{steps:6});assert.equal(E.commitMove(g).pending.stepsLeft,7);
 let lucky=g.players[1].effects.find(e=>e.effect==='lucky');assert.equal(lucky.turns,100);g.phase='action';g=E.endTurn(g);assert.equal(g.players[1].effects.find(e=>e.effect==='lucky').turns,99);
 ({g}=await game(stage('baby'),15));g.players[0].gold=10000;g.phase='action';assert.equal(E.shopUnlockBlock(g),'challenge');assert.strictEqual(E.buyShop(g),g);g.current=1;g.players[1].gold=10000;assert.equal(E.shopUnlockBlock(g),null);
 ({g}=await game(stage('easy'),15));g.phase='action';g.players[0].gold=10000;assert.equal(E.plantBuildBlock(g,'twinsun'),'challenge');assert.strictEqual(E.buildFortress(g,g.map.plots[0].id,'twinsun','N'),g);g.current=1;g.players[1].gold=10000;assert.notEqual(E.plantBuildBlock(g,'twinsun'),'challenge');
 ({g}=await game(stage('medium'),15));assert.equal(g.players[1].items.antidote,10);assert.equal(g.players[1].items.heal,1);assert.equal(g.players[1].lastCheckpoint,'t41');assert.deepEqual(g.players[1].cpVisited,{t6:true,t41:true});
 g.phase='action';g.players[0].items.rocket=1;g.players[0].items.mine=1;assert.equal(E.itemUseBlock(g,'rocket'),'challenge');assert.equal(E.itemUseBlock(g,'mine'),'challenge');g.players[0].gold=10000;g.players[0].shopOwned=true;g.players[0].shopStock.rocket={n:1,cd:1};assert.equal(E.itemBuyBlock(g,'rocket'),null,'ban is on use, not loot/purchase');
 g.current=1;g.players[1].gold=10000;g=E.buildFortress(g,g.map.plots[0].id,'sunbud','N');assert.equal(g.players[1].recharge.sunbud,2);g.current=0;g=E.buildFortress(g,g.map.plots[1].id,'sunbud','N');assert.equal(g.players[0].recharge.sunbud,3);
 ({g}=await game(stage('hard'),15));assert.equal(g.players[0].hp,150);assert.equal(g.players[0].maxHp,150);assert.equal(g.players[1].maxHp,300);g.phase='action';g.players[0].gold=10000;assert.equal(E.plantBuildBlock(g,'tallnut'),'challenge');g.current=1;g.players[1].gold=10000;g=E.buildFortress(g,g.map.plots[0].id,'twinsun','N');assert.equal(g.players[1].recharge.twinsun,4);
 // One rounding on the whole income, including a future configurable ratio.
 ({g}=await game(stage('baby'),0));g.players[0].campaignRules.incomeMultiplier=.95;g.players[0].passiveIncome=7;g.players[0].gold=1000;g.phase='action';g=E.buildFortress(g,g.map.plots[0].id,'sunbud','N');g.turn=3;const start=g.players[0].gold;assert.equal(E.incomeOf(g,g.players[0],true),16);g=E.runUpkeep(g);assert.equal(g.players[0].gold-start,16);
 // Campaign ally targeting + mine remains destructive to every owner's plants.
 ({g}=await game(stage('baby'),0,3));g.phase='action';g.players[0].items.swap=1;assert.strictEqual(E.useItem(g,'swap',{playerId:2}),g);
 const plot=g.map.plots[0];g.players[0].gold=10000;g=E.buildFortress(g,plot.id,'puff','N');const puff=g.fortresses[0];g.current=1;g.players[1].items.rocket=2;g=E.useItem(g,'rocket',{fortressId:puff.id});assert(!g.fortresses.some(f=>f.id===puff.id));
 ({g}=await game(stage('baby'),0,2));g.players[0].gold=10000;g.phase='action';g=E.buildFortress(g,g.map.plots[0].id,'puff','N');const f=g.fortresses[0];g.mines=[{owner:0,x:f.x,y:f.y,fuse:1,radius:1,damage:100}];g.players[0].tile=g.map.tiles[0].id;const hp=g.players[0].hp;g=E.runUpkeep(g);assert(!g.fortresses.some(x=>x.id===f.id),'own puff destroyed by own mine');assert.equal(g.players[0].hp,hp,'allied bodies immune');
 // Half HP is initial only. Wipes keep the ordinary death bonus; CP2 is the
 // real respawn point, not just a UI marker.
 ({g}=await game(stage('hard'),15));g.players[0].hp=1;E.addEffect(g,g.players[0],'poison',3,10);g=E.runUpkeep(g);assert.equal(g.players[0].maxHp,175);assert.equal(g.players[0].hp,175);
 ({g}=await game(stage('medium'),15));g.current=1;g.players[1].hp=1;g.players[1].tile=g.map.start;E.addEffect(g,g.players[1],'poison',3,10);g=E.runUpkeep(g);assert.equal(g.players[1].tile,'t41');assert.equal(g.players[1].maxHp,325);assert.deepEqual(g.players[1].cpVisited,{t6:true,t41:true});
 // A Tall-nut belonging to another human covers our whole battery. The mine
 // destroys the boss plant but spends only one allied area shield hit.
 ({g}=await game(stage('baby'),0,2));g.current=1;
 const fort=(id,owner,type,x,y)=>({id,owner,type,x,y,plotId:id,shieldLeft:E.fortDef(type).shieldHp,cooldownLeft:0,disabledTurns:0});
 g.fortresses=[fort('nut',2,'tallnut',100,100),fort('a',0,'repeater',100,101),fort('b',2,'torch',101,100),fort('boss',1,'sunbud',99,100)];g.mines=[{owner:1,x:100,y:100,fuse:1,radius:1,damage:100}];g=E.runUpkeep(g);
 assert.deepEqual(g.fortresses.map(f=>f.id),['nut','a','b']);assert.equal(E.shieldLeftOf(g.fortresses[0]),1);assert.equal(E.effDamage(g,g.fortresses[1]),80,'allied Torchwood doubles damage');
 // Stone bodies cannot be targeted or rewound. Their plants can still attack,
 // protect allies and be destroyed by an enemy Rocket.
 g=E.setParticipation(g,2,true);g.current=0;g.phase='action';g.players[0].gold=10000;delete g.players[0].recharge.thyme;g.players[2].hp=73;g.players[2].tile=g.map.tiles[2].id;const stone=copy(g.players[2]);g=E.buildFortress(g,g.map.plots[0].id,'thyme','N');assert.equal(g.players[2].hp,stone.hp);assert.equal(g.players[2].tile,stone.tile);
 g.current=1;g.phase='action';g.players[1].items.rocket=1;g.players[1].usedItemThisTurn=false;g=E.useItem(g,'rocket',{fortressId:'b'});assert(!g.fortresses.some(f=>f.id==='nut'),'enemy rocket consumes allied Nut');
 const cactus=fort('launcher',0,'cactus',200,200);g.fortresses.push(cactus);g.current=0;assert.strictEqual(E.fireSniper(g,'launcher',2),g,'no targeting an ally/stone body');
 g.current=1;g=E.setParticipation(g,0,true);g=E.setParticipation(g,0,false);g.current=0; // next-own-turn wait is keyed to the disconnect turn only.
 g.players[0].resumeAfterTurn=g.turn;assert(E.skipsTurn(g));assert.equal(E.plantBuildBlock(g,'puff'),'challenge');assert.equal(E.itemBuyBlock(g,'heal'),'challenge');
 // Planning branches must not leak upkeep counters into the live game. Such a
 // leak made future real turns retain Action instead of entering Roll.
 ({g}=await game(stage('hard'),2,2));g.current=1;g=E.runUpkeep(g);g.players[1].gold=700;
 for(const phase of ['roll','rolled','action']){g.phase=phase;g.dice=4;const before=JSON.stringify(g),stats={};AI.decide(g,{level:'hard',stats});assert.equal(JSON.stringify(g),before,'Hard decision mutated live state in '+phase);}
 const projected={...g,simulatedKnockouts:{}};const clocks=copy(projected.campaign);const hypothetical=E.endTurn(projected);assert.deepEqual(projected.campaign,clocks);assert.equal(hypothetical.phase,'roll');assert.equal(E.endTurn(g).phase,'roll');
 // Every human seat is a legitimate enemy for Hard; stone bodies are never
 // substituted as targets when the only live rival occupies another seat.
 for(const target of [0,2,3]){({g}=await game(stage('hard'),0,3));g.current=1;g.phase='action';g.players[1].gold=0;g.players[1].items={};for(const id of [0,2,3]){if(id!==target)g=E.setParticipation(g,id,true);}g.players[target].hp=100;g.fortresses=[fort('boss-banana',1,'cactus',100,100)];const before=JSON.stringify(g),a=AI.decide(g,{level:'hard'});assert.equal(a.type,'fireSniper');assert.equal(a.targetPlayerId,target);assert.equal(JSON.stringify(g),before);}
 // Neutral events keep their ordinary scope/RNG even though the human bodies
 // are allies. Cover all five scopes, not only a hand-picked friendly event.
 ({g}=await game(stage('baby'),0,3));const nextTile=g.map.tiles.find(t=>t.id===g.map.start).out[0];g.phase='rolled';g.dice=1;g.tileType[nextTile]='meta';const scopes=new Set();
 function land(s){let n=E.commitMove(s);n=E.advanceMove(n);if(n.phase==='fork')n=E.advanceMove(n,nextTile);return n;}
 for(let seed=1;seed<=300;seed++){const campaign=copy(g);campaign.rng=seed;const ordinary=copy(campaign);delete ordinary.campaign;const a=land(campaign),b=land(ordinary);assert.deepEqual(a.players,b.players);assert.equal(a.rng,b.rng);assert.deepEqual(a.lastEvent,b.lastEvent);const event=D.META_EVENTS.find(f=>f.tiers.some(t=>t.text===a.lastEvent?.lines[0]?.text));if(event)scopes.add(event.scope);}
 assert.deepEqual([...scopes].sort(),['all','leader','lowest','others','random1'].sort());
 // Automatic fire remains active for stone owners, but excludes allied bodies.
 ({g}=await game(stage('baby'),0,2));let site;
 for(const plot of g.map.plots){for(const facing of Object.keys(D.FACINGS)){const coverage=E.previewCoverage(g,plot,'repeater',facing,2);const target=coverage.find(id=>id!==g.map.start);if(target){site={plot,facing,target};break;}}if(site)break;}
 assert(site);g.current=2;g.phase='action';g.players[2].gold=1000;g=E.buildFortress(g,site.plot.id,'repeater',site.facing);g=E.setParticipation(g,2,true);
 const predecessor=g.map.tiles.find(t=>t.out.includes(site.target));assert(predecessor);g.tileType[site.target]='blank';const cross=(source,id)=>{const s=copy(source);s.current=id;s.players[id].tile=predecessor.id;s.phase='rolled';s.dice=1;let n=E.commitMove(s);n=E.advanceMove(n);if(n.phase==='fork')n=E.advanceMove(n,site.target);return n;};
 assert.equal(cross(g,1).players[1].hp,260);assert.equal(cross(g,0).players[0].hp,300);
 assert.equal(JSON.stringify(D),unchanged);console.log('CP06 PASS: '+cases+' initialized combinations (80 × solo/2/3 humans), executable registry, role gates, move/Gamble 0/7, Lucky100, income floor, recharge, CP2/death bonus, alliances/mine/Tall-nut/stone, every human target and Hard simulation isolation.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
