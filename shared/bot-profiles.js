/* Versioned bot identity and legal action sets. Data only: safe in Node/browser.
 * Difficulty labels remain the four existing levels; a profile selects policy. */
(function(root){
 'use strict';
 const D=typeof module!=='undefined'&&module.exports?require('./data'):root.GGData;
 const freeze=x=>{if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;};
 const standardAvatars={baby:'sprout',easy:'cap',medium:'reed',hard:'thorn'};
 const profiles=freeze([
  ...D.AI_LEVELS.map(level=>({id:'builtin-'+level,version:1,name:D.AI_LEVEL_LABELS[level]+' AI',baseLevel:level,policy:level,policyVersion:1,modes:['race','2v2','survival'],portrait:'/art/bots/'+standardAvatars[level]+'.svg',unlockStageId:null,allowedPlants:null})),
  {id:'eris',version:1,name:'Eris',baseLevel:'hard',policy:'eris',policyVersion:1,modes:['race','2v2'],portrait:'/art/eris.webp',unlockStageId:'campaign-eris',allowedPlants:['sunbud','twinsun','wallnut','tallnut','chomper']}
 ]);
 function get(id){return profiles.find(p=>p.id===id)||null;}
 function resolve(player){
  const id=player.profileId||'builtin-'+D.normalizeAiLevel(player.aiLevel,'easy'),p=get(id);
  if(!p||(player.profileVersion!==undefined&&player.profileVersion!==p.version)||(p.unlockStageId&&player.profileVersion!==p.version))throw Object.assign(Error('Unavailable bot profile/version: '+id),{code:'profile_unavailable'});
  if(player.aiLevel!==undefined&&D.normalizeAiLevel(player.aiLevel,p.baseLevel)!==p.baseLevel)throw Object.assign(Error('Profile and difficulty disagree'),{code:'profile_mismatch'});
  return p;
 }
 function supports(p,mode){return !!p&&p.modes.includes(mode);}
 function available({hardEnabled=true,erisEnabled=true}={}){return profiles.filter(p=>p.id==='eris'?erisEnabled:p.baseLevel!=='hard'||hardEnabled);}
 function choices(mode,unlocked=[],options){return available(options).filter(p=>supports(p,mode)&&(!p.unlockStageId||unlocked.includes(p.id)));}
 function allowedPlant(player,type){if(player.kind!=='ai')return true;const p=resolve(player);return !p.allowedPlants||p.allowedPlants.includes(type);}
 function validateGame(g){
  for(const p of g.players)if(p.kind==='ai'&&!supports(resolve(p),g.gameMode))throw Object.assign(Error('Bot profile does not support '+g.gameMode),{code:'profile_mode'});
  for(const f of g.fortresses||[]){const owner=g.players[f.owner];if(owner&&!allowedPlant(owner,f.type))throw Object.assign(Error('Saved plant is outside the bot profile whitelist'),{code:'profile_action'});}
  return g;
 }
 const api={version:1,profiles,get,resolve,supports,available,choices,allowedPlant,validateGame};root.GGBotProfiles=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
