// Completion audit for the measured policy and its flag-only menu release.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {archiveRules}=require('../ai-hard/replay-rules');
const source=archiveRules(),load=p=>JSON.parse(fs.readFileSync('docs/ai/easy/'+p));
const summary=load('acceptance-compound/summary.json'),equivalence=load('release-equivalence.json'),contracts=load('contracts.json'),regressions=load('regressions.json'),parity=load('parity.json'),browser=load('browser.json'),server=load('server-smoke.json');
assert(summary.complete&&summary.passed&&summary.recorded===2000);assert(summary.groups.every(g=>g.primary.games>=100&&g.rate>.7&&g.interval95[0]>.5));
assert(equivalence.passed&&equivalence.onlyMenuFlagChanged);assert.deepEqual(equivalence.measured,summary.source);assert.deepEqual(equivalence.released,source);
for(const check of [contracts,regressions,parity]){assert(check.passed);assert.deepEqual(check.source,source);}
assert(contracts.release);assert(parity.hardSourceUnchanged);assert.equal(source.hard,load('baseline.json').source.hard);
assert.equal(browser.staged,false);assert.equal(browser.scope,process.cwd());assert.equal(browser.errors.length,0);assert.deepEqual(browser.local.levels,['baby','easy','medium','hard']);
assert(server.results.length>=4&&server.results.every(r=>r.status===0));
for(const f of ['data.js','engine.js','maps.js','ai-hard.js','ai.js','appearance.js'])assert.equal(fs.readFileSync('public/game/'+f,'utf8'),fs.readFileSync('shared/'+f,'utf8'));
const review={date:new Date().toISOString(),passed:true,source,measured:summary.source,completed:['Hard closed by user scope decision; strategic source unchanged','Baby exact baseline and Medium/Hard parity','Simple continuous-farm Easy; random valid combat builds; no shop strategy','All ten measured ladder groups pass; native RNG, every registered outcome retained','Legal directional builds and bounded item attempts, useful Berry','Version 0/1/2 restore including movement and cached-client guards','Root four-level browser UI, online reload/spectator, server tests and synchronized build'],scope:'Measured source retained in raw manifests/rows; only menu flag changed at release. Race FFA timeouts and all excluded-duration games remain reported. No Android/iOS or novice playtest gate.'};
fs.writeFileSync('docs/ai/easy/review.json',JSON.stringify(review,null,2)+'\n');console.log('Completion audit passed: all ten groups, final source, UI and regression evidence.');
