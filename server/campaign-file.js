const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const R=require('./campaign-records');
const queues=new Map();
const sameId=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fresh=()=>({schemaVersion:1,attempts:[],players:[],progress:[],botUnlocks:[]});
function load(db){
  if(db.mem)return db.campaignData||fresh();
  try{
    const value=JSON.parse(fs.readFileSync(db.campaignFile,'utf8'));
    if(value.schemaVersion!==1||['attempts','players','progress','botUnlocks'].some(k=>!Array.isArray(value[k])))throw new Error('Invalid Campaign storage format');
    return value;
  }catch(e){if(e.code==='ENOENT')return fresh();throw e;}
}
// A Campaign commit is one atomic file, independent of rooms/history/blobs.
// fsync + rename, with errors propagated; never advertise a best-effort save.
function write(file,value){
  const dir=path.dirname(file);fs.mkdirSync(dir,{recursive:true});
  const temp=file+'.'+crypto.randomUUID()+'.tmp';let fd;
  try{fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);
    const directory=fs.openSync(dir,'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
function mutate(db,work){
  const key=db.mem?db:path.resolve(db.campaignFile),before=queues.get(key)||Promise.resolve();
  const pending=before.catch(()=>{}).then(()=>{
    const previous=load(db),next=R.copy(previous);const result=work(next);
    if(!db.mem&&!R.same(previous,next))write(db.campaignFile,next);
    db.campaignData=next;return R.copy(result);
  });
  queues.set(key,pending);pending.finally(()=>{if(queues.get(key)===pending)queues.delete(key);}).catch(()=>{});
  return pending;
}
function row(data,id){const found=data.attempts.find(a=>sameId(a.plan.attemptId,id));if(!found)throw R.error('attempt_not_found','Campaign attempt not found');return found;}
function install(Db){
  Db.prototype.getCampaignPlan=async function(id){const a=load(this).attempts.find(a=>sameId(a.plan.attemptId,id));return a?R.copy(a.plan):null;};
  Db.prototype.getCampaignOverview=async function(userId){const data=load(this);return R.copy({progress:data.progress.filter(p=>p.userId===userId).sort((a,b)=>a.stageId.localeCompare(b.stageId)),unlockedBots:data.botUnlocks.filter(p=>p.userId===userId).sort((a,b)=>a.botId.localeCompare(b.botId))});};
  Db.prototype.getCampaignProgress=async function(userId){return R.copy(load(this).progress.filter(p=>p.userId===userId).sort((a,b)=>a.stageId.localeCompare(b.stageId)));};
  Db.prototype.listUnlockedBots=async function(userId){return R.copy(load(this).botUnlocks.filter(p=>p.userId===userId).sort((a,b)=>a.botId.localeCompare(b.botId)));};
  Db.prototype.getCampaignAttemptForUser=async function(id,userId){return R.copy(R.ownAttempt(load(this).attempts.find(a=>sameId(a.plan.attemptId,id)),userId));};
  Db.prototype.createCampaignAttempt=async function(input){
    const plan=await R.validatePlan(input);
    return mutate(this,data=>{
      const old=data.attempts.find(a=>sameId(a.plan.attemptId,plan.attemptId));
      if(old){if(!R.same(old.plan,plan))throw R.error('attempt_conflict','Attempt ID is already pinned to another plan');return {attemptId:plan.attemptId,status:old.status};}
      const accounts=this.mem?this.data.users:JSON.parse(fs.readFileSync(this.file,'utf8')).users;
      for(const p of plan.roster.filter(p=>p.kind==='human')){
        if(!accounts.some(u=>u.id===p.userId))throw R.error('unknown_account','Campaign participant account does not exist');
        data.players.push({attemptId:plan.attemptId,userId:p.userId,playerId:p.playerId,eligible:true,earned:null,color:null});
      }
      data.attempts.push({plan,status:'playing',result:null,receipt:null});return {attemptId:plan.attemptId,status:'playing'};
    });
  };
  Db.prototype.queueCampaignResult=function(id,input){return mutate(this,data=>{
    const a=row(data,id),result=R.validateResult(a.plan,input);
    if(a.result&&!R.sameResult(a.result,result))throw R.error('result_conflict','Terminal result already pinned');
    if(a.status==='playing'){a.result=result;a.status='result_pending';}
    return {attemptId:id,status:a.status};
  });};
  Db.prototype.completeCampaignAttempt=async function(id,input){
    if(input!==undefined)await this.queueCampaignResult(id,input);
    return mutate(this,data=>{
      const a=row(data,id);if(a.receipt)return a.receipt;
      if(a.status!=='result_pending')throw R.error('result_not_pending','No durable terminal result');
      const award=R.award(a.plan,a.result,data.progress,Date.now(),data.botUnlocks);
      for(const p of award.updates){const i=data.progress.findIndex(x=>x.userId===p.userId&&x.stageId===p.stageId);if(i<0)data.progress.push(p);else data.progress[i]=p;}
      for(const u of award.unlocks)if(!data.botUnlocks.some(x=>x.userId===u.userId&&x.botId===u.botId))data.botUnlocks.push(u);
      for(const p of award.receipt.players)Object.assign(data.players.find(x=>sameId(x.attemptId,id)&&x.userId===p.userId),{earned:p.earned,color:p.color});
      a.status='completed';a.receipt=award.receipt;return a.receipt;
    });
  };
  Db.prototype.recoverCampaignResults=async function(){const ids=load(this).attempts.filter(a=>a.status==='result_pending').map(a=>a.plan.attemptId);for(const id of ids)await this.completeCampaignAttempt(id);return ids.length;};
}
module.exports={install,fresh,load,write};
