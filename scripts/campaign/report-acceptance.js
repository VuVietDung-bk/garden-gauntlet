// Read-only completion/outlier audit. No seed exclusion or policy adjustment.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const E=require('../../shared/engine'),Profiles=require('../../shared/bot-profiles');
const dir=process.argv[2];if(!dir)throw Error('Usage: report-acceptance.js EVIDENCE_DIRECTORY');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))),summary=JSON.parse(fs.readFileSync(path.join(dir,'summary.json')));
assert(summary.complete&&summary.recorded===manifest.jobs.length);assert.equal(summary.cells.length,240);for(const cell of summary.cells)assert.equal(cell.n,manifest.repetitions);
for(const [file,sha]of Object.entries(manifest.identity))assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),sha,'Source changed: '+file);
for(const job of manifest.jobs){
 const r=JSON.parse(gunzipSync(fs.readFileSync(path.join(dir,'rows',job.id+'.json.gz'))));
 for(const key of ['id','stageId','mask','humans','rep','seed'])assert.equal(r[key],job[key],'Registered job mismatch '+job.id+' '+key);
 assert(['finished','interrupted','timeout'].includes(r.status));const selected=job.mask.toString(2).replace(/0/g,'').length;
 assert.equal(r.earned,r.status==='finished'&&r.humanWin?selected+1:0);assert.equal(r.humanWin,r.winner!==null&&r.winner!==1);
 if(job.stageId==='campaign-eris')assert(Object.keys(r.bossPlants).every(id=>['sunbud','twinsun','wallnut','tallnut','chomper'].includes(id)));
}
const audit=[];
for(const entry of summary.outliers){
 const r=JSON.parse(gunzipSync(fs.readFileSync(path.join(dir,entry.source)))),s=r.audit.state;
 assert.equal(s.turn,r.turns);assert.equal(s.winner,r.winner);assert.equal(r.earned,r.status==='finished'&&r.humanWin?r.audit.challengeIds.length+1:0);
 Profiles.validateGame(s);assert.equal(new Set(s.fortresses.map(f=>f.plotId)).size,s.fortresses.length,'Overlapping plants');
 for(const f of s.fortresses){assert(s.map.plots.some(p=>p.id===f.plotId));assert(s.players[f.owner]);assert(E.fortDef(f.type));assert((f.cooldownLeft||0)>=0&&(f.disabledTurns||0)>=0);if(f.paidCost!==undefined)assert(f.paidCost>=0);}
 for(const p of s.players){assert(Number.isFinite(p.gold)&&p.gold>=0);assert(Object.values(p.items).every(n=>Number.isSafeInteger(n)&&n>=0));assert(Object.values(p.recharge).every(n=>Number.isSafeInteger(n)&&n>=0));}
 if(r.status==='finished')assert.notEqual(s.winner,null);else assert.equal(r.earned,0);
 audit.push({id:r.id,status:r.status,durationClass:r.durationClass,turns:r.turns,window:r.window,winner:r.winner,earned:r.earned,fortresses:s.fortresses.length,finalLog:s.log.slice(-5),checks:['native end state/winner and turn match','unique valid plots and profile whitelist','nonnegative resources/cooldowns/inventory','earned stars derive from terminal outcome only'],source:entry.source});
}
const report={at:new Date().toISOString(),passed:summary.failures.length===0,identity:manifest.identity,registered:manifest.jobs.length,recorded:summary.recorded,registeredRowsVerified:manifest.jobs.length,repetitions:manifest.repetitions,scope:'Every raw row matches its preregistered seed/cell, terminal reward and Eris whitelist. All duration outliers retained and inspected; final snapshots/engine gates checked, no causal explanation inferred just from a win or length. Action/turn limits produce zero rewards. Real scheduler cap and disconnected-timeout awards are independently tested in campaign-cap/campaign-restore.',outliers:audit,failures:summary.failures};
fs.writeFileSync(path.join(dir,'audit.json'),JSON.stringify(report,null,2)+'\n');
let md='# Campaign — nghiệm thu CP11\n\nĐã ghi **'+summary.recorded+'/'+manifest.jobs.length+' ván**, '+manifest.repetitions+' seed độc lập cho từng màn × tập challenge × cỡ nhóm. Manifest đăng ký trước, RNG engine nguyên bản; giữ mọi kết quả, không sửa bot/settings theo seed.\n\n'+
'Năm map/lap đã chốt: Baby Tiny/5, Easy Mini/4, Medium Small/3, Hard Medium/2, Eris Eris map/2. Human do Medium điều khiển, boss là profile thật; không dùng fixture thắng. Đây là đo khả năng hoàn thành và quan sát cân bằng với controller này, không dự đoán tỷ lệ thắng của người thật.\n\n'+
'| Màn | Human | Ván | Human thắng | Boss thắng | Median / p95 lượt | Min–max | Ngắn / trong khoảng / dài | Mean / max ms quyết định |\n| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- |\n';
for(const g of summary.groups)md+='| '+g.stageId+' | '+g.humans+' | '+g.n+' | '+g.humanWins+' | '+g.bossWins+' | '+g.medianTurns+' / '+g.p95Turns+' | '+g.minTurns+'–'+g.maxTurns+' | '+['short','accepted','long'].map(k=>g.durationClasses[k]).join(' / ')+' | '+g.meanDecisionMs.toFixed(1)+' / '+g.maxDecisionMs.toFixed(1)+' |\n';
md+='\nTổng: **'+summary.totals.finished+' kết thúc, '+summary.totals.interrupted+' interrupted, '+summary.totals.timeouts+' timeout**. `summary.json` giữ đủ **240 ô** màn/tập challenge/cỡ nhóm, không chỉ số trung bình gộp. Không đặt tỷ lệ thắng mục tiêu hoặc tự buff boss theo số human. Chỉ '+manifest.repetitions+' seed mỗi ô, chưa đủ suy ra challenge nào gây chênh lệch nhân quả hay chốt kỹ năng người chơi; luật/challenge do người dùng chốt được giữ nguyên.\n\n'+
'Khoảng RNG 0,5–2× mẫu 253 lượt được quy đổi ghế/đường/lap; chỉ dùng để đọc độ dài. Có '+audit.length+' ván ngoài khoảng, tất cả được giữ và có snapshot/audit riêng. Không dùng lọc duration để tăng tỷ lệ thắng. `audit.json` rà trạng thái kết thúc, plot, whitelist, tiền/inventory/recharge và sao của mọi outlier. Không có cap nào được xem như thắng; kiểm server thật ở `campaign-cap.js` đảm bảo turn-cap interrupted và 0 sao/unlock.\n\n'+
'`manifest.json` + `source.json.gz` giữ seed/giới hạn/nguồn; mỗi `rows/*.json.gz` giữ outcome, thời lượng, item/cây boss, tài nguyên và snapshot khi lỗi/ngoài khoảng. `summary.json` có từng nhóm/ô. Thời gian là wall-clock của worker song song trên máy thử; không cam kết độ trễ cho mọi máy.\n\n'+
'```bash\nnode scripts/campaign/measure-acceptance.js register NEW_DIRECTORY 5\nnode scripts/campaign/measure-acceptance.js run NEW_DIRECTORY 2\nnode scripts/campaign/measure-acceptance.js summary NEW_DIRECTORY\nnode scripts/campaign/report-acceptance.js NEW_DIRECTORY\n```\n\nKhông ghi đè report 192 ván hoặc 624 ván Eris cũ. Không deploy, Android/iOS hoặc người playtest.\n';
fs.writeFileSync(path.join(dir,'README.md'),md);console.log(JSON.stringify({passed:report.passed,recorded:summary.recorded,outliers:audit.length,failures:summary.failures.length}));if(!report.passed)process.exitCode=1;
