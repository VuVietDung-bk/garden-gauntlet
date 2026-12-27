/* Pure Campaign records and presentation. Inputs at the write boundary are
 * validated server results; never accept a client-supplied earned star count. */
(function(root){
  'use strict';
  function fail(message){throw new Error('Campaign progress: '+message);}
  function count(n){if(!Number.isInteger(n)||n<0||n>5)fail('record must be 0..5');return n;}
  function display(soloBest,coopBest){
    count(soloBest);count(coopBest);
    return {blue:soloBest,gold:Math.max(0,coopBest-soloBest),empty:5-Math.max(soloBest,coopBest),
      slots:Array.from({length:5},function(_,i){return i<soloBest?'blue':i<coopBest?'gold':'empty';})};
  }
  function empty(stageId){return {stageId:stageId,soloBest:0,coopBest:0,soloRecord:null,coopRecord:null,unlockedAt:null,updatedAt:null};}
  function reward(attempt,result){
    if(['solo','coop'].indexOf(attempt.runType)<0)fail('invalid run type');
    var ids=attempt.selectedChallengeIds;
    if(!Array.isArray(ids)||ids.length>4||new Set(ids).size!==ids.length)fail('invalid challenge selection');
    if(['won','lost','abandoned','interrupted'].indexOf(result.outcome)<0)fail('invalid outcome');
    return {earned:result.outcome==='won'?ids.length+1:0,color:result.outcome==='won'?(attempt.runType==='solo'?'blue':'gold'):null};
  }
  function merge(previous,attempt,result){
    var old=previous||empty(attempt.stageId);count(old.soloBest);count(old.coopBest);
    if(old.stageId!==attempt.stageId)fail('stage mismatch');
    var r=reward(attempt,result),next=JSON.parse(JSON.stringify(old));
    var key=attempt.runType==='solo'?'solo':'coop';
    if(r.earned>next[key+'Best']){
      next[key+'Best']=r.earned;
      next[key+'Record']={attemptId:attempt.attemptId,challengeIds:attempt.selectedChallengeIds.slice(),
        earned:r.earned,stageVersion:attempt.stageVersion,catalogVersion:attempt.catalogVersion,achievedAt:result.finishedAt};
      if(next.unlockedAt===null)next.unlockedAt=result.finishedAt;
      next.updatedAt=Math.max(next.updatedAt||0,result.finishedAt);
    }
    var unlockBotId=next.soloBest===5?attempt.unlockBotId:null;
    return {progress:next,match:r,display:display(next.soloBest,next.coopBest),unlockBotId:unlockBotId||null};
  }
  function summary(progress,match){
    var d=display(progress.soloBest,progress.coopBest);
    return {match:{earned:count(match.earned),color:match.color},record:d,
      matchText:match.earned?'This run: '+match.earned+' '+match.color+(match.earned===1?' star':' stars'):'This run: no stars',
      recordText:'Record: '+d.blue+' blue, '+d.gold+' gold, '+d.empty+' empty'};
  }
  var api={display:display,empty:empty,reward:reward,merge:merge,summary:summary};
  root.GGCampaignProgress=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
