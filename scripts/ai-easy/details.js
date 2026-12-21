// Descriptive telemetry for a registered cohort, including excluded-duration games.
const fs=require('node:fs'),{gunzipSync}=require('node:zlib'),assert=require('node:assert/strict');
const D=require('../../shared/data');
const suite=process.argv[2],dir='docs/ai/easy/'+suite,m=JSON.parse(fs.readFileSync(dir+'/manifest.json'));
const rows=m.jobs.map(j=>JSON.parse(gunzipSync(fs.readFileSync(dir+'/rows/'+j.id+'.json.gz'))));
const groups=[],tails=[];
for(const family of [...new Set(rows.map(r=>r.job.family))])for(const matchup of ['easyBaby','mediumEasy']){
 const sample=rows.filter(r=>r.job.family===family&&r.job.matchup===matchup),levels=[...new Set(sample.flatMap(r=>r.seats.map(s=>s.level)))],out={family,matchup,games:sample.length,levels:{}};
 for(const level of levels){const bots=sample.reduce((n,r)=>n+r.seats.filter(s=>s.level===level).length,0),counts=Object.fromEntries(D.FORTRESSES.map(d=>[d.id,0])),items={},sun={},milestones={};
  for(const r of sample){for(const id of Object.keys(counts))counts[id]+=r.metrics.builds[level+':'+id]||0;for(const [key,n]of Object.entries(r.metrics.items))if(key.startsWith(level+':'))items[key.slice(level.length+1)]=(items[key.slice(level.length+1)]||0)+n;
   for(const [key,n]of Object.entries(r.metrics.sun?.[level]||{}))sun[key]=key==='maxHeld'?Math.max(sun[key]||0,n):(sun[key]||0)+n;
   for(const v of r.metrics.milestones.filter(x=>x.level===level)){const round=Math.floor((v.turn-1)/r.job.size)+1,a=milestones[round]||(milestones[round]={observations:0,gold:0,income:0});a.observations++;a.gold+=v.gold;a.income+=v.income;}
  }
  out.levels[level]={bots,builds:counts,meanBuildsPerBot:Object.fromEntries(Object.entries(counts).map(([k,n])=>[k,n/bots])),items,sun,milestones:Object.fromEntries(Object.entries(milestones).map(([k,v])=>[k,{observations:v.observations,gold:v.gold/v.observations,income:v.income/v.observations}]))};
 }
 groups.push(out);
}
for(const r of rows){const cash=r.metrics.maxCashPass;if(cash){const s=cash.state,p=s.players[s.current],memory=p.aiEasy||{};tails.push({job:r.job.id,duration:r.durationClass,status:r.outcome.status,turn:cash.turn,gold:cash.gold,plots:s.map.plots.length-s.fortresses.length,buildlocked:p.effects.some(e=>e.effect==='buildlock'),actions:memory.actions,builds:memory.builds,budget:memory.actions>=m.parameters.maxActions||memory.builds>=m.parameters.maxBuilds,recordedBadPasses:r.metrics.badPasses.length});}}
assert(rows.every(r=>!r.metrics.badPasses.length));
fs.writeFileSync(dir+'/telemetry.json',JSON.stringify({source:m.source,scope:'All registered games, including short/long/timeouts; means per participating bot, not per winning bot. Sun gained/lost are gross positive/negative state deltas and include tile effects/transfers; maxHeld is a maximum, not a sum. Income milestones are standing farm capacity plus passive, before temporary disable/theft; conditional on bots still playing at that round.',groups,cashPasses:tails},null,2)+'\n');
let md='# Phân bố cây và hành vi — '+suite+'\n\nSố trung bình mỗi bot mỗi ván, toàn lô; tách đối thủ và mode. Ván dài có nhiều lần trồng hơn, không diễn giải bảng này là chất lượng chiến thuật.\n';for(const g of groups){const ls=Object.keys(g.levels);md+='\n## '+g.family+' / '+g.matchup+' ('+g.games+' ván)\n\n| Cây | '+ls.join(' | ')+' |\n| --- | '+ls.map(()=>'---:').join(' | ')+' |\n';for(const d of D.FORTRESSES)md+='| '+d.name+' | '+ls.map(l=>g.levels[l].meanBuildsPerBot[d.id].toFixed(2)).join(' | ')+' |\n';}
md+='\nCó '+tails.length+' snapshot kết lượt giữ từ 500 sun, '+tails.filter(t=>t.budget).length+' do ngân sách thao tác; không có kết lượt bỏ ứng viên có thể trồng ngoài ngân sách. Snapshot đầy đủ nằm trong từng row gzip; [telemetry](telemetry.json) tách thu/chi và mốc kinh tế. Các quota là giới hạn thao tác, không phải giới hạn tiền được giữ.\n';fs.writeFileSync(dir+'/plant-means.md',md);console.log('Telemetry: '+rows.length+' games / '+tails.length+' cash snapshots.');
