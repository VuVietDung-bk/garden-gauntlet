// Fast deterministic checks; full HTTP/PG/Chromium suite: npm run test:release.
const {spawnSync}=require('node:child_process');
for(const name of ['campaign-progress','campaign','campaign-export','campaign-challenges','eris','eris-budget','eris-expiry','eris-finish','eris-gaps','eris-shop-fallback','eris-strategy']){
 const result=spawnSync(process.execPath,['server/test/'+name+'.js'],{stdio:'inherit'});
 if(result.status!==0)process.exit(result.status||1);
}

for(const name of ['evaluation-protocol-test','replay-rules-test']){
 const result=spawnSync(process.execPath,['scripts/ai-hard/'+name+'.js'],{stdio:'inherit'});
 if(result.status!==0)process.exit(result.status||1);
}
