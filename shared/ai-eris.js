/* Eris: economy, protected landing traps and a planned shop. The action search
 * is independent of Hard's construction policy. Navigation shares its public,
 * engine-based dice/fork evaluator. Never inspect live RNG or mutate state. */
(function(root){
 'use strict';
 const node=typeof module!=='undefined'&&module.exports;
 const D=node?require('./data'):root.GGData,E=node?require('./engine'):root.GGEngine,H=node?require('./ai-hard'):root.GGHardAI;
 const cache=new WeakMap(),facings=Object.keys(D.FACINGS),distance=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));
 const memoryOf=p=>p.aiEris?.version===1?p.aiEris:{};
 const copy=x=>JSON.parse(JSON.stringify(x)),def=id=>E.fortDef(id),cost=(s,p,id)=>E.fortressCost(s,p.id,id);
 const allied=(s,a,b)=>E.areAllies(s,a,b),remaining=(s,p)=>H.remaining(s,p);
 function seed(s,salt=0){let n=2166136261;for(const ch of s.turn+':'+s.current+':eris:'+salt)n=Math.imul(n^ch.charCodeAt(0),16777619);return n>>>0;}
 function simulated(s,salt){return {...s,config:{...s.config,seed:undefined},rng:seed(s,salt),log:[],lastEvent:null,simulatedKnockouts:{}};}
 function context(s){
  if(cache.has(s))return cache.get(s);
  const actor=s.players[s.current],graph=H.geometry(s.map),foes=s.players.filter(p=>E.targetable(p)&&!allied(s,p,actor)),allies=s.players.filter(p=>E.targetable(p)&&allied(s,p,actor));
  const free=s.map.plots.filter(p=>!s.fortresses.some(f=>f.plotId===p.id)),own=s.fortresses.filter(f=>f.owner===actor.id);
  const frontier=Math.min(...[...foes,...allies].map(p=>remaining(s,p))),horizon=Math.max(1,Math.min(32,frontier/3.5));
  const objective=new Map(),visits=new Float64Array(graph.count);let layer=new Map([[graph.index.get(s.map.start),1]]);
  for(let i=0;i<graph.lap*4;i++){const next=new Map();for(const [at,mass]of layer){visits[at]+=mass;for(const to of graph.forward[at])next.set(to,(next.get(to)||0)+mass/graph.forward[at].length);}layer=next;}
  for(const tile of s.map.tiles){const index=graph.index.get(tile.id),toStart=graph.toStart[index];let weight=Math.min(1,visits[index]/4);
   if(toStart>=0&&toStart<=8)weight+=1.3*(1-toStart/10);
   for(const cp of s.map.checkpoints){const cpTile=s.map.tiles.find(t=>t.id===cp);if(distance(tile,cpTile)<=3)weight+=.5/(1+distance(tile,cpTile));}
   let ahead=[tile.id];for(let i=0;i<3;i++){ahead=ahead.flatMap(id=>s.map.tiles[graph.index.get(id)].out);if(ahead.some(id=>['debuff','mixed'].includes(s.tileType[id])))weight+=.18;}
   objective.set(tile.id,weight);
  }
  // Checkpoints and START become the respawn point before an attack. A bite
  // there cannot erase track progress. Measure each cell from its preceding
  // anchor on the directed map, independently of any current runner position.
  const anchors=new Set([s.map.start,...s.map.checkpoints]),depth=new Map([...anchors].map(id=>[id,0])),queue=[...anchors];
  for(let i=0;i<queue.length;i++){const at=queue[i];for(const to of s.map.tiles[graph.index.get(at)].out)if(!anchors.has(to)&&!depth.has(to)){depth.set(to,depth.get(at)+1);queue.push(to);}}
  const c={s,actor,graph,foes,allies,free,own,horizon,objective,depth,income:E.incomeOf(s,actor,true),sites:null,landings:new Map(),calls:0};cache.set(s,c);return c;
 }
 function covered(s,plot,type,facing,owner){const fort={...plot,type,facing,owner},range=E.effRange(s,fort),g=H.geometry(s.map),key='eris:'+type+':'+plot.x+':'+plot.y+':'+facing+':'+range;
  if(g.coverage.has(key))return g.coverage.get(key);
  const out=[];if(def(type).directional){const dir=D.FACINGS[facing];if(dir)for(let step=1;step<=range;step++){const i=g.coordinates.get((plot.x+dir.dx*step)+','+(plot.y+dir.dy*step));if(i!==undefined)out.push(g.tiles[i]);}}
  else for(let dx=-range;dx<=range;dx++)for(let dy=-range;dy<=range;dy++){const i=g.coordinates.get((plot.x+dx)+','+(plot.y+dy));if(i!==undefined&&E.coversTile(fort,g.tiles[i].x,g.tiles[i].y,range))out.push(g.tiles[i]);}
  g.coverage.set(key,out);return out;
 }
 function protectedBy(s,fort){return s.fortresses.filter(w=>allied(s,w.owner,fort.owner)&&def(w.type).category==='wall'&&E.shieldLeftOf(w)>0&&E.shieldCovers(w,fort));}
 function sites(c){if(c.sites)return c.sites;const {s,actor}=c;
  const zones=c.own.filter(f=>f.type==='chomper').map(f=>({f,cells:new Set(covered(s,f,f.type,f.facing,f.owner).map(t=>t.id))}));
  c.sites=c.free.flatMap(plot=>facings.map(facing=>{const cells=covered(s,plot,'chomper',facing,actor.id),useful=cells.filter(t=>(c.depth.get(t.id)||0)>0),mass=useful.reduce((sum,t)=>sum+(c.objective.get(t.id)||0)*Math.min(1,c.depth.get(t.id)/8),0);
   const coveredBy=zones.filter(z=>cells.some(t=>z.cells.has(t.id)));
   const overlap=coveredBy.reduce((n,z)=>n+(z.f.cooldownLeft>2?.2:1)*cells.filter(t=>z.cells.has(t.id)).length,0);
   const doomed=s.mines.some(m=>distance(m,plot)<=(m.radius||1));
   return {plot,facing,cells,useful,mass,score:mass*15+Math.min(useful.length,2)*9-overlap*20-(doomed?150:0)};
  })).filter(p=>p.cells.length).sort((a,b)=>b.score-a.score||a.plot.id.localeCompare(b.plot.id)||a.facing.localeCompare(b.facing));c.potential=new Map();for(const site of c.sites)if(!c.potential.has(site.plot.id))c.potential.set(site.plot.id,site.score);return c.sites;
 }
 function forecast(c,source,target,face,salt=0,ward=false){
  let s=simulated(source,salt);for(let i=0;i<s.players.length&&s.current!==target;i++)s=E.endTurn(s);
  if(s.current!==target||E.skipsTurn(s))return s;
  if(ward){const p=s.players[target],total=(p.items.aegis||0)+(p.shopOwned?Math.min(E.shopStockOf(p,'aegis'),Math.floor(p.gold/E.itemDef('aegis').cost)):0);if(total>=2)for(let i=0;i<2;i++){if(!s.players[target].items.aegis)s=E.buyItem(s,'aegis');if(E.canUseItem(s,'aegis'))s=E.useItem(s,'aegis',null);}}
  s=E.commitMove(E.rollDice(s,face));
  for(let step=0;step<24&&s.winner===null&&['move','fork'].includes(s.phase);step++){
   if(s.phase==='move')s=E.advanceMove(s);else{
    let best=null;for(const tile of s.pending.forkOptions){const n=E.advanceMove(s,tile),p=n.players[target];const v=n.winner===target?-1e6:remaining(n,p)+(s.simulatedKnockouts?.[target]||0)*12-p.hp*.001;
     if(!best||v<best.v)best={s:n,v};}s=best.s;
   }
  }c.calls++;return s;
 }
 function trapGain(c,site){
  const actionState={...simulated(c.s,0),phase:'action'},built=E.buildFortress(actionState,site.plot.id,'chomper',site.facing);if(built===actionState)return 0;
  let gain=0;for(const foe of c.foes){let sum=0;for(const face of [1,2,3,4,5,6]){
   const key=foe.id+':'+face;let before=c.landings.get(key);if(!before){before=forecast(c,c.s,foe.id,face);c.landings.set(key,before);}
   const after=forecast(c,built,foe.id,face),lost=remaining(after,after.players[foe.id])-remaining(before,before.players[foe.id]);
   const winDenied=before.winner!==null&&allied(before,foe,before.winner)&&!(after.winner!==null&&allied(after,foe,after.winner));
   let effective=Math.max(0,lost)+(winDenied?100:0);
   if((foe.items.aegis||0)>=2||foe.shopOwned&&E.shopStockOf(foe,'aegis')+(foe.items.aegis||0)>=2&&foe.gold>=125){const warded=forecast(c,built,foe.id,face,0,true),q=warded.players[foe.id],paid=(after.players[foe.id].gold-q.gold)+((after.players[foe.id].items.aegis||0)-(q.items.aegis||0))*125;const safeLoss=remaining(warded,q)-remaining(before,before.players[foe.id]);effective=Math.min(effective,Math.max(0,safeLoss)+Math.max(0,paid)/25);}
   sum+=effective;
  }gain+=sum/6;}return gain;
 }
 function fortValue(c,f){const d=def(f.type),cells=d.global?[]:covered(c.s,f,f.type,f.facing,f.owner),route=cells.reduce((n,t)=>n+(c.objective.get(t.id)||0),0);
  return (f.paidCost??d.cost)*.12+(d.income?d.income*Math.min(c.horizon,12)*.18:0)+(d.instakill?route*17:d.global?55:(d.damage||0)*Math.min(3,cells.length)*.2)+(d.fx?route*9:0);
 }
 function rocketValue(c,f){const struck=E.rocketImpact(c.s,f),left=E.shieldLeftOf(struck);if(left>1)return 10+Math.max(...c.s.fortresses.filter(t=>allied(c.s,t.owner,struck.owner)&&E.shieldCovers(struck,t)).map(t=>fortValue(c,t)),0)*.28;
  return fortValue(c,struck)+(struck!==f?fortValue(c,f)*.24:0);
 }
 function mineValue(c,cell,s=c.s){const impact=E.previewMineImpact(s,{...cell,radius:1,owner:c.actor.id});let score=0;for(const f of impact.removed)score+=(allied(s,f.owner,c.actor)?-1.4:1)*fortValue(c,f);for(const f of impact.shieldSpent)score+=(allied(s,f.owner,c.actor)?-1:1)*(8+fortValue(c,f)*.2);return score;}
 function ordnance(c){
  const enemy=c.s.fortresses.filter(f=>!allied(c.s,f.owner,c.actor));const rockets=enemy.map(f=>({f,score:rocketValue(c,f)})).sort((a,b)=>b.score-a.score);
  const centers=new Map();for(const f of enemy)for(const dx of [-1,0,1])for(const dy of [-1,0,1]){const cell={x:f.x+dx,y:f.y+dy};centers.set(cell.x+','+cell.y,cell);}
  const mines=[...centers.values()].map(cell=>({cell,score:mineValue(c,cell)})).sort((a,b)=>b.score-a.score).slice(0,8);
  // Value a Rocket as the first part of a real later Mine, not two big items
  // played in the same turn. Interception and friendly losses use engine rules.
  for(const m of mines)for(const r of rockets.slice(0,8)){
   const struck=E.rocketImpact(c.s,r.f),preview=E.previewRocketHit(c.s,struck),combo=mineValue(c,m.cell,preview);
   if(combo>m.score+10){m.setup={fortressId:r.f.id,score:r.score+(combo-m.score)*.7};}
  }
  return {rockets,mines};
 }
 function medical(c,offer,ord){const {s,actor:p}=c,poison=E.hasEffect(p,'poison'),urgent=(poison?.power||0)>=p.hp,late=remaining(s,p)<=18;
  if(E.canUseItem(s,'antidote'))for(const effect of p.effects){
   const persists=!!D.EFFECTS[effect.effect]?.persist||effect.turns>1||(!D.EFFECTS[effect.effect]?.sameTurn&&effect.appliedTurn>=s.turn);
   // These three effects cannot obstruct this completed move. Let old effects
   // that End turn removes expire, while preserving immediate Rocket cures.
   if(['root','slow','poison'].includes(effect.effect)&&!persists)continue;
   const important=effect.effect==='poison'&&urgent||['root','slow'].includes(effect.effect)&&(late||c.horizon<5)||effect.effect==='nosniper'&&p.items.rocket&&!p.usedItemThisTurn&&(ord.rockets[0]?.score||0)>50;
   if(important)offer({type:'useItem',itemId:'antidote',target:{effect:effect.effect}},urgent?180:late?120:35,'Cleanse the effect that blocks progress');}
  const incoming=c.foes.reduce((n,q)=>n+(q.items.rocket?10:0),0)+(poison?.power||0);
  if(E.canUseItem(s,'heal')&&p.hp<p.maxHp&&(p.hp<=Math.max(100,incoming*2)||p.gold>=1000&&p.maxHp-p.hp>=75))offer({type:'useItem',itemId:'heal',target:null},Math.min(60,p.maxHp-p.hp)*.6+(urgent?70:0),'Recover useful HP before a likely wipe');
 }
 function buildOffers(c,offer){const {s,actor:p,free}=c,ranked=sites(c),horizon=c.horizon,income=c.income;
  const reserve=!p.shopOwned&&income>=60?Math.max(0,s.config.shopUnlockCost-p.gold):0;
  function affordableFarm(id){const extra=def(id).income,price=cost(s,p,id);if(!reserve)return true;return Math.ceil((s.config.shopUnlockCost-p.gold+price)/(income+extra))<=Math.ceil((s.config.shopUnlockCost-p.gold)/income);}
  // Growth spends in both producer recharge windows, then replenishes losses;
  // it never parks farms on the strongest two-cell trap plots just for adjacency.
  for(const id of ['sunbud','twinsun'])if(!E.plantBuildBlock(s,id)&&horizon>=6&&income+def(id).income<=400&&affordableFarm(id)){
   let best;for(const plot of free){const potential=c.potential.get(plot.id)||0;
    const guards=protectedBy(s,{...plot,owner:p.id}),cluster=c.own.filter(f=>distance(plot,f)<=2&&def(f.type).income);
    const danger=s.mines.some(m=>distance(m,plot)<=1)?150:0;
    const value=-potential*.45-danger+(guards.length?7:0)+(id==='twinsun'?cluster.length*2: -cluster.length*10);
    if(!best||value>best.value)best={plot,value};}
   if(best)offer({type:'build',typeId:id,plotId:best.plot.id,facing:'N'},def(id).income*Math.min(horizon,20)*.22-cost(s,p,id)*.05+(income<80?18:0)+best.value*.25,'Fund economy without occupying premium Chomper geometry');
  }
  // Existing batteries get durable area protection before another naked trap.
  for(const id of ['tallnut','wallnut'])if(!E.plantBuildBlock(s,id))for(const plot of free){const wall={...plot,type:id,owner:p.id};const targets=s.fortresses.filter(f=>allied(s,f.owner,p)&&f.id!==wall.id&&E.shieldCovers(wall,f)&&def(f.type).category!=='wall');
   const exposed=targets.filter(f=>!protectedBy(s,f).length);if(!exposed.length)continue;
   const value=exposed.reduce((v,f)=>v+(f.type==='chomper'?(f.cooldownLeft<c.horizon?50:0):def(f.type).income?(c.horizon>=6?8:0):16),0)*(id==='tallnut'?1.15:1)-cost(s,p,id)*.09-(c.potential.get(plot.id)||0)*.12;
   offer({type:'build',typeId:id,plotId:plot.id,facing:'N'},value,'Protect the live battery/farm; area protection resists Mine');
  }
  if(E.plantBuildBlock(s,'chomper')||reserve)return;
  const selected=new Set(ranked.slice(0,4));
  // Static ranking chooses permanent sites. A separate shortlist is needed for
  // immediate landings: otherwise a lower-ranked single-cell finish denial is
  // never simulated at all. Crossing START is already credited by the engine.
  const imminent=new Set();for(const foe of c.foes)for(let face=1;face<=6;face++){
   const key=foe.id+':'+face;let landing=c.landings.get(key);if(!landing){landing=forecast(c,s,foe.id,face);c.landings.set(key,landing);}
   if(landing.winner===null&&E.targetable(landing.players[foe.id]))imminent.add(landing.players[foe.id].tile);
  }
  for(const site of ranked.filter(x=>x.cells.some(t=>imminent.has(t.id))).slice(0,6))selected.add(site);
  for(const site of ranked.filter(x=>protectedBy(s,{...x.plot,owner:p.id,type:'chomper'}).length).slice(0,3))selected.add(site);for(const site of ranked.filter(x=>memoryOf(p)?.pendingBuild?.plotId===x.plot.id).slice(0,1))selected.add(site);
  for(const site of selected){
   const immediate=trapGain(c,site);if(!site.useful.length||horizon<6&&immediate<20)continue;let value=site.score*Math.min(1,horizon/12)-cost(s,p,'chomper')*.09+immediate*4;
   const fake={...site.plot,owner:p.id,type:'chomper'},guards=protectedBy(s,fake);
   if(memoryOf(p)?.pendingBuild?.plotId===site.plot.id)value+=14;
   if(guards.length||immediate>=20){offer({type:'build',typeId:'chomper',plotId:site.plot.id,facing:site.facing},value,immediate>=20?'Immediate landing threatens a wipe/finish':'Protected permanent landing zone; prioritize two cells with real checkpoint setback',{focusPlot:site.plot.id});continue;}
   for(const id of ['tallnut','wallnut']){
    if(E.plantBuildBlock(s,id))continue;
    const guardSites=free.filter(plot=>plot.id!==site.plot.id&&E.shieldCovers({...plot,type:id,owner:p.id},fake)).map(plot=>({plot,loss:c.potential.get(plot.id)||0})).sort((a,b)=>a.loss-b.loss);
    if(!guardSites.length)continue;
    const guardAction={type:'build',typeId:id,plotId:guardSites[0].plot.id,facing:'N'},trapAction={type:'build',typeId:'chomper',plotId:site.plot.id,facing:site.facing};
    const sequences=[];
    for(const [first,second]of [[guardAction,trapAction],[trapAction,guardAction]]){
     const start=simulated(s,0),one=E.buildFortress(start,first.plotId,first.typeId,first.facing);if(one===start)continue;
     const two=E.buildFortress(one,second.plotId,second.typeId,second.facing);if(two===one)continue;
     sequences.push({first,second,gold:two.players[p.id].gold});
    }
    // Discount is consumed once. Same-turn orders are legal; prefer the cheaper
    // completed battery, using guard-first for equal-cost orders.
    sequences.sort((a,b)=>b.gold-a.gold||(a.first.typeId===id?-1:1));const plan=sequences[0];if(!plan)continue;
    const memory=plan.first.typeId==='chomper'?{followUp:{version:1,turn:s.turn,fortressPlotId:site.plot.id,action:guardAction}}:{pendingBuild:{plotId:site.plot.id,facing:site.facing}};
    offer(plan.first,value*.9-cost(s,p,id)*.04+(id==='tallnut'?5:0),'Fund both plants with the real one-use Discount and finish Nut cover this turn',memory);
   }
  }
 }
 function shopOffers(c,offer){const {s,actor:p}=c,ord=ordnance(c),late=remaining(s,p)<=20;
  medical(c,offer,ord);
  if(!E.shopUnlockBlock(s))offer({type:'buyShop'},c.income>=60?90:late?110:12,'Open reliable ordnance and finish tools after growing income');
  const topRocket=ord.rockets[0],topMine=ord.mines[0];
  const ownMine=s.mines.find(m=>m.owner===p.id),combo=memoryOf(p)?.combo;
  if(E.canUseItem(s,'rocket')&&topRocket){let target=topRocket,setup=topMine?.setup;
   if(ownMine){const inBlast=ord.rockets.filter(r=>distance(r.f,ownMine)<=2);if(inBlast.length)target=inBlast[0];}
   const value=target.score+(ownMine?18:0);if(value>25)offer({type:'useItem',itemId:'rocket',target:{fortressId:target.f.id}},value,'Remove the actual shield/route obstacle when the burst is useful',{combo:ownMine?{cell:{x:ownMine.x,y:ownMine.y},phase:'detonation'}:null});
   if(setup&&setup.score>value+5)offer({type:'useItem',itemId:'rocket',target:{fortressId:setup.fortressId}},setup.score,'Open a shield for a later Mine',{combo:{cell:topMine.cell,phase:'mine-next'}});
  }
  if(E.canUseItem(s,'mine')&&topMine&&!ownMine&&topMine.score>32){const chosen=combo?.phase==='mine-next'?ord.mines.find(m=>distance(m.cell,combo.cell)===0)||topMine:topMine;
   offer({type:'useItem',itemId:'mine',target:chosen.cell},chosen.score*.9,'Fuse a valuable enemy formation while accounting for allied losses',{combo:{cell:chosen.cell,phase:'deny-guard'}});
  }
  // Deny possible replacement wall plots with our cheapest permitted sacrifice.
  if(ownMine&&ownMine.fuse<=2&&!E.plantBuildBlock(s,'sunbud')){
   const occupied=new Set(s.fortresses.map(f=>f.plotId));const targets=s.fortresses.filter(f=>!allied(s,f.owner,p)&&distance(f,ownMine)<=1&&def(f.type).category!=='wall');
   if(targets.length){const holes=c.free.filter(plot=>!occupied.has(plot.id)&&targets.some(f=>E.shieldCovers({...plot,type:'tallnut'},f))).sort((a,b)=>targets.filter(f=>distance(b,f)<=1).length-targets.filter(f=>distance(a,f)<=1).length);
    if(holes.length&&mineValue(c,ownMine)>35)offer({type:'build',typeId:'sunbud',plotId:holes[0].id,facing:'N'},48-cost(s,p,'sunbud')*.08,'Sacrifice Sunflower to deny an important enemy Nut plot before detonation');}
  }
  if(E.canUseItem(s,'swap'))for(const q of c.foes){const next=E.useItem(simulated(s,1),'swap',{playerId:q.id});if(next===s||next.players[p.id].tile===p.tile)continue;
   const ownGain=remaining(s,p)-remaining(next,next.players[p.id]),rivalLoss=remaining(next,next.players[q.id])-remaining(s,q);
   const allyLead=Math.min(...c.allies.filter(a=>a.id!==p.id).map(a=>remaining(s,a)),Infinity);
   const value=next.winner!==null&&allied(next,p,next.winner)?10000:ownGain*2+rivalLoss*1.2-(allyLead<remaining(next,next.players[p.id])?18:0);
   if(value>15)offer({type:'useItem',itemId:'swap',target:{playerId:q.id}},value,'Swap track progress legally; Warp does not trigger a Chomper bite');}
  if(!p.shopOwned)return;
  const reserve=p.gold<250&&c.income<100,liquid=p.gold>=1000;
  // A support runner can be far from the finish while a rival is about to win.
  // Keep one affordable mobility reply instead of keying purchases only to our
  // own distance. Inventory caps prevent repeated speculative buying.
  const finishPressure=c.foes.some(q=>remaining(s,q)<=20);
  const wants={rocket:topRocket&&topRocket.score>35?topRocket.score-9:0,mine:topMine&&topMine.score>50?topMine.score*.7:0,
   antidote:p.hp<(E.hasEffect(p,'poison')?.power||0)+1?120:late&&p.effects.some(e=>['root','slow'].includes(e.effect))||E.hasEffect(p,'nosniper')&&p.items.rocket&&!p.usedItemThisTurn&&(topRocket?.score||0)>50?60:liquid?14:0,
   heal:p.hp<Math.min(100,p.maxHp*.4)||liquid&&p.maxHp-p.hp>=75?32:0,swap:late||finishPressure?25:remaining(s,p)>c.graph.lap||liquid?16:0,aegis:late||finishPressure||liquid?26:0,gamble:late||liquid?22:0};
  for(const [id,value]of Object.entries(wants))if(value>0&&(p.items[id]||0)<(id==='aegis'?2:1)&&!E.itemBuyBlock(s,id)&&(!reserve||value>=60))offer({type:'buyItem',itemId:id},value,'Stock a specific usable threat/finish reply');
  // Blind Box is evaluated over all weighted outcomes, not a favourable prize.
  let box=0;for(const outcome of E.itemDef('blindbox').odds){const wanted=wants[outcome.id]||0;box+=outcome.w*(p.items[outcome.id]?wanted*.15:wanted)/100;}
  if(box>0&&E.canUseItem(s,'blindbox'))offer({type:'useItem',itemId:'blindbox',target:null},box,'Open held Box for weighted useful inventory');
  if((box>22||liquid&&box>0)&&!p.items.blindbox&&!E.itemBuyBlock(s,'blindbox')&&!reserve)offer({type:'buyItem',itemId:'blindbox'},box>22?box-10:box*.2,'Expected utility beats holding cash, without assuming the prize');
 }
 function replacement(c,offer){
  const {s,actor:p}=c;
  if(c.free.length>4||c.horizon<6||E.plantBuildBlock(s,'chomper'))return;
  const farms=c.own.filter(f=>def(f.type).income&&c.income>200),occupied=new Map(s.fortresses.map(f=>[f.plotId,f]));
  function permitted(plotId){const f=occupied.get(plotId);return !f||farms.some(t=>t.id===f.id);}
  let plan=memoryOf(p)?.replacement;
  if(plan?.version!==1||!plan.target||!s.map.plots.some(t=>t.id===plan.target.plotId)||!permitted(plan.target.plotId)||plan.guard&&!permitted(plan.guard.plotId)&&!protectedBy(s,{...s.map.plots.find(t=>t.id===plan.target.plotId),owner:p.id}).length)plan=null;
  if(!plan){
   let best;
   for(const farm of farms)for(const facing of facings){
    const cells=covered(s,farm,'chomper',facing,p.id),useful=cells.filter(t=>(c.depth.get(t.id)||0)>0);
    if(useful.length<2||s.mines.some(m=>distance(m,farm)<=1))continue;
    const fake={...farm,type:'chomper',facing},guarded=protectedBy(s,fake).length;
    let guard=null;
    if(!guarded){
     const typeId=['tallnut','wallnut'].find(id=>!E.plantBuildBlock(s,id));if(!typeId)continue;
     const candidates=s.map.plots.filter(t=>t.id!==farm.plotId&&permitted(t.id)&&E.shieldCovers({...t,type:typeId},fake)&&!s.mines.some(m=>distance(m,t)<=1));
     candidates.sort((a,b)=>(occupied.has(a.id)?1:0)-(occupied.has(b.id)?1:0)||(c.potential.get(a.id)||0)-(c.potential.get(b.id)||0));
     if(!candidates.length)continue;guard={plotId:candidates[0].id,typeId};
    }
    const pricing=guard?{...s,players:s.players.map(q=>q.id===p.id?{...q,effects:q.effects.filter(e=>e.effect!=='discount')}:q)}:s;
    if(p.gold<cost(pricing,pricing.players[p.id],'chomper')+(guard?cost(s,p,guard.typeId):0)+(p.shovelOwned?0:s.config.shovelCost))continue;
    const value=useful.reduce((n,t)=>n+(c.objective.get(t.id)||0)*Math.min(1,c.depth.get(t.id)/8),0)*15+useful.length*9-fortValue(c,farm)*.2+(guarded?12:0);
    if(!best||value>best.value)best={value,plan:{version:1,target:{plotId:farm.plotId,facing},guard}};
   }
   plan=best?.plan;
  }
  if(!plan)return;
  const target=s.map.plots.find(t=>t.id===plan.target.plotId),fake={...target,type:'chomper',owner:p.id},guarded=protectedBy(s,fake).length,mem={replacement:plan};
  if(!p.shovelOwned){offer({type:'buyShovel'},65,'Fund a real guarded trap by replacing farms on a congested board',mem);return;}
  if(!guarded&&plan.guard){const g=occupied.get(plan.guard.plotId);
   if(g){offer({type:'shovel',fortressId:g.id},65,'Release the funded Nut site before replacing the trap site',mem);return;}
   if(!E.plantBuildBlock(s,plan.guard.typeId))offer({type:'build',...plan.guard,facing:'N'},65,'Protect the replacement site before releasing its farm',mem);
   return;
  }
  const old=occupied.get(target.id);
  if(old){offer({type:'shovel',fortressId:old.id},65,'Replace a farm on two useful road cells with the funded guarded Chomper',mem);return;}
  offer({type:'build',typeId:'chomper',plotId:target.id,facing:plan.target.facing},70,'Complete the funded two-cell replacement with live Nut cover',mem);
 }

 function winningWarpPlan(s){
  const p=s.players[s.current];
  if(!['race','2v2'].includes(s.gameMode)||!['roll','rolled','action'].includes(s.phase)||s.winner!==null||E.skipsTurn(s)||p.laps+1!==s.targetLaps||p.tile===s.map.start)return null;
  const targets=s.players.filter(q=>E.targetable(q)&&!allied(s,p,q)&&q.tile===s.map.start&&!E.pastLastCheckpoint(s,q));if(!targets.length)return null;
  let preview=simulated(s,0),first=null;
  if(s.phase==='roll'){preview=E.rollDice(preview,1);first={type:'roll'};}
  if(!preview.players[s.current].items.swap){
   if(!preview.players[s.current].shopOwned){const next=E.buyShop(preview);if(next===preview)return null;preview=next;first??={type:'buyShop'};}
   const next=E.buyItem(preview,'swap');if(next===preview)return null;preview=next;first??={type:'buyItem',itemId:'swap'};
  }
  if(!E.canUseItem(preview,'swap'))return null;
  for(const q of targets){const target={playerId:q.id},won=E.useItem(preview,'swap',target);if(won.winner!==null&&allied(won,p,won.winner))return first||{type:'useItem',itemId:'swap',target};}
  return null;
 }
 function decide(s,apply,stats){
  const finish=winningWarpPlan(s);if(finish){if(stats)Object.assign(stats,{profile:'eris',reason:'Fund and execute an engine-proven winning Warp',winningWarp:true});return finish;}
  const c=context(s),p=c.actor;
  if(!['race','2v2'].includes(s.gameMode))throw Error('Eris cannot play Survival');
  if(s.phase!=='action')return H.navigation(s,apply,stats);
  const offers=[];function offer(action,value,reason,memory={}){if(Number.isFinite(value)&&value>0)offers.push({action,value,reason,memory});}
  const follow=memoryOf(p).followUp,trap=follow?.version===1&&follow.turn===s.turn?s.fortresses.find(f=>f.plotId===follow.fortressPlotId&&f.owner===p.id&&f.type==='chomper'):null;
  if(trap&&!protectedBy(s,trap).length&&follow.action?.type==='build'&&['wallnut','tallnut'].includes(follow.action.typeId)){
   const a=follow.action,plot=s.map.plots.find(t=>t.id===a.plotId);if(plot&&E.shieldCovers({...plot,type:a.typeId},trap)){
    const preview=E.buildFortress(simulated(s,0),a.plotId,a.typeId,a.facing);if(preview.fortresses.some(f=>f.plotId===a.plotId&&f.owner===p.id&&f.type===a.typeId&&E.shieldLeftOf(f)>0))offer(a,1000,'Complete the funded same-turn Nut cover before discretionary spending',{followUp:null});
   }
  }
  shopOffers(c,offer);buildOffers(c,offer);replacement(c,offer);
  offers.sort((a,b)=>b.value-a.value||JSON.stringify(a.action).localeCompare(JSON.stringify(b.action)));
  let best=offers[0]||{action:{type:'endTurn'},value:0,reason:'No worthwhile legal investment or use; preserve the next planned purchase',memory:{}};
  // Share the established engine-based shop search; Eris alone generates and
  // ranks its five-plant formations. Keep funded same-turn guard continuations
  // and urgent defenses ahead of discretionary item purchases.
  const shopStats={},advice=H.decide(s,apply,shopStats),shopAction=['buyShop','buyItem','useItem'].includes(advice.type);
  const emergencyBuild=best.action.type==='build'&&['chomper','wallnut','tallnut'].includes(best.action.typeId)&&best.value>=120;
  const exposedGuard=best.action.type==='build'&&['wallnut','tallnut'].includes(best.action.typeId)&&c.foes.some(q=>q.items.rocket>0||q.items.mine>0)&&c.own.some(f=>f.type==='chomper'&&f.cooldownLeft<c.horizon&&!protectedBy(s,f).length&&E.shieldCovers({...s.map.plots.find(t=>t.id===best.action.plotId),type:best.action.typeId},f));
  const medicalPriority=best.action.type==='useItem'&&['antidote','heal'].includes(best.action.itemId)&&best.value>=120;
  if(shopAction&&best.value<1000&&!emergencyBuild&&!exposedGuard&&!medicalPriority)best={action:advice,value:110,reason:'Shared engine-based shop plan; Eris retains its own five-plant formation policy',memory:{}};
  if(stats)stats.sharedShop={action:advice,adopted:best.action===advice,engineCalls:shopStats.engineCalls};
  const memory={version:1,turn:s.turn,goal:!p.shopOwned?'economy/shop':c.income>=395?'late':'formation/shop',reserve:!p.shopOwned?s.config.shopUnlockCost:0,
   ...(memoryOf(p)?.followUp?{followUp:memoryOf(p).followUp}:{}),...(memoryOf(p)?.pendingBuild?{pendingBuild:p.aiEris.pendingBuild}:{}),...(memoryOf(p)?.replacement?{replacement:p.aiEris.replacement}:{}),...(memoryOf(p)?.combo?{combo:p.aiEris.combo}:{}),...best.memory};
  if(best.action.type==='build'&&best.action.typeId==='chomper'){delete memory.pendingBuild;delete memory.replacement;}
  if(memory.followUp&&(memory.followUp.turn!==s.turn||!trap)&&best.memory?.followUp===undefined)delete memory.followUp;
  if(memory.pendingBuild&&(c.horizon<6||!c.free.some(t=>t.id===memory.pendingBuild.plotId)))delete memory.pendingBuild;
  if(memory.replacement&&(c.horizon<6||!s.map.plots.some(t=>t.id===memory.replacement.target?.plotId)||s.fortresses.some(f=>f.plotId===memory.replacement.target?.plotId&&(!allied(s,f.owner,p)||!def(f.type).income))))delete memory.replacement;
  if(memory.combo?.phase==='mine-next'&&!s.fortresses.some(f=>!allied(s,f.owner,p)&&distance(f,memory.combo.cell)<=1))delete memory.combo;
  if(memory.combo&&memory.combo.phase!=='mine-next'&&!s.mines.some(m=>m.owner===p.id)&&best.action.itemId!=='mine')delete memory.combo;
  if(stats)Object.assign(stats,{profile:'eris',income:c.income,horizon:c.horizon,forecastCalls:c.calls,reason:best.reason,offers:offers.slice(0,10).map(o=>({action:o.action,value:o.value,reason:o.reason})),placement:sites(c).slice(0,10).map(site=>({plotId:site.plot.id,facing:site.facing,roadCells:site.cells.map(t=>t.id),usefulCells:site.useful.map(t=>t.id),score:site.score})),plan:memory,
   hold:best.action.type==='endTurn'?{gold:p.gold,freePlots:c.free.length,plants:Object.fromEntries(['sunbud','twinsun','wallnut','tallnut','chomper'].map(id=>[id,E.plantBuildBlock(s,id)])),items:Object.fromEntries(D.SUPPORT_ITEMS.map(d=>[d.id,{held:p.items[d.id]||0,buy:E.itemBuyBlock(s,d.id),use:E.itemUseBlock(s,d.id)}]))}:undefined});
  return {...best.action,erisMemory:memory};
 }
 const api={version:1,decide,inspect:s=>{const c=context(s);return{income:c.income,horizon:c.horizon,sites:sites(c).map(x=>({plotId:x.plot.id,facing:x.facing,roadCells:x.cells.map(t=>t.id),usefulCells:x.useful.map(t=>t.id),score:x.score}))};},_test:{context,sites,trapGain,mineValue,ordnance,forecast,winningWarpPlan}};root.GGErisAI=api;if(node)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
