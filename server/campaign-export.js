// Public replay/history projections. Never serialize the account-bound plan or
// receipt directly: their rosters/progress contain private account identifiers.
const Replay=require('../shared/replay');
const copy=value=>Replay.snapshot(value);
function provenance(plan){
 const stage=plan.catalogSnapshot.stages.find(s=>s.id===plan.stageId);
 return copy({provenanceVersion:1,attemptId:plan.attemptId,campaignId:plan.campaignId,
  stageId:plan.stageId,stageVersion:plan.stageVersion,catalogVersion:plan.catalogVersion,
  contractVersion:plan.contractVersion,aiLevelVersion:plan.aiLevelVersion,runType:plan.runType,
  boss:plan.resolved.boss,challengeIds:plan.selectedChallengeIds,identity:plan.identity,
  catalogSnapshot:plan.catalogSnapshot,mapSources:plan.mapSources,rulesSnapshot:plan.rulesSnapshot,
  resolvedSnapshot:plan.resolved,sideOverrides:stage.sideOverrides,
  roster:plan.roster.map(p=>({playerId:p.playerId,kind:p.kind,side:p.side,
   ...(p.kind==='ai'?{profileId:p.profileId,profileVersion:p.profileVersion,aiLevel:p.aiLevel}:{})}))});
}
function result(campaign){
 const terminal=campaign.terminal,receipt=campaign.receipt;
 return {outcome:terminal.outcome,winnerPlayerId:terminal.winnerPlayerId,
  winningSide:terminal.outcome==='won'?'humans':terminal.outcome==='lost'?'boss':null,
  finishedAt:terminal.finishedAt,reason:terminal.reason||null,saveStatus:campaign.saveStatus,
  earned:receipt?receipt.earned:null,color:receipt?receipt.color:null,
  receipt:receipt?{attemptId:receipt.attemptId,stageId:receipt.stageId,runType:receipt.runType,
   outcome:receipt.outcome,earned:receipt.earned,color:receipt.color,
   finishedAt:receipt.finishedAt,committedAt:receipt.committedAt,
   players:receipt.players.map(p=>({playerId:p.playerId,earned:p.earned,color:p.color}))}:null};
}
function history(campaign){
 const p=campaign.plan,r=campaign.receipt;
 return {attemptId:p.attemptId,stageId:p.stageId,stageVersion:p.stageVersion,runType:p.runType,
  boss:p.resolved.boss,challengeIds:p.selectedChallengeIds,identity:p.identity,
  outcome:campaign.terminal.outcome,earned:r?r.earned:null,color:r?r.color:null};
}
module.exports={provenance,result,history};
