// Ledger-based postmortem: exact observed facts, limited interventions, no policy tuning.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const selection = JSON.parse(fs.readFileSync(flags.selection || 'docs/ai/hard/funding-review-selection.json'));
const measured = JSON.parse(fs.readFileSync(selection.report));
const { E, D } = loadReplayRules({ schema: 1, ...selection.source }, { preferArchive: true });
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const definitions = new Map(D.FORTRESSES.map(d => [d.id, d]));
const def = type => definitions.get(type);
const sum = rows => rows.reduce((a, b) => a + b, 0);
const count = (rows, key) => rows.reduce((out, row) => { const k = key(row); out[k] = (out[k] || 0) + 1; return out; }, {});
function objectives(map) {
  const reverse = new Map(map.tiles.map(t => [t.id, []]));
  for (const t of map.tiles) for (const id of t.out) reverse.get(id).push(t.id);
  const reached = new Set(), queue = [...map.checkpoints, map.start].map(id => [id, 0]);
  for (let i = 0; i < queue.length; i++) {
    const [id, distance] = queue[i]; if (distance > 6 || reached.has(id)) continue;
    reached.add(id); for (const previous of reverse.get(id)) queue.push([previous, distance + 1]);
  }
  reached.delete(map.start); return reached;
}
function snapshot(capture) {
  const s = capture.state, actor = s.players[s.current], g = geometry(s.map), anchors = objectives(s.map);
  const enduring = { ...s, players: s.players.map(p => ({ ...p,
    effects: p.effects.filter(e => !['rangeboost', 'strong'].includes(e.effect)) })) };
  const attacks = s.fortresses.filter(f => f.owner === actor.id &&
    (def(f.type).damage || def(f.type).fx || def(f.type).instakill || def(f.type).global) &&
    (!def(f.type).uses || f.usesLeft > 0));
  const cores = attacks.filter(f => def(f.type).global || s.map.tiles.some(t => anchors.has(t.id) &&
    E.coversTile(f, t.x, t.y, E.effRange(enduring, f))));
  return { turn: s.turn, seat: s.current, hp: actor.hp, gold: actor.gold,
    steps: g.toWin(s, actor), income: capture.economy,
    liveAttacks: attacks.length, coversCheckpointOrFinishApproach: cores.length,
    currentlyRocketGuardedCore: cores.filter(f => E.rocketImpact(s, f) !== f).length,
    readyBuilds: D.FORTRESSES.filter(d => !E.plantBuildBlock(s, d.id)).map(d => d.id),
    buyable: D.SUPPORT_ITEMS.filter(d => !E.itemBuyBlock(s, d.id)).map(d => d.id),
    positiveOffers: capture.trace?.candidates.filter(c => c.score > 0).map(c => ({ action: c.action, score: c.score })) || [] };
}
const rows = [];
for (const c of selection.cases) {
  const r = read(c.out), m = measured.rows.flatMap(r => r.matches).find(m => m.id === c.id);
  assert.deepEqual(r.executedHardSource, selection.source);
  assert.deepEqual([r.outcome.winnerLevel, r.outcome.turns, r.outcome.steps], [m.winner, m.turns, m.steps]);
  assert.equal(r.sharedDice.mismatches, 0);
  const edge = Math.floor(m.duration.window.max), ends = r.decisions.filter(d => d.action.type === 'endTurn');
  const tail = r.decisions.filter(d => d.turn > edge), hardSeats = new Set(r.decisions.map(d => d.seat));
  const builds = r.plantEvents.filter(e => e.kind === 'build' && hardSeats.has(e.fortress.owner));
  const byId = new Map(builds.map(e => [e.fortress.id, e]));
  const damage = r.publicEvents.filter(e => e.kind === 'damage' && byId.has(e.fortressId));
  const pushback = r.publicEvents.filter(e => e.kind === 'knockback' && byId.has(e.fortressId));
  const byType = {};
  for (const b of builds) {
    const type = b.fortress.type;
    byType[type] ??= { built: 0, directDamage: 0, damageEvents: 0, knockbackEvents: 0 };
    byType[type].built++;
  }
  for (const e of damage) {
    const row = byType[byId.get(e.fortressId).fortress.type]; row.directDamage += e.amount; row.damageEvents++;
  }
  for (const e of pushback) byType[byId.get(e.fortressId).fortress.type].knockbackEvents++;
  const lateSnapshots = r.captures.filter(x => x.state?.phase === 'action' && x.action?.type === 'endTurn' &&
    ['requested-turn', 'requested-end-turn'].includes(x.reason)).map(snapshot);
  rows.push({ id: c.id, file: c.out, reason: c.reason, outcome: r.outcome,
    duration: m.duration, sharedDice: r.sharedDice,
    maxEndGold: Math.max(...ends.map(d => d.player.gold)),
    tail: { afterTurn: edge, ownEndTurns: tail.filter(d => d.action.type === 'endTurn').length,
      builds: tail.filter(d => d.action.type === 'build').length,
      purchases: tail.filter(d => d.action.type === 'buyItem').length },
    builds: count(r.decisions.filter(d => d.action.type === 'build'), d => d.action.typeId),
    purchases: count(r.decisions.filter(d => d.action.type === 'buyItem'), d => d.action.itemId),
    spend: { plants: sum(Object.entries(m.tactics.hard).filter(([k]) => k.startsWith('sun.plants.')).map(([,v]) => v)),
      items: sum(Object.entries(m.tactics.hard).filter(([k]) => k.startsWith('sun.shopItems.')).map(([,v]) => v)) },
    plantPayoff: byType, lateSnapshots });
}
if (Object.hasOwn(flags, 'summary-only')) {
  const out = flags.out || 'docs/ai/hard/battery-review-report.json';
  fs.writeFileSync(out, JSON.stringify({ source: selection.source, report: selection.report, rows,
    scope: 'All registered replay outcomes and shared dice verified. Actual builds/removals and direct combat; snapshots classify checkpoint/finish approaches without temporary Range/Strong. This map category does not include every hazard objective. Guard status is at each snapshot, not a guarantee through future recharge. Direct ledger excludes poison attribution, theft, Witch and Torch marginal damage; no counterfactual win claim.' }, null, 2) + '\n');
  console.log(JSON.stringify({ out, rows: rows.length }));
  process.exit(0);
}
const interventions = [];
for (const [id, type] of [['work-race-4-701-AB', 'thyme'], ['work-race-4-703-AB', 'thyme'], ['work-2v2-4-704-AB', 'cactus']]) {
  const file = 'docs/ai/hard/funding-reviews/experiments/' + id + '-' + type + '.json.gz', r = read(file);
  const original = read(selection.cases.find(c => c.id === id).out);
  const change = r.captures.find(c => c.reason === 'single-action-override');
  const origin = original.captures.find(c => c.reason === 'requested-turn' && c.turn === change.turn &&
    JSON.stringify(c.action) === JSON.stringify(change.originalAction));
  assert.equal(hashState(origin.state), hashState(change.state));
  assert.deepEqual(r.executedHardSource, selection.source);
  assert.equal(r.sharedDice.mismatches, 0);
  const actor = change.state.players[change.state.current], winner = change.state.players[r.outcome.winnerSeat];
  interventions.push({ id, file, turn: change.turn, originalAction: change.originalAction, action: change.action,
    prefixHash: hashState(change.state), actor: actor.id,
    actorOrOwnTeamWon: actor.id === winner.id || change.state.gameMode === '2v2' && actor.team === winner.team,
    originalOutcome: original.outcome, outcome: r.outcome, sharedDice: r.sharedDice,
    eventWindow: r.publicEvents.filter(e => e.turn >= change.turn && e.turn <= change.turn + 2) });
}
assert.equal(interventions[0].actorOrOwnTeamWon, false, 'FFA bots are rivals, not teammates');
assert.equal(interventions[1].actorOrOwnTeamWon, false);
assert.equal(interventions[2].actorOrOwnTeamWon, true);
const rich = read(selection.cases.find(c => c.id === 'work-race-2-702-AB').out);
const held = rich.captures.find(c => c.turn === 579 && c.action.type === 'endTurn');
const closing = rich.decisions.filter(d => d.turn === 581);
assert.equal(held.state.players[held.state.current].gold, 3825);
assert.equal(held.trace.finishFunding.face, 6);
assert.equal(E.shopRestockIn(held.state.players[0], 'gamble'), 1);
assert.deepEqual(closing.map(d => d.action), [{ type: 'buyItem', itemId: 'gamble' },
  { type: 'useItem', itemId: 'gamble', target: { steps: 6 } }, { type: 'move' }]);
