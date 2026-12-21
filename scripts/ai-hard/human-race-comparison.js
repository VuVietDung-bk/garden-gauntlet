// Compare the real player replay to the pre-Bramble-rule Hard, using matched map/time prefixes.
const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),M=require('../../shared/maps');
const {loadReplayRules}=require('./replay-rules'),{hashState}=require('../ai-baseline/runtime');
require('../../server/maps-loader').loadMaps(D,M);
const dir='docs/ai/hard/bramble-spacing/',control=JSON.parse(fs.readFileSync(dir+'control.json')).source;
const file='server/.data/study/nguyenlong-20261217T132936Z.jsonl';const [header,...events]=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
const rules=loadReplayRules(header,{preferArchive:true}),human=0,builds=[],snapshots=[];let state=header.initial,shop;
const ownerTurn=t=>Math.floor((t-1)/4)+1;
function snap(s){const owned=s.fortresses.filter(f=>f.owner===human);return{globalTurn:s.turn,ownTurn:ownerTurn(s.turn),gold:s.players[human].gold,income:owned.reduce((n,f)=>n+(f.disabledTurns?0:rules.E.fortDef(f.type).income||0),s.config.passiveIncome||0),composition:owned.reduce((n,f)=>(n[f.type]=(n[f.type]||0)+1,n),{})};}
for(const event of events){const before=state;state=event.kind==='human'?rules.G.applyIntent(before,event.action):event.kind==='walk'?rules.E.advanceMove(before,null):rules.AI.apply(before,event.action);assert.equal(hashState(state),event.hash,'Replay transition '+event.seq);
 if(event.kind==='human'&&before.current===human&&event.action.a==='build'){const a=event.action,p=before.map.plots.find(p=>p.id===a.plotId);builds.push({turn:before.turn,ownTurn:ownerTurn(before.turn),type:a.typeId,plot:a.plotId,x:p.x,y:p.y,facing:a.facing,cost:before.players[human].gold-state.players[human].gold,coverage:rules.E.previewCoverage(before,p,a.typeId,a.facing,human)});}
 if(event.kind==='human'&&before.current===human&&event.action.a==='buyShop')shop=snap(before);
 if(before.current===human&&state.current!==human&&[30,40,60].includes(ownerTurn(before.turn)))snapshots.push(snap(before));
}
assert.equal(events.length,2008);assert.equal(builds.length,70);assert.equal(state.winner,human);assert.equal(state.turn,253);
const shape=m=>JSON.stringify([m.start,m.checkpoints,m.tiles.map(t=>[t.id,t.x,t.y,t.out]),m.plots.map(p=>[p.id,p.x,p.y])]);const sameGeometry=shape(header.initial.map)===shape(D.MAPS.medium);
const all=[...JSON.parse(fs.readFileSync('docs/ai/hard/status-spacing/after-race.json')).rows,...JSON.parse(fs.readFileSync('docs/ai/hard/status-spacing/after-validation.json')).rows];const valid=all.filter(r=>r.map==='medium'&&r.durationClass==='accepted'&&r.outcome.winnerLevel);assert.equal(valid.length,23);
const lastRound=r=>Math.ceil((r.outcome.turns-r.hardSeat)/4),mean=a=>a.reduce((n,v)=>n+v,0)/a.length;
const status=['snow','goopea','witch','bramble'],groups={};
for(const [key,types]of [['effects',status],['core',['repeater','torch']],['farm',['sunbud','twinsun']],['denialEconomy',['goldmag']]])groups[key]={humanFull:builds.filter(b=>types.includes(b.type)).length,hardFullMean:mean(valid.map(r=>r.builds.filter(b=>types.includes(b.type)).length)),humanFirst30:builds.filter(b=>types.includes(b.type)&&b.ownTurn<=30).length,hardFirst30Mean:mean(valid.map(r=>r.builds.filter(b=>types.includes(b.type)&&b.ownTurn<=30).length)),humanFirst64:builds.filter(b=>types.includes(b.type)&&b.ownTurn<=64).length,hardFirst64Mean:mean(valid.map(r=>r.builds.filter(b=>types.includes(b.type)&&b.ownTurn<=64).length))};
assert(valid.every(r=>lastRound(r)>=30));
const plants=D.FORTRESSES.map(d=>({id:d.id,name:d.name,human:builds.filter(b=>b.type===d.id).length,hardMean:mean(valid.map(r=>r.builds.filter(b=>b.type===d.id).length)),human30:builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length,hard30:mean(valid.map(r=>r.builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length))}));
const report={source:control,replayRules:{rules:header.rules,hard:header.hard},verifiedTransitions:events.length,sameMediumGeometry:sameGeometry,human:{games:1,endTurn:state.turn,ownTurns:ownerTurn(state.turn),shop,builds,snapshots},hard:{games:valid.length,meanOwnTurns:mean(valid.map(lastRound)),income30:mean(valid.flatMap(r=>r.milestones.filter(m=>m.level==='hard'&&m.ownTurn===30).map(m=>m.income)))},groups,plants,semantics:'Human played 1 recorded Race against mixed AI levels. Hard sample is 23 accepted Medium-map 1-Hard/3-Medium games. Same map geometry is checked, but opposition/RNG differ: comparison describes placement choices, not a causal estimate or a quota to imitate. First 30 personal turns are observed in every compared game; full game counts include replacements.'};
if(fs.existsSync(dir+'after-race.json')){
 const latest=JSON.parse(fs.readFileSync(dir+'after-race.json')),r=latest.rows.filter(r=>r.map==='medium'&&r.durationClass==='accepted'&&r.outcome.winnerLevel);
 report.afterBramble={source:latest.source,games:r.length,meanOwnTurns:mean(r.map(lastRound)),income30:mean(r.flatMap(g=>g.milestones.filter(m=>m.level==='hard'&&m.ownTurn===30).map(m=>m.income))),plants:D.FORTRESSES.map(d=>({id:d.id,name:d.name,human:builds.filter(b=>b.type===d.id).length,hardMean:mean(r.map(g=>g.builds.filter(b=>b.type===d.id).length)),human30:builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length,hard30:mean(r.map(g=>g.builds.filter(b=>b.type===d.id&&b.ownTurn<=30).length))})),effectMean:mean(r.map(g=>g.builds.filter(b=>status.includes(b.type)).length)),effectFirst30:mean(r.map(g=>g.builds.filter(b=>status.includes(b.type)&&b.ownTurn<=30).length))};
}
fs.writeFileSync(dir+'human-comparison.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({geometry:sameGeometry,humanTurns:report.human.ownTurns,hard:report.hard,groups},null,2));
