// Inspect actual richest endTurn states without changing the measured policy.
const fs=require('node:fs'),assert=require('node:assert/strict'),{gunzipSync}=require('node:zlib');
const {directory,identity}=require('./random-scale'),{withRuntime}=require('../ai-baseline/runtime');
const manifest=JSON.parse(fs.readFileSync(directory+'/manifest.json')),report=JSON.parse(fs.readFileSync(directory+'/summary.json'));
assert(report.complete);assert.deepEqual(identity(),{source:manifest.source,harness:manifest.harness,runtime:manifest.runtime});
const rows=withRuntime(true,({D,E})=>{const AI=require('../../shared/ai'),rows=[];
 for(const mode of ['race','2v2','survival'])for(const peak of [...new Map([...report.modes[mode].highestCashPasses.slice(0,3),report.modes[mode].highestQualifiedCashPass].filter(Boolean).map(c=>[c.job,c])).values()]){
  const record=JSON.parse(gunzipSync(fs.readFileSync(directory+'/rows/'+peak.job+'.json.gz'))),s=record.row.largestCashPass.state,p=s.players[s.current],unchanged=JSON.stringify(s),stats={trace:true};
  const action=AI.decide(s,{stats});assert.equal(JSON.stringify(s),unchanged);assert.equal(action.type,'endTurn','Richest measured pass must reproduce');
  const alternatives=stats.trace.candidates.map(c=>{const n=AI.apply(s,c.action);return{...c,engineLegal:n!==s,paid:p.gold-n.players[p.id].gold};});assert.equal(JSON.stringify(s),unchanged);
  const shop=AI.apply(s,{type:'buyShop'}),purchases=D.SUPPORT_ITEMS.map(d=>{const n=AI.apply(s,{type:'buyItem',itemId:d.id});return{item:d.id,legal:n!==s,cost:p.gold-n.players[p.id].gold};}).filter(x=>x.legal);
  rows.push({...peak,mode,source:record.row.source,phase:s.phase,hp:p.hp,maxHp:p.maxHp,completedLaps:p.laps,shopOwned:p.shopOwned,usedItemThisTurn:p.usedItemThisTurn,shopStock:p.shopStock,canOpenShop:shop!==s,purchases,recharge:p.recharge,items:p.items,effects:p.effects,economy:stats.economy,construction:stats.constructionPolicy,
   freePlots:s.map.plots.filter(plot=>!s.fortresses.some(f=>f.plotId===plot.id)).length,alivePlayers:s.players.filter(p=>p.alive!==false).length,outcome:record.row.outcome,durationClass:record.row.durationClass,action,engineCalls:stats.engineCalls,alternatives});
 }
 return rows;
});
fs.writeFileSync(directory+'/cash-audit.json',JSON.stringify({source:manifest.source,checks:rows.length,rows,scope:'Top three actual richest >=2000-sun Hard endTurn snapshots per mode, plus the richest qualified-game snapshot if absent. Selected by amount/sample before inspecting alternatives. Reproduces each pass and tests proposed actions/shop purchases through the unchanged engine. Legal alternatives or negative scores do not alone establish that spending is strategically superior; this is a diagnostic, not a fix or a causal loss explanation.'},null,2)+'\n');
console.log(JSON.stringify(rows.map(r=>({job:r.job,gold:r.gold,freePlots:r.freePlots,income:r.economy.activeIncome,phase:r.economy.phase,shop:r.shopOwned,purchases:r.purchases.length,buildCandidates:r.alternatives.filter(c=>c.action.type==='build'&&c.engineLegal).length,win:r.outcome.winnerLevel})),null,2));