const report = { source: selection.source, selection: 'docs/ai/hard/funding-review-selection.json', rows, interventions,
  richPass: { id: rich.id, turn: 579, gold: 3825, plan: held.trace.finishFunding,
    closing: closing.map(d => ({ action: d.action, gold: d.player.gold })), outcome: rich.outcome,
    classification: 'Concrete imminent finishing plan; not the old 17k idle pattern. No routine medicine or Banana purchase is required just to spend the balance.' },
  diagnoses: {
    'work-race-4-701-AB': 'The next seat is harmless; the second and third seats can finish before our next decision. Chard is valued but the Medium finisher holds a ward. A legal Thyme prevents the immediate loss; the eventual winner is the other Hard rival, so this is NOT proof of a personal FFA win.',
    'work-race-4-703-AB': 'The immediate rival is one step from START. Affordable ground guns cannot intercept the winning START entry. Thyme is ready but is lost behind ordinary scoring/shortlisting. The counterfactual delays loss 222→231 without winning; this is a survival opportunity, not a claimed win-rate gain.',
    'work-2v2-4-703-AB': 'At309: 280 sun, no ready Launcher, first Launcher costs400, Thyme recharging, next rival one step from START. No current legal saving action has been identified; do not invent funds or credit Slow/Root after victory. Earlier resource planning remains a separate question.',
    'work-2v2-4-704-AB': 'At413: 701 sun can buy Launcher400. Direct shot120 is nonlethal against195HP, but leaves75; the existing approach battery then deals80 before START. Rival has one ward and no refillable Berry/second ward in this window. Current guard insists on a direct KO and prioritizes a Wall; the actual one-build intervention produces the shot, a wipe at415 and a team win436.'
  },
  limitations: [
    'All nine reviewed games are the full specified Work loss/outlier set, not holdout or a random sample.',
    'Direct plant damage omits poison attribution, status-only control, theft, deterrence and Torch marginal contributions. Zero recorded damage does not establish a useless plant.',
    'Snapshot objectives use fixed graph approaches within six edges of checkpoints/finish, strip temporary range/Strong, retain real Torch. These diagnostic counts are not the policy ranking or complete Hazard/Mixed evaluation.',
    'Rocket protection is exact at each selected snapshot, not proof that every build was protected throughout its life. Mine outcomes need their separate transition ledger.',
    'Single-action interventions verify an exact prefix and common dice but allow all later responses. Avoiding an immediate loss is not a whole-match win guarantee.',
    'Regular tail building and finite end balances rule out the specific sampled 17k inactivity pattern; they do not prove every move professional.'
  ],
  next: [
    'Forecast every rival before the next friendly decision, including the second seat, using known upkeep and legal public defenses.',
    'Keep affordable Thyme in the immediate survival candidate set even when it rewinds our own progress; do not reset an ally who acts and wins before the rival.',
    'Test nonlethal Launcher plus existing approach damage, with real Berry stock, full-ward availability and the START-before-attacks rule.',
    'Preserve map-based permanent placement and bounded shop fallback; change one concrete immediate-defense policy, then rerun the whole Work matrix before untouched holdout.'
  ] };
const out = 'docs/ai/hard/funding-review-report.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, games: rows.length,
  longGames: rows.filter(r => r.reason === 'long-game-behavior').map(r => ({ id:r.id,maxEndGold:r.maxEndGold,tail:r.tail })),
  interventions: interventions.map(r => ({ id:r.id,actorOrOwnTeamWon:r.actorOrOwnTeamWon,turns:r.outcome.turns })) }));
