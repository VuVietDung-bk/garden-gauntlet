/* Executable Campaign modifier registry. Resolve in campaign.js, apply once here,
 * enforce ongoing policies in engine.js. Node/browser share the same code. */
(function(root){
 'use strict';
 var node=typeof module!=='undefined'&&module.exports,E=node?require('./engine'):root.GGEngine,C=node?require('./campaign'):root.GGCampaign;
 var copy=function(x){return JSON.parse(JSON.stringify(x));};
 function targets(g,plan,m,work){plan.roster.filter(function(p){return p.side===m.target;}).forEach(function(r){work(g.players[r.playerId],plan.resolved.actors[m.target]);});}
 var handlers={
  startingGold:function(g,p,m){targets(g,p,m,function(x,a){x.gold=a.startGold;});},
  diceStepsOffset:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.diceStepsOffset=a.diceStepsOffset;});},
  incomeMultiplier:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.incomeMultiplier=a.incomeMultiplier;});},
  forbidShopUnlock:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.bans.shopUnlock=a.bans.shopUnlock;});},
  forbidPlants:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.bans.plants=copy(a.bans.plants);});},
  forbidItemUse:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.bans.itemUse=copy(a.bans.itemUse);});},
  initialEffect:function(g,p,m){targets(g,p,m,function(x,a){var effect=a.initialEffects.find(function(e){return e.effect===m.effect;});if(!x.effects.some(function(e){return e.effect===effect.effect;})){E.addEffect(g,x,effect.effect,effect.turns,effect.power);x.effects[x.effects.length-1].appliedTurn=0;}});},
  initialItemCount:function(g,p,m){targets(g,p,m,function(x,a){if(a.startItems[m.itemId])x.items[m.itemId]=a.startItems[m.itemId];else delete x.items[m.itemId];});},
  plantCostOverride:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.plantCostOverrides[m.plantId]=a.plantCostOverrides[m.plantId];});},
  plantRechargeOverride:function(g,p,m){targets(g,p,m,function(x,a){x.campaignRules.plantRechargeOverrides[m.plantId]=a.plantRechargeOverrides[m.plantId];});},
  startingCheckpoint:function(g,p,m){targets(g,p,m,function(x,a){x.tile=a.startingPosition.tileId;x.lastCheckpoint=a.startingPosition.lastCheckpoint;x.cpVisited=copy(a.startingPosition.cpVisited);x.laps=0;});},
  initialMaxHpRatio:function(g,p,m){targets(g,p,m,function(x,a){x.hp=a.startHp;x.maxHp=a.maxHp;});}
 };
 function initialize(g,plan){
  if(g.campaign)throw Error('Campaign initial modifiers already applied');
  g.campaign={version:1,stageId:plan.stageId,stageVersion:plan.stageVersion,runType:plan.runType,challengeIds:plan.selectedChallengeIds.slice(),upkeepTurns:{},ownedUpkeepTicks:{}};
  plan.roster.forEach(function(r){var x=g.players[r.playerId],a=plan.resolved.actors[r.side];
   Object.assign(x,{campaignSide:r.side,hp:a.startHp,maxHp:a.maxHp,gold:a.startGold,passiveIncome:a.passiveIncome,rerolls:a.startRerolls,items:copy(a.startItems),petrified:false,
    campaignRules:{diceStepsOffset:0,incomeMultiplier:1,plantRechargeOverrides:{},plantCostOverrides:{},bans:{shopUnlock:false,plants:[],itemUse:[]}}});
  });
  plan.resolved.selectedChallenges.forEach(function(c){c.modifiers.forEach(function(m){if(typeof handlers[m.type]!=='function')throw Error('Unsupported Campaign modifier '+m.type);handlers[m.type](g,plan,m);});});
  return g;
 }
 function matches(g,plan){return !!g.campaign&&g.campaign.version===1&&g.campaign.stageId===plan.stageId&&g.campaign.runType===plan.runType&&JSON.stringify(g.campaign.challengeIds)===JSON.stringify(plan.selectedChallengeIds)&&plan.roster.every(function(r){
   var p=g.players[r.playerId],a=plan.resolved.actors[r.side],v=p&&p.campaignRules;
   return p&&p.campaignSide===r.side&&p.passiveIncome===a.passiveIncome&&v&&v.diceStepsOffset===a.diceStepsOffset&&v.incomeMultiplier===a.incomeMultiplier&&
    C.canonical(v.bans)===C.canonical(a.bans)&&C.canonical(v.plantRechargeOverrides)===C.canonical(a.plantRechargeOverrides)&&C.canonical(v.plantCostOverrides||{})===C.canonical(a.plantCostOverrides||{});
  });}
 var api={handlers:Object.freeze(handlers),initialize:initialize,matches:matches};root.GGCampaignRules=api;if(node)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
