const fs=require('node:fs'),assert=require('node:assert/strict');
const D=require('../../shared/data'),E=require('../../shared/engine'),M=require('../../shared/maps'),AI=require('../../shared/ai');
const {archiveRules}=require('./replay-rules');require('../../server/maps-loader').loadMaps(D,M);
const checks=[],rows=[];
function check(name,f){f();checks.push(name);}
function configure(s,types){if(s.gameMode!=='survival')s.players[1].laps=1;const p=s.players[0];Object.assign(p,{gold:5000,shopOwned:true,usedItemThisTurn:true,items:{},shopStock:Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{n:0,cd:9}])),recharge:Object.fromEntries(D.FORTRESSES.filter(d=>!types.includes(d.id)).map(d=>[d.id,99]))});for(const t of s.map.tiles)s.tileType[t.id]=t.id===s.map.start?'blank':'debuff';s.phase='action';return s;}
function add(s,type,x,y,facing='N',owner=0){const plot=s.map.plots.find(p=>p.x===x&&p.y===y);assert(plot);const stage={...s,current:owner,phase:'action',players:s.players.map(p=>({...p,recharge:{},gold:20000}))};const n=E.buildFortress(stage,plot.id,type,facing);assert.notEqual(n,stage);n.current=0;n.phase='action';return n;}
function rectangle(type,x=10,mode='race',height=10,existingType=type,owner=0,targetY=1,existingPosition={x:5,y:1,facing:'N'}){const map=M.buildMap({id:'status-test',name:'Status fixture',start:[0,height],checkpoints:[[30,0]],requireCheckpoints:true,paths:[{waypoints:[[0,0],[30,0],[30,height],[0,height],[0,0]]}]});D.MAPS[map.id]=map;
 let s=E.createGame(map.id,D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:72,gameMode:mode});s=add(s,existingType,existingPosition.x,existingPosition.y,existingPosition.facing,owner);s=add(s,'tallnut',x+1,targetY);configure(s,[type]);const target=s.map.plots.find(p=>p.x===x&&p.y===targetY);const occupied=new Set(s.fortresses.map(f=>f.plotId));s.map={...s.map,plots:s.map.plots.filter(p=>p.id===target.id||occupied.has(p.id))};return{s,target};}
