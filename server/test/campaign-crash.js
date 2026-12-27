const {fork}=require('node:child_process'),path=require('node:path');
async function crashAtBoundary(config){
 const child=fork(path.join(__dirname,'campaign-crash-worker.js'),[],{env:{...process.env,GG_CAMPAIGN_CRASH_CASE:JSON.stringify(config)},stdio:['ignore','ignore','pipe','ipc']});
 let stderr='';child.stderr.on('data',s=>stderr+=s);
 try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('crash worker timeout: '+stderr)),15000);child.once('message',()=>{clearTimeout(timer);resolve();});child.once('exit',c=>{clearTimeout(timer);reject(Error('worker exited '+c+': '+stderr));});});}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));}}
}
module.exports={crashAtBoundary};
