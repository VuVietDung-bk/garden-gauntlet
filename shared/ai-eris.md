# Eris policy and CP09 evidence

Eris is a versioned bot profile, not another difficulty level. The registry is
in [bot-profiles.js](bot-profiles.js); [ai-eris.js](ai-eris.js) owns the five-plant
construction policy. The engine enforces its whitelist independently of the
planner. Hard's public engine-based navigation and shop search are shared;
Hard construction proposals are never adopted by Eris.

## Construction

The base plot/facing score uses the directed map, route traffic, checkpoints,
finish and upcoming Hazard/Mixed tiles. It does not follow a runner's current
coordinates. Chomper's two forward cells are intersected with actual road cells.
The second useful cell receives value on the same plant cost and plot; START
and checkpoints are discounted because respawn changes before the bite.

An additional shortlist considers immediate landings. For each living opponent,
six forced public dice outcomes are simulated on copies through the engine,
including forks, movement effects, landing attacks, shields and digestion.
Crossing the range does not count as a bite. Two Aegis can be a real defensive
reply. These are bounded forecasts, not exhaustive searches over an opponent's
future purchases, Gamble choices and Warp responses. Eris's own navigation and
item decisions use Hard's legal-action search for those tools.

Farm investment targets roughly 400 production per own turn, replenishes losses
and stops when the leading runner leaves too little time for a return. Sunflower
has a spacing penalty; Twin can cluster around live Nut cover. Strong trap plots
carry an opportunity cost for farms and guards. Opening the shop competes with
farm growth and Chomper using actual engine prices.

Permanent traps reserve Nut space and fund both plants. Both legal build orders
are simulated so one Discount cannot finance two discounted plants. If Chomper
must go first, a serialized same-turn guard continuation takes priority. Immediate
finish/setback denial may justify an exposed plant; the reason is recorded.
Overlap is penalized, with a smaller penalty for a sleeping trap. A crowded board
can replace farms with a funded guard/trap sequence using the shovel.

## Items and state

Rocket impact and Mine collateral use engine previews, including interception,
Tall-nut area defense and allied losses. Plans can span turns because both items
normally share the big-item slot. Sunflower is the permitted sacrificial plant
for denying a replacement Nut plot. Blind Box is valued from all weighted prize
branches, without reading the next random draw.

Optional cures are compared with movement and investment. Old Root/Slow/Poison
that expires at End turn is retained; fresh dangerous effects remain eligible.
Stock, inventory, actual prices, phase gates and the big-item slot come from the
engine. There is no item or gold grant in the real policy.

A deterministic winning Warp has priority over optional guards, cures and
movement. The engine first proves the complete affordable prefix (roll if
needed, unlock shop, buy Warp, use it); the bot then takes only the first legal
action and rechecks on the next decision. Insufficient money/stock, bans,
anti-camp, allies, petrified bodies and slot rules can invalidate that prefix.

Version-1 `aiEris` memory records the economic goal, reserved shop money, planned
trap/guard/replacement and ordnance combination. Each action rechecks live state;
restore preserves the plan, but a destroyed/occupied target invalidates it.
Forecast copies do not mutate live upkeep, RNG or fortresses. Unavailable
Campaign policy/version interrupts the attempt with zero stars.

## Verification

- [eris.js](../server/test/eris.js): whitelist, modes, challenge initialization,
  real coverage, engine attacks, shields, prices and policy purity.
- [eris-strategy.js](../server/test/eris-strategy.js): engine counterfactuals for
  Nut/Mine/Rocket, sacrificial Sunflower, shop funding, Warp and finish cures.
- [eris-budget.js](../server/test/eris-budget.js): seven ordinary/challenge
  funding boundaries with one-use Discount and a serialized guard continuation.
- [eris-expiry.js](../server/test/eris-expiry.js): expiring versus fresh effects.
- [eris-shop-fallback.js](../server/test/eris-shop-fallback.js): useful remaining
  shop stock when guaranteed items are exhausted.
- [eris-finish.js](../server/test/eris-finish.js): 19 engine-resolved winning-Warp
  acquisition, priority, funding, slot and invalid-target cases.
- [eris-gaps.js](../server/test/eris-gaps.js): checkpoint timing, a one-step
  finish and a full board at turn 2,500 with 17,000 sun.
- [eris-rooms.js](../server/test/eris-rooms.js),
  [eris-pg.js](../server/test/eris-pg.js): real room intents, transaction/unlock,
  host authority, restore, replay and provenance. Near-win fixtures are labelled
  functional checks and are not used to claim bot strength.
- [paired measurements](../docs/qa/eris/README.md):
  preregistered native-RNG seeds, all outcomes and per-plant/item telemetry.

The fixed seed/map/seat pairs compare the specialist against a harness-only Hard
baseline restricted to exactly the same legal plants. There is no preselected
win-rate gate. Keep short/long outcomes and failures in the primary comparison;
duration filtering alone cannot establish a causal strength advantage. The
Campaign challenge experiment uses Medium controllers for humans, not actual
human playtests. Campaign-wide completion/balance is recorded separately in [CP11 QA](../docs/qa/campaign/README.md).

The 624-game paired report is a frozen policy snapshot. The subsequent isolated
winning-Warp prefix fix is recorded in its `post-measurement.json` with a new
policy/rules hash and separate functional regression evidence. Do not relabel
the earlier win rates as measurements of the changed policy.