function decide(s){const before=JSON.stringify(s),stats={trace:true},action=AI.decide(s,{stats});assert.equal(JSON.stringify(s),before);assert(stats.engineCalls<=192);assert(!stats.constructionPolicy.rejected);assert.notEqual(AI.apply(s,action),s);rows.push({mode:s.gameMode,action,candidates:stats.trace.candidates.map(c=>c.action),fortification:stats.trace.fortification,batteryPlans:stats.trace.batteryPlans});return{action,stats};}
function has(r,type,plotId,facing='N'){return r.stats.trace.candidates.some(c=>c.action.typeId===type&&c.action.plotId===plotId&&c.action.facing===facing);}
check('Actual engine stacking extends Slow/Poison duration but not tick strength; Unlucky only refreshes',()=>{
 const {s}=rectangle('snow',11);const p=s.players[0];p.effects=[];
 for(let i=0;i<2;i++){E.addEffect(s,p,'slow',1,2);E.addEffect(s,p,'poison',3,10);E.addEffect(s,p,'unlucky',3);}
 assert.equal(E.hasEffect(p,'slow').turns,2);assert.equal(E.hasEffect(p,'slow').power,2);
 assert.equal(E.hasEffect(p,'poison').turns,6);assert.equal(E.hasEffect(p,'poison').power,10);assert.equal(E.hasEffect(p,'unlucky').turns,3);
 rows.push({effectStacking:p.effects});
});
check('Snow/Goo/Witch reject target gaps 0 and 5, allow exactly 6 road steps, in Race/2v2/Survival',()=>{
 for(const type of ['snow','goopea','witch'])for(const mode of ['race','2v2','survival'])for(const [x,allowed]of [[5,false],[10,false],[11,true]]){
  const {s,target}=rectangle(type,x,mode,10,type,0,x===5?-1:1);if(x===5){const r=decide(s);assert(!has(r,type,target.id,'S'));continue;}
  const r=decide(s);assert.equal(has(r,type,target.id),allowed,type+':'+mode+':'+x);
 }
});
check('The gap uses the entire firing footprint and real range buffs, not only the nearest aimed tile',()=>{
 const position={x:-1,y:0,facing:'E'};
 for(const [x,allowed]of [[8,false],[9,true]]){const {s,target}=rectangle('witch',x,'race',10,'witch',0,1,position);assert.equal(has(decide(s),'witch',target.id),allowed);}
 const {s,target}=rectangle('witch',9,'race',10,'witch',0,1,position);E.addEffect(s,s.players[0],'rangeboost',2,1);assert(!has(decide(s),'witch',target.id));
});
check('Spacing is per species and includes teammates, not opponents',()=>{
 for(const existing of ['goopea','witch']){const {s,target}=rectangle('snow',10,'race',10,existing);assert(has(decide(s),'snow',target.id));}
 for(const [owner,allowed]of [[3,false],[1,true]]){const {s,target}=rectangle('snow',10,'2v2',10,'snow',owner);assert.equal(has(decide(s),'snow',target.id),allowed);}
});
check('Close plant coordinates on distant road segments remain legal; geometry is not Euclidean spacing',()=>{
 const {s,target}=rectangle('snow',6,'race',2);const r=decide(s);assert(has(r,'snow',target.id,'S'));assert(!has(r,'snow',target.id,'N'));
});
check('Recharge/disable do not justify another copy on the same short road section',()=>{
 const {s,target}=rectangle('snow',10);s.fortresses.find(f=>f.type==='snow').disabledTurns=2;s.fortresses.find(f=>f.type==='snow').cooldownLeft=8;assert(!has(decide(s),'snow',target.id));
});
function core(mode='survival',guard='tallnut'){
 let s=E.createGame('medium',D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:72,gameMode:mode});
 const group=s.map.plots.find(p=>s.map.plots.filter(q=>Math.max(Math.abs(p.x-q.x),Math.abs(p.y-q.y))<=1).length>=4);assert(group);
 const near=s.map.plots.filter(q=>q.id!==group.id&&Math.max(Math.abs(group.x-q.x),Math.abs(group.y-q.y))<=1);
 s=add(s,guard,group.x,group.y);s=add(s,'repeater',near[0].x,near[0].y);s=add(s,'torch',near[1].x,near[1].y);configure(s,['tallnut','wallnut']);return{s,group};
}
check('Actual Mine: Wall-nut saves one core member; Tall-nut saves the whole covered core',()=>{
 for(const guard of ['wallnut','tallnut']){const {s,group}=core('survival',guard),impact=E.previewMineImpact(s,{owner:1,x:group.x,y:group.y,radius:1,fuse:1});const lost=impact.removed.filter(f=>['repeater','torch'].includes(f.type)).length;if(guard==='wallnut')assert(lost>=1);else assert.equal(lost,0);rows.push({mineGuard:guard,lostCoreMembers:lost});}
});
check('Existing Wall-covered Repeater/Torch cores get a Tall-nut in Race and Survival without visible enemy Mine',()=>{
 for(const mode of ['race','survival']){const {s}=core(mode,'wallnut');const r=decide(s);assert.equal(r.action.typeId,'tallnut');const n=AI.apply(s,r.action);assert(n.fortresses.filter(f=>['repeater','torch'].includes(f.type)).some(f=>n.fortresses.some(w=>w.type==='tallnut'&&E.shieldCovers(w,f))));}
});
check('The 20% exception never authorizes a Wall-only battery; teammate core members also receive Tall protection',()=>{
 for(const mode of ['race','2v2']){let {s}=core(mode,'wallnut');const torch=s.fortresses.find(f=>f.type==='torch');if(mode==='2v2')torch.owner=3;
  const r=decide(s);assert.equal(r.action.typeId,'tallnut');
  s.fortresses=s.fortresses.filter(f=>f.id!==torch.id);configure(s,['torch']);
  for(let i=0;i<50;i++){s.turn=1+i*4;const v=decide(s);assert(!has(v,'torch',torch.plotId));if(v.stats.constructionPolicy.allowUnguarded)break;if(i===49)assert.fail('No open gate exercised');}
 }
});
check('Survival pays for the real lethal-Poison remedy before Tall fortification; ordinary Poison does not trigger it',()=>{
 const {loadReplayRules}=require('./replay-rules');const previous=JSON.parse(fs.readFileSync('docs/ai/hard/status-spacing/initial/candidate.json')).source;
 const old=loadReplayRules({schema:1,...previous},{preferArchive:true}).AI;
 for(const remedy of ['antidote','heal']){let {s}=core('survival','wallnut');const p=s.players[0];p.gold=125;p.hp=5;p.effects=[];p.usedItemThisTurn=false;p.items={};p.shopStock[remedy].n=1;E.addEffect(s,p,'poison',1,10);
  const wrong=old.decide(s);assert.equal(wrong.typeId,'tallnut');let dead=AI.apply(s,wrong);for(let i=0;i<4&&dead.players[0].alive;i++)dead=E.endTurn(dead);assert.equal(dead.players[0].alive,false);
  const buy=decide(s).action;assert.deepEqual(buy,{type:'buyItem',itemId:remedy});s=AI.apply(s,buy);const use=decide(s).action;assert.equal(use.type,'useItem');assert.equal(use.itemId,remedy);s=AI.apply(s,use);for(let i=0;i<4&&s.players[0].alive;i++)s=E.endTurn(s);assert(s.players[0].alive);
 }
 const {s}=core('survival','wallnut');s.players[0].gold=125;s.players[0].hp=100;s.players[0].effects=[];s.players[0].usedItemThisTurn=false;s.players[0].shopStock.antidote.n=1;E.addEffect(s,s.players[0],'poison',1,10);assert.equal(decide(s).action.typeId,'tallnut');
});
check('Tall-nut -> Repeater -> Torchwood completes using real decisions and purchases in both modes',()=>{
 for(const mode of ['race','survival']){let s=E.createGame('medium',D.PLAYERS.slice(0,4).map((p,i)=>({...p,kind:'ai',aiLevel:i?'medium':'hard'})),2,{seed:72,gameMode:mode});configure(s,['repeater','torch','wallnut','tallnut']);const types=[];for(let i=0;i<3;i++){const r=decide(s);if(!i)assert(r.stats.trace.batteryPlans.length);types.push(r.action.typeId);s=AI.apply(s,r.action);}assert.deepEqual(types,['tallnut','repeater','torch']);const impact=E.previewMineImpact(s,{owner:1,x:s.fortresses.find(f=>f.type==='torch').x,y:s.fortresses.find(f=>f.type==='torch').y,radius:1,fuse:1});assert(!impact.removed.some(f=>['torch','repeater'].includes(f.type)));}
});
fs.writeFileSync('docs/ai/hard/status-spacing/regressions.json',JSON.stringify({source:archiveRules(),passed:true,checks,rows},null,2)+'\n');console.log('Status spacing/Tall-nut regressions passed: '+checks.length);
