/*
 * Intent → engine routing (ONLINE_PLAN.md §5.4). One switch, mirroring ai.js AI.apply, so the
 * engine stays the single place every rule (cost, recharge, cooldown, stock, targeting, turn
 * phase) is enforced. The engine's contract does the validation for us: an illegal action
 * returns the SAME state object (===), which the caller turns into an {t:'error'} reply and
 * does not broadcast. The server owns the RNG (seeded in state), so results are authoritative.
 */
const E = require('../shared/engine.js');

// Map a client intent to an engine call. Unknown/'===' means "rejected".
function applyIntent(g, i) {
  switch (i.a) {
    case 'roll': return E.rollDice(g);
    case 'reroll': return E.useReroll(g);
    case 'move': return E.commitMove(g);
    case 'advance': return E.advanceMove(g, i.tile != null ? i.tile : null);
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
