// Internal trusted persistence boundary. No HTTP/WS writer exposes these methods.
const C=require('../shared/campaign');
const P=require('../shared/campaign-progress');
const rulesVersion=require('../scripts/rules-version');
const {compatibleRules}=require('./campaign-rule-compatibility');
const copy=value=>JSON.parse(JSON.stringify(value));
function error(code,message){return Object.assign(new Error(message),{code});}
async function validatePlan(input){
  const plan=await C.restoreAttempt(input,compatibleRules(rulesVersion(),input?.rulesSnapshot));
  return copy(plan);
}
function attemptData(plan){
  return {attemptId:plan.attemptId,stageId:plan.stageId,stageVersion:plan.stageVersion,catalogVersion:plan.catalogVersion,
    runType:plan.runType,selectedChallengeIds:plan.selectedChallengeIds,
    unlockBotId:plan.catalogSnapshot.stages.find(s=>s.id===plan.stageId).unlockBotId};
}
function validateResult(plan,input){
  if(!input||Object.keys(input).some(k=>!['outcome','winnerPlayerId','finishedAt','reason'].includes(k)))throw error('invalid_result','Expected a terminal server result, not a star count');
  const {outcome,winnerPlayerId,finishedAt}=input;
  if(!['won','lost','abandoned','interrupted'].includes(outcome)||!Number.isSafeInteger(finishedAt)||finishedAt<plan.createdAt)throw error('invalid_result','Invalid outcome/time');
  const winner=plan.roster.find(p=>p.playerId===winnerPlayerId);
  if((outcome==='won'&&winner?.kind!=='human')||(outcome==='lost'&&winner?.kind!=='ai')||(['abandoned','interrupted'].includes(outcome)&&winnerPlayerId!==null))throw error('invalid_result','Winner and outcome disagree with pinned roster');
  if(input.reason!==undefined&&input.reason!==null&&(typeof input.reason!=='string'||input.reason.length>300))throw error('invalid_result','Invalid reason');
  return {outcome,winnerPlayerId,finishedAt,reason:input.reason||null};
}
function same(a,b){return C.canonical(a)===C.canonical(b);}
function sameResult(a,b){return a.outcome===b.outcome&&a.winnerPlayerId===b.winnerPlayerId&&a.reason===b.reason;}
function resultForGame(plan,game,finishedAt=Date.now()){
  if(!game||game.winner===null||game.winner===undefined)throw error('invalid_result','Engine game is not finished');
  const winner=plan.roster.find(p=>p.playerId===game.winner);
  return validateResult(plan,{outcome:winner?.kind==='human'?'won':'lost',winnerPlayerId:game.winner,finishedAt});
}
function award(plan,result,records,now,existingUnlocks=[]){
  const attempt=attemptData(plan),r=P.reward(attempt,result),updates=[],unlocks=[];
  const players=plan.roster.filter(p=>p.kind==='human').map(player=>{
    const previous=records.find(p=>p.userId===player.userId&&p.stageId===plan.stageId)||{userId:player.userId,...P.empty(plan.stageId)};
    const merged=P.merge(previous,attempt,result);
    if(r.earned)updates.push({...merged.progress,userId:player.userId});
    // A new unlock must have a solo-five source from THIS winning attempt.
    const candidate=r.earned===5&&plan.runType==='solo'?merged.unlockBotId:null;
    const unlocked=candidate&&!existingUnlocks.some(u=>u.userId===player.userId&&u.botId===candidate)?candidate:null;
    if(unlocked)unlocks.push({userId:player.userId,botId:unlocked,stageId:plan.stageId,attemptId:plan.attemptId,unlockedAt:now});
    return {userId:player.userId,playerId:player.playerId,earned:r.earned,color:r.color,
      previous:{soloBest:previous.soloBest,coopBest:previous.coopBest},progress:merged.progress,
      display:merged.display,unlockBotId:unlocked,summary:P.summary(merged.progress,r)};
  });
  return {updates,unlocks,receipt:{attemptId:plan.attemptId,stageId:plan.stageId,runType:plan.runType,
    outcome:result.outcome,earned:r.earned,color:r.color,finishedAt:result.finishedAt,committedAt:now,players}};
}
function ownAttempt(row,userId){
  if(!row||!row.plan.roster.some(p=>p.kind==='human'&&p.userId===userId))return null;
  const {plan}=row;
  return {attemptId:plan.attemptId,stageId:plan.stageId,runType:plan.runType,status:row.status,
    selectedChallengeIds:plan.selectedChallengeIds,createdAt:plan.createdAt,
    result:row.result,receipt:row.receipt?{...row.receipt,players:row.receipt.players.filter(p=>p.userId===userId)}:null};
}
module.exports={copy,error,validatePlan,validateResult,resultForGame,attemptData,same,sameResult,award,ownAttempt};
