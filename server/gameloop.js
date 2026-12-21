/*
 * Intent → engine routing (ONLINE_PLAN.md §5.4). One switch, mirroring ai.js AI.apply, so the
 * engine owns the rules for effects, costs, targets and RNG. Check the protocol's movement
 * phases here before calling engine routines that also serve simulations and local play.
 * Returning the same state rejects a request without broadcasting or advancing the RNG.
 */
const E = require('../shared/engine.js');

// Map a client intent to an engine call. Unknown/'===' means "rejected".
function applyIntent(g, i) {
  switch (i.a) {
    case 'roll': return g.phase === 'roll' ? E.rollDice(g) : g;
    case 'reroll': return E.useReroll(g);
    case 'move': return g.phase === 'rolled' ? E.commitMove(g) : g;
    case 'advance': return g.phase === 'fork' && g.pending?.forkOptions?.includes(i.tile) ? E.advanceMove(g, i.tile) : g;
    case 'build': return E.buildFortress(g, i.plotId, i.typeId, i.facing);
    case 'useItem': return E.useItem(g, i.itemId, i.target);
    case 'fireSniper': return E.fireSniper(g, i.fortressId, i.targetPlayerId);
    case 'buyShop': return E.buyShop(g);
    case 'buyItem': return E.buyItem(g, i.itemId);
    case 'buyShovel': return E.buyShovel(g);
    case 'upgradeShovel': return E.upgradeShovel(g);
    case 'shovel': return E.shovelFortress(g, i.fortressId);
    case 'endTurn': return E.endTurn(g);
    default: return g;            // unknown intent -> treated as rejected
  }
}

// The intent fields worth keeping in the match log (for replay / history). Never store the
// socket, sender identity, or the message envelope — just what applyIntent consumes.
var INTENT_FIELDS = ['a', 'tile', 'plotId', 'typeId', 'facing', 'itemId', 'target',
  'fortressId', 'targetPlayerId'];

function loggableIntent(i) {
  var out = {};
  INTENT_FIELDS.forEach(function (k) { if (i[k] !== undefined) out[k] = i[k]; });
  return out;
}

module.exports = { applyIntent: applyIntent, loggableIntent: loggableIntent };
