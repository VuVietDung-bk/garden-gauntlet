const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const E=require('../../shared/engine');
const D=require('../../shared/data');

module.exports=function(scenes){
 const context={window:{}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../../docs/design/U01/fixture-data.js'),'utf8'),context);
 const ref=JSON.parse(JSON.stringify(context.window.GG_U01));
 const fork=structuredClone(scenes.find(s=>s.id==='medium-fork').game);
 const placement=structuredClone(scenes.find(s=>s.id==='medium-action').game);
 const lower=E.advanceMove(fork,'t35');
 const pairs=[[fork,ref.fork],[placement,ref.action],[lower,ref.lowerAction]];
 for(const [game,scene] of pairs){
  assert.equal(game.turn,scene.turn);assert.equal(game.targetLaps,scene.targetLaps);
  assert.deepEqual(game.tileType,ref.tileType);
  for(const expected of scene.players){
   const player=game.players[expected.id];
   for(const key of ['name','color','kind','tile','hp','maxHp','gold','laps','recharge','effects'])assert.deepEqual(player[key],expected[key],scene.turn+': '+expected.id+' '+key);
   assert.equal(Object.values(player.cpVisited).filter(Boolean).length,expected.checkpoints);
  }
  assert.deepEqual(game.fortresses,ref.forts);
 }
 assert.equal(fork.players[0].tile,'t24');assert.equal(fork.pending.stepsLeft,1);assert.deepEqual(fork.pending.forkOptions,ref.fork.choices);
 for(const candidate of ref.candidates)for(const facing of D.FACING_ORDER)assert.deepEqual(E.previewCoverage(placement,candidate,'pea',facing,0),candidate.coverage[facing]);
 const tools=structuredClone(placement);const player=tools.players[0];
 player.gold=5000;player.hp=100;player.items=Object.fromEntries(D.SUPPORT_ITEMS.map(item=>[item.id,2]));player.shopOwned=true;player.shopStock=Object.fromEntries(D.SUPPORT_ITEMS.map(item=>[item.id,{n:item.stockMax,cd:item.restockEvery}]));player.shovelOwned=true;player.shovelLevel=5;
 const bots=structuredClone(placement);bots.players.forEach(p=>{p.kind='ai';p.name='Garden Bot '+(p.id+1);p.aiLevel='medium';p.avatar=D.PLAYERS[p.id].avatar;});
 const portraitEdges=['teams-2v2','survival-eliminated'].map((id,index)=>{
  const game=structuredClone(scenes.find(scene=>scene.id===id).game);
  game.players.forEach(p=>{if(p.id){p.kind='ai';p.name=p.id===2?'Nguyễn Phương Thảo · Northern Garden Scout':'Garden Bot '+(p.id+1);p.avatar=D.PLAYERS[p.id].avatar;}if(index===0)p.tile=game.players[0].tile;});
  return{id:index===0?'u09-team-stack':'u09-eliminated',code:'UA00'+(index+1),game};
 });
 let botResult=structuredClone(bots);botResult.phase='roll';botResult.pending=null;botResult.players[0].effects=[];
 botResult.players[0].tile=botResult.map.tiles.find(tile=>tile.out.includes(botResult.map.start)).id;botResult.players[0].laps=botResult.targetLaps-1;botResult.players[0].cpVisited=Object.fromEntries(botResult.map.checkpoints.map(id=>[id,true]));
 botResult=E.advanceMove(E.commitMove(E.rollDice(botResult,1)),null);assert.equal(botResult.winner,0);
 const custom={id:'custom:u07-three-routes',name:'Three Routes',start:[0,0],checkpoints:[[6,0]],requireCheckpoints:true,paths:[
  {waypoints:[[0,0],[0,-2],[4,-2],[4,0],[6,0]],closed:false},
  {waypoints:[[0,0],[2,0],[2,1],[6,1],[6,0]],closed:false},
  {waypoints:[[0,0],[0,3],[8,3],[8,0],[6,0]],closed:false},
  {waypoints:[[6,0],[6,-4],[-2,-4],[-2,0],[0,0]],closed:false}
 ]};
 const built=require('../../shared/maps').validateMap(custom);assert(built.ok);D.MAPS[custom.id]=built.built;
 const actors=placement.players.map(({name,color,accent,avatar,kind,aiLevel})=>({name,color,accent,avatar,kind,aiLevel}));
 let branching=E.runUpkeep(E.createGame(custom.id,actors,2,{seed:20261215,tileMix:'balanced',tileWeights:{blank:1,gift:0,debuff:0,mixed:0,shop:0,meta:0}}));
 branching=E.advanceMove(E.commitMove(E.rollDice(branching,1)),null);assert.equal(branching.phase,'fork');assert.equal(branching.pending.forkOptions.length,3);
 const extra=['mine','warp','banana','shovel','pre-roll','gamble','finish'].map((kind,index)=>{
  const game=structuredClone(tools);
  if(kind==='pre-roll'||kind==='gamble'||kind==='finish'){game.phase='roll';game.pending=null;game.dice=null;game.chosenRoll=false;}
  if(kind==='finish'){
   const player=game.players[0];player.tile=game.map.tiles.find(tile=>tile.out.includes(game.map.start)).id;
   player.laps=game.targetLaps-1;player.cpVisited=Object.fromEntries(game.map.checkpoints.map(id=>[id,true]));player.effects=[];
  }
  return{id:'u07-tools-'+kind,code:'UT'+String(index+1).padStart(3,'0'),game};
 });
 return [{id:'u07-fork',code:'UF001',game:fork},{id:'u07-placement',code:'UF002',game:placement},{id:'u07-lower',code:'UF003',game:lower},{id:'u07-tools',code:'UF004',game:tools},{id:'u07-bots',code:'UF005',game:bots},{id:'u07-bot-result',code:'UF007',game:botResult},{id:'u07-three-routes',code:'UF006',game:branching,mapDef:built.built},...extra,...portraitEdges];
};
if(require.main===module){
 const scenes=require('./scenarios').scenes(),fixtures=module.exports(scenes);
 const report={passed:true,reference:'docs/design/U01/fixture-data.js',seed:20261215,turn:17,checks:['All players: names, color, kind, tile, HP, maxHP, sun, laps, checkpoint count, recharge and effects','All tile types','All four fortress types, plots, owners, facings and cooldowns','Fork t24, one step, choices t25/t35','Both branch outcomes match U01 action/lowerAction','Three candidate plots × four directions match engine coverage'],scenes:fixtures.map(x=>x.id)};
 fs.writeFileSync('docs/design/U07/reference-state.json',JSON.stringify(report,null,2)+'\n');console.log('U01 parity verified for Fork, both branch outcomes, all players/plants/tile types, and three plots × four coverage directions.');
}
