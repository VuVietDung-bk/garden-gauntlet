const {fork}=require('node:child_process'),path=require('node:path'),WebSocket=require('ws');
async function launch(env={}, onOutput){
 const child=fork(path.join(__dirname,'test-server.js'),[],{cwd:path.resolve(__dirname,'../..'),env:{...process.env,GG_PG_URL:'',DATABASE_URL:'',GG_DB_FILE:':memory:',GG_AI_REPORT_MS:'0',GG_STEP_MS:'1',GG_AI_MS:'1',GG_RL_WS:'10000',GG_RL_AUTH:'1000',PORT:'0',...env},stdio:['ignore','pipe','pipe','ipc']});
 let errors='';child.stderr.on('data',s=>errors+=s);if(onOutput)child.stdout.on('data',onOutput);else child.stdout.resume();
 const url=await new Promise((resolve,reject)=>{const t=setTimeout(()=>{child.kill();reject(Error('start timeout '+errors));},15000);child.once('message',m=>{clearTimeout(t);resolve(m.url);});child.once('exit',c=>{clearTimeout(t);reject(Error('server exit '+c+': '+errors));});});
 let id=0;const jobs=new Map();child.on('message',m=>{const job=jobs.get(m.id);if(!job)return;jobs.delete(m.id);clearTimeout(job.timer);m.error?job.reject(Error(m.error)):job.resolve(m.output);});
 return {url,child,errors:()=>errors,call(command,args={}){return new Promise((resolve,reject)=>{const key=++id,timer=setTimeout(()=>{jobs.delete(key);reject(Error('IPC timeout '+command));},10000);jobs.set(key,{resolve,reject,timer});child.send({id:key,command,...args});});},async stop(signal='SIGTERM'){if(child.exitCode!==null||child.signalCode!==null)return;child.kill(signal);await new Promise(r=>child.once('exit',r));}};
}
async function connect(url,token){
 const ws=new WebSocket(url.replace('http','ws')+'/ws'),messages=[],waiters=[];
 function onMessage(m){messages.push(m);for(const w of [...waiters]){const i=messages.findIndex(w.test);if(i>=0){waiters.splice(waiters.indexOf(w),1);clearTimeout(w.timer);w.resolve(messages.splice(i,1)[0]);}}}
 ws.on('message',raw=>onMessage(JSON.parse(raw)));
 await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
 const client={ws,messages,send:m=>ws.send(JSON.stringify(m)),next(test,ms=15000){if(typeof test==='string'){const type=test;test=m=>m.t===type;}const i=messages.findIndex(test);if(i>=0)return Promise.resolve(messages.splice(i,1)[0]);return new Promise((resolve,reject)=>{const w={test,resolve,timer:setTimeout(()=>{waiters.splice(waiters.indexOf(w),1);reject(Error('WS timeout '+messages.slice(-4).map(m=>m.t+':'+m.code).join(', ')));},ms)};waiters.push(w);});},close:()=>ws.terminate()};
 if(token){client.send({t:'auth',token});await client.next('authed');}
 return client;
}
const actionIntent=action=>{const {type,tileId,easyMemory,...fields}=action;return type==='fork'?{a:'advance',tile:tileId}:{a:type,...fields};};
module.exports={launch,connect,actionIntent};
