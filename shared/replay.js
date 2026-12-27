/* Portable match recording: initial state + RFC 6902 patches, full logs and actions.
 * Replay data never enters engine state or consumes the engine/policy RNG. */
(function(root){
 'use strict';
 var originals=new WeakMap(),VERSION=1;
 function copy(value){return JSON.parse(JSON.stringify(value));}
 function snapshot(state){return JSON.parse(JSON.stringify(state,function(key,value){
  if(key==='distToStart'||key==='rev')return undefined;
  if(['userId','accountId','ownerId','resumeToken','accessToken','refreshToken','passHash','salt','email','signing_secret','signingSecret','authorization','token','secret'].indexOf(key)>=0)return undefined;
  if(key==='avatar'&&typeof value==='string'&&value.indexOf('data:')===0)return undefined;
  return value;
 }));}
 function escapeKey(value){return String(value).replace(/~/g,'~0').replace(/\//g,'~1');}
 function diff(a,b,path,out){
  if(a===b)return;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b)){out.push({op:'replace',path:path,value:copy(b)});return;}
  if(Array.isArray(a)){
   for(var i=0;i<Math.min(a.length,b.length);i++)diff(a[i],b[i],path+'/'+i,out);
   for(var j=a.length-1;j>=b.length;j--)out.push({op:'remove',path:path+'/'+j});
   for(var k=a.length;k<b.length;k++)out.push({op:'add',path:path+'/-',value:copy(b[k])});
   return;
  }
  Object.keys(a).forEach(function(key){if(path===''&&key==='log')return;if(!Object.prototype.hasOwnProperty.call(b,key))out.push({op:'remove',path:path+'/'+escapeKey(key)});});
  Object.keys(b).forEach(function(key){if(path===''&&key==='log')return;var next=path+'/'+escapeKey(key);if(!Object.prototype.hasOwnProperty.call(a,key))out.push({op:'add',path:next,value:copy(b[key])});else diff(a[key],b[key],next,out);});
 }
 function action(value){
  if(!value)return null;
  var out={type:value.type||value.a};
  if(out.type==='advance'){out.type=value.tile?'fork':'advanceMove';}
  ['plotId','typeId','facing','itemId','fortressId','targetPlayerId','tileId'].forEach(function(key){if(value[key]!==undefined)out[key]=value[key];});
  if(value.tile!==undefined)out.tileId=value.tile;
  if(out.type==='participation'){out.playerId=value.playerId;out.petrified=!!value.petrified;}
  if(out.type==='skipPetrifiedTurn')out.playerId=value.playerId;
  if(value.target===null)out.target=null;
  else if(value.target&&typeof value.target==='object'){out.target={};['playerId','fortressId','x','y','steps','effect'].forEach(function(key){if(value.target[key]!==undefined)out.target[key]=value.target[key];});}
  return out;
 }
 function catalog(D){return copy({plants:D.FORTRESSES,items:D.SUPPORT_ITEMS,effects:D.EFFECTS,gifts:D.GIFTS,hazards:D.DEBUFFS,metaEvents:D.META_EVENTS,facings:D.FACINGS});}
 function create(state,metadata){
  var initial=snapshot(state),complete=state.turn===1&&state.phase==='roll'&&state.winner===null;
  var rec={format:'garden-gauntlet-match',schemaVersion:VERSION,startedAt:new Date().toISOString(),complete:complete,coverage:{firstTurn:state.turn,firstPhase:state.phase,reason:complete?null:'Recording began after the match started.'},metadata:snapshot(metadata||{}),initialState:initial,events:[],log:copy(initial.log||[]),_state:initial};
  originals.set(rec,state);return rec;
 }
 function append(rec,before,after,info){
  info=info||{};var next=snapshot(after),patches=[];diff(rec._state,next,'',patches);
  var logs=info.logs?copy(info.logs):(next.log||[]).filter(function(line){return line.seq>(before.logSeq||0);});
  var p=before.players[before.current],entry={seq:rec.events.length+1,at:new Date().toISOString(),turn:before.turn,phase:before.phase,playerId:before.current,controller:info.source||'automatic',profileId:p.profileId||null,profileVersion:p.profileVersion||null,aiLevel:info.aiLevel||(p.kind==='ai'?p.aiLevel:null),action:action(info.action),patches:patches,logs:logs,logLength:(next.log||[]).length,combat:copy(info.combat||[])};
  if(info.reason)entry.reason=String(info.reason);
  if(info.attemptedAction)entry.attemptedAction=action(info.attemptedAction);
  if(info.synchronization)entry.logSnapshot=copy(next.log||[]);
  rec.events.push(entry);rec.log.push.apply(rec.log,logs);rec._state=next;originals.set(rec,after);
 }
 function sync(rec,state){
  if(originals.get(rec)===state)return;
  var next=snapshot(state);
  if(JSON.stringify(rec._state)!==JSON.stringify(next)){
   rec.complete=false;rec.coverage.reason='A state change occurred outside the recorder (or during an incompatible restore).';
   append(rec,rec._state,state,{source:'synchronization',reason:'unrecorded-state-change',synchronization:true});
  }
  originals.set(rec,state);
 }
 function record(rec,before,after,info){if(before===after)return;sync(rec,before);append(rec,before,after,info);}
 function capture(E,apply){var logs=[],combat=[];var state=E.observeLog(function(line){logs.push(copy(line));},function(){return E.observeCombat(function(event){combat.push(copy(event));},apply);});return{state:state,logs:logs,combat:combat};}
 function exported(rec,finalState,extra){
  sync(rec,finalState);var state=snapshot(finalState);return{format:rec.format,schemaVersion:VERSION,startedAt:rec.startedAt,exportedAt:new Date().toISOString(),complete:rec.complete,coverage:copy(rec.coverage),metadata:snapshot(Object.assign({},rec.metadata,extra||{})),initialState:copy(rec.initialState),events:copy(rec.events),log:copy(rec.log),finalState:state,outcome:{winner:state.winner,winnerTeam:state.winnerTeam==null?null:state.winnerTeam,turns:state.turn,finished:state.winner!==null},redactions:['Authentication/session fields and inline avatar images are excluded.','Campaign receipts contain this-run player IDs and rewards, not account IDs or prior account records.']};
 }
 function applyEvent(state,event){
  var out=copy(state);(event.patches||[]).forEach(function(patch){var parts=patch.path.split('/').slice(1).map(function(p){return p.replace(/~1/g,'/').replace(/~0/g,'~');});if(!parts.length){out=copy(patch.value);return;}var node=out;for(var i=0;i<parts.length-1;i++){if(['__proto__','constructor','prototype'].indexOf(parts[i])>=0)throw Error('Unsafe replay path');node=node[parts[i]];}var key=parts[parts.length-1];if(['__proto__','constructor','prototype'].indexOf(key)>=0)throw Error('Unsafe replay path');if(patch.op==='remove'){if(Array.isArray(node))node.splice(Number(key),1);else delete node[key];}else if(patch.op==='add'&&Array.isArray(node)){node.splice(key==='-'?node.length:Number(key),0,copy(patch.value));}else node[key]=copy(patch.value);});
  out.log=event.logSnapshot?copy(event.logSnapshot):(out.log||[]).concat(event.logs||[]).slice(-event.logLength);if(event.logLength===0)out.log=[];return out;
 }
 var API={VERSION:VERSION,create:create,record:record,capture:capture,exportMatch:exported,snapshot:snapshot,action:action,catalog:catalog,applyEvent:applyEvent};root.GGReplay=API;if(typeof module!=='undefined'&&module.exports)module.exports=API;
})(typeof self!=='undefined'?self:this);
