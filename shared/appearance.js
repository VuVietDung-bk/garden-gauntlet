/* Presentation-only identity helpers. No engine/AI dependency or game RNG use.
 * Bot IDs travel in the existing small avatar string, so shuffle/restart need
 * no SQL schema change. Human emoji and uploaded photos remain untouched.
 */
(function(root){
 'use strict';
 var bots=['sprout','cap','reed','thorn'];
 function botId(avatar){var id=typeof avatar==='string'&&avatar.indexOf('bot:')===0?avatar.slice(4):'';return bots.includes(id)?id:null;}
 function botAvatar(slot){return 'bot:'+bots[((Number(slot)||0)%bots.length+bots.length)%bots.length];}
 function assignBotAvatars(seats){
  var used=new Set();
  seats.filter(function(s){return s.kind==='ai';}).slice().sort(function(a,b){return a.slot-b.slot;}).forEach(function(s){
   if(s.profileId==='eris'){if(!(typeof s.avatar==='string'&&s.avatar.startsWith('data:')))s.avatar='profile:eris';return;}
   if(s.avatar==='profile:eris')s.avatar=botAvatar(s.slot);
   var id=botId(s.avatar);
   if(!id||used.has(id))id=botId(botAvatar(s.slot));
   if(used.has(id))id=bots.find(function(candidate){return !used.has(candidate);});
   s.avatar='bot:'+id;used.add(id);
  });
 }
 function asset(kind,id){return '/art/'+kind+'/'+id+'.svg';}
 var api={version:1,bots:bots,botId:botId,botAvatar:botAvatar,assignBotAvatars:assignBotAvatars,asset:asset};
 root.GGAppearance=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
