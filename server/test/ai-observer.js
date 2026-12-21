// Operational diagnostics and safe fallback must not change ordinary policy decisions.
const assert=require('node:assert/strict'),fs=require('node:fs');
const D=require('../../shared/data'),E=require('../../shared/engine'),AI=require('../../shared/ai'),Rooms=require('../rooms'),observer=require('../ai-observer');
require('../maps-loader').loadMaps(D,require('../../shared/maps'));
const checks=[];
async function tick({policy=AI,hardEnabled=true,cap=false,kind='ai'}={}){
 const logs=[],metrics=observer({slowMs:1500,log:x=>logs.push(x)}),rm=new Rooms({D,E,AI:policy,aiObserver:metrics,hardEnabled,aiDelay:1});rm.drive=()=>{};rm.touch=()=>{};rm.maybeEnd=()=>false;rm.broadcast=()=>{};
 const game=E.createGame('medium',[{name:'Private player',kind,aiLevel:'hard'},{name:'Other',kind:'human'}],2,{seed:612});game.phase='action';
 const room={code:'PRIVATE',status:'playing',game,seats:[{slot:0,playerId:0,kind,connId:null}],aiTakeover:true,aiTurn:game.turn,aiActs:cap?40:0,seq:0,actionLog:[]};rm.rooms[room.code]=room;
 rm.scheduleAi(room);for(let i=0;i<100&&room.seq===0;i++)await new Promise(r=>setTimeout(r,2));assert.equal(room.seq,1);return{room,rm,logs,report:rm.aiReport()};
}
(async()=>{
 let r=await tick({policy:{decide:()=>({type:'invalid'}),apply:s=>s}});assert.equal(r.report.metrics['race:hard'].rejected,1);assert.equal(r.report.metrics['race:hard'].fallback,1);assert.equal(r.room.game.current,1);checks.push('Engine rejection ends one turn and counts rejection/fallback');
 r=await tick({policy:{decide:()=>{throw Error('private data');}}});assert.equal(r.report.metrics['race:hard'].errors,1);assert.equal(r.room.game.current,1);assert(!JSON.stringify(r.logs).includes('private data'));checks.push('A thrown policy error is nonfatal, counted, and logs no message or player data');
 r=await tick({cap:true});assert.equal(r.report.metrics['race:hard'].cap,1);assert.equal(r.report.metrics['race:hard'].decisions,0);checks.push('Turn cap is counted without pretending a decision ran');
 let options;r=await tick({hardEnabled:false,policy:{decide:(s,o)=>{options=o;return{type:'endTurn'};},apply:AI.apply}});assert.equal(options.level,'medium');assert.equal(r.room.game.players[0].aiLevel,'hard');assert(!r.rm.availableAiLevels().includes('hard'));assert.equal(r.report.metrics['race:hard'].fallback,1);assert.equal(r.logs.length,0);checks.push('Hard disabled online: no new selection, stored Hard runs Medium without rewriting its ID');
 r=await tick({kind:'human',policy:{decide:(s,o)=>{options=o;return{type:'endTurn'};},apply:AI.apply}});assert.equal(options.level,'medium');assert.equal(r.report.metrics['race:medium'].decisions,1);checks.push('Disconnected humans still use Medium');
 const seen=[],m=observer({slowMs:10,log:x=>seen.push(x)});for(let i=0;i<1000;i++)m.record({mode:'race',level:'hard',decision:true,ms:i%25});const stats=m.snapshot().metrics['race:hard'];assert.equal(stats.decisions,1000);assert.equal(stats.recentSamples,256);assert(stats.slow>0&&seen.length>0);assert.equal(stats.maxMs,24);assert(!JSON.stringify(m.snapshot()).includes('PRIVATE'));checks.push('Slow decisions are recorded with bounded recent percentiles and cumulative counts');
 fs.mkdirSync('docs/release/R01-R03',{recursive:true});fs.writeFileSync('docs/release/R01-R03/ai-observer-tests.json',JSON.stringify({passed:true,checks},null,2)+'\n');console.log('AI observer: '+checks.length+' groups passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
