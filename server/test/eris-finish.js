// A deterministic winning purchase must precede optional healing/construction.
// These are legal engine continuations, not assumed values of a shop action.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const E=require('../../shared/engine'),AI=require('../../shared/ai'),M=require('../../shared/maps'),Eris=require('../../shared/ai-eris');
const map=M.buildMap({id:'eris-finish',name:'Fund the winning Warp',start:[0,0],checkpoints:[[8,0],[8,4]],paths:[{waypoints:[[0,0],[8,0],[8,4],[0,4]],closed:true}]}),rows=[];
function fixture(phase,owned,held=false){
 let s=E.createGame(map.id,[{kind:'ai',profileId:'eris',profileVersion:1,aiLevel:'hard'},{kind:'human'}],2,{seed:127},map);
 if(owned)s=E.buyShop({...s,players:s.players.map((p,i)=>i?p:{...p,gold:1000})});
 s.phase=phase;s.dice=4;const p=s.players[0];p.laps=1;p.cpVisited=Object.fromEntries(map.checkpoints.map(id=>[id,true]));p.tile=map.tiles.find(t=>t.x===0&&t.y===3).id;p.gold=held?0:owned?500:1000;p.items={antidote:20,swap:held?1:0};E.addEffect(s,p,'root',2,1);return s;
}
for(const phase of ['roll','rolled','action'])for(const [owned,held]of [[true,false],[false,false],[false,true]]){
 let s=fixture(phase,owned,held);const first=AI.decide(s),steps=[];
 assert.equal(first.type,phase==='roll'?'roll':held?'useItem':owned?'buyItem':'buyShop');
 for(let i=0;i<5&&s.winner===null;i++){const before=JSON.stringify(s),a=AI.decide(s);assert.equal(JSON.stringify(s),before,'Thinking is read-only');assert(!['build','move','endTurn'].includes(a.type),'Do not lose a proven immediate finish to optional action');steps.push({type:a.type,itemId:a.itemId});const n=AI.apply(s,a);assert.notEqual(n,s);s=n;}
 assert.equal(s.winner,0);assert.equal(s.players[0].items.antidote,20);assert.equal(s.players[0].gold,0);rows.push({phase,owned,held,steps,winner:s.winner});
}
// The coupon continuation remains funded, but victory is better than guarding
// a battery that will never face an enemy turn.
let s=fixture('action',true);const target=map.plots.find(p=>p.x===4&&p.y===-1),guard=map.plots.find(p=>p.x===4&&p.y===-2);
s.fortresses.push({...target,id:'funded-trap',plotId:target.id,type:'chomper',owner:0,facing:'S',cooldownLeft:0,disabledTurns:0,paidCost:175});s.players[0].aiEris={version:1,followUp:{version:1,turn:s.turn,fortressPlotId:target.id,action:{type:'build',typeId:'wallnut',plotId:guard.id,facing:'N'}}};
let a=AI.decide(s);assert.equal(a.itemId,'swap');assert.equal(a.type,'buyItem');s=AI.apply(s,a);s=AI.apply(s,AI.decide(s));assert.equal(s.winner,0);rows.push({case:'Victory overrides a funded optional guard',winner:s.winner});
// If the big-item slot is spent, acquisition cannot pretend to win now.
s=fixture('action',true);s.players[0].usedItemThisTurn=true;assert.equal(Eris._test.winningWarpPlan(s),null);assert.equal(E.itemUseBlock(E.buyItem(s,'swap'),'swap'),'item_spent');
// Configurable slot rules are still authoritative: a cheap/spammable Warp can
// legally finish even after another big item; do not hard-code its usual slot.
s.config.spammableUnder=1000;assert.equal(Eris._test.winningWarpPlan(s).itemId,'swap');rows.push({case:'Engine slot configuration is authoritative',allowed:true});
for(const kind of ['underfunded','empty-stock','shop-ban']){
 s=fixture('action',kind==='empty-stock');if(kind==='underfunded')s.players[0].gold=999;
 if(kind==='empty-stock')s.players[0].shopStock.swap.n=0;
 if(kind==='shop-ban')s.players[0].campaignRules={bans:{plants:[],itemUse:[],shopUnlock:true}};
 assert.equal(Eris._test.winningWarpPlan(s),null);rows.push({case:kind,noFalseFinish:true});
}
// Already on START is not a lap. Neither a teammate nor a petrified body is a
// legal finish target, even if its coordinates look attractive.
for(const kind of ['same-start','petrified','no-checkpoints','anti-camp','teammate']){
 s=fixture('action',true);if(kind==='same-start')s.players[0].tile=map.start;
 if(kind==='petrified')s.players[1].petrified=true;
 if(kind==='no-checkpoints')s={...s,map:{...s.map,checkpoints:[]}};
 if(kind==='anti-camp')s.players[1].cpVisited=Object.fromEntries(map.checkpoints.map(id=>[id,true]));
 if(kind==='teammate'){s.gameMode='2v2';s.players[0].team=0;s.players[1].team=0;}
 assert.equal(Eris._test.winningWarpPlan(s),null);rows.push({case:kind,noFalseFinish:true});
}
const report=path.join(__dirname,'evidence/eris-finish.json');fs.mkdirSync(path.join(__dirname,'evidence'),{recursive:true});fs.writeFileSync(report,JSON.stringify({scope:'Engine-resolved deterministic finish prefixes, not a strength sample',rows},null,2)+'\n');
console.log('ERIS FINISH PASS:',rows.length,'winning-prefix and invalid-target cases.');
