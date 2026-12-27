// At action time, an old one-turn Root/Slow can already be guaranteed to
// expire on End turn. Spending Antidote is then strictly dominated by holding.
const assert=require('node:assert/strict'),E=require('../../shared/engine'),AI=require('../../shared/ai'),M=require('../../shared/maps');
const map=M.buildMap({id:'eris-expiry',name:'Effect lifetime',start:[0,0],checkpoints:[[8,0],[8,4]],paths:[{waypoints:[[0,0],[8,0],[8,4],[0,4]],closed:true}]});
function fixture(effect,fresh){const s=E.createGame(map.id,[{kind:'ai',aiLevel:'hard',profileId:'eris',profileVersion:1},{kind:'human'}],2,{seed:74},map);s.phase='action';s.players[0].tile=map.tiles.find(t=>t.x===0&&t.y===3).id;s.players[0].laps=1;s.players[0].cpVisited=Object.fromEntries(map.checkpoints.map(id=>[id,true]));s.players[0].items={antidote:20};s.players[0].gold=0;E.addEffect(s,s.players[0],effect,1,effect==='slow'?2:1);if(!fresh)s.players[0].effects[0].appliedTurn=s.turn-1;return s;}
for(const id of ['root','slow']){
 const expired=fixture(id,false),choice=AI.decide(expired);assert.notEqual(choice.itemId,'antidote',id+' expires at the current End turn');const kept=E.endTurn(E.endTurn(expired));assert(!E.hasEffect(kept.players[0],id));assert.equal(kept.players[0].items.antidote,20);
 const fresh=fixture(id,true),cure=AI.decide(fresh);assert.equal(cure.itemId,'antidote');assert.equal(cure.target.effect,id);const cleared=AI.apply(fresh,cure);assert(!E.hasEffect(cleared.players[0],id));
}
console.log('ERIS EXPIRY PASS: skip guaranteed-to-expire Root/Slow, keep fresh late blockers eligible for Antidote.');
