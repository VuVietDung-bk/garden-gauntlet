/* Garden Gauntlet — React UI (htm, no build step). Drives window.GGEngine. */
(function () {
  'use strict';
  var html = htm.bind(React.createElement);
  var useState = React.useState;
  var useEffect = React.useEffect;
  var useRef = React.useRef;
  var D = window.GGData;
  var E = window.GGEngine;
  var AI = window.GGAI;
  var AI_DELAY = 600;        // fixed pace for computer turns, so they stay watchable
  // Safety valve against a hang, NOT a rule — it must sit above the longest honest turn or
  // it silently robs the AI of its last builds. A rich late game on the largest map spends
  // 14 (one economy plant, then one of every other type its recharge allows).
  var AI_MAX_ACTIONS = 20;
  var TS = D.CONFIG.tileSize;

  // editable-per-game CONFIG keys (tileSize/plotReach are build/render constants, excluded)
  var CFG_NUM_FIELDS = [
    { key: 'defaultTargetLaps', label: 'Laps to win', min: 1, max: 20, step: 1 },
    { key: 'maxHp', label: 'Max HP', min: 1, max: 9999, step: 1 },
    { key: 'startGold', label: 'Starting sun', min: 0, max: 999999, step: 10 },
    { key: 'passiveIncome', label: 'Passive sun / round', min: 0, max: 9999, step: 1 },
    { key: 'startRerolls', label: 'Starting rerolls', min: 0, max: 99, step: 1 },
    { key: 'shovelCost', label: 'Shovel price', min: 0, max: 999999, step: 50 },
    { key: 'shovelUpgradeBase', label: 'Shovel upgrade base', min: 1, max: 999999, step: 50 },
    { key: 'shopUnlockCost', label: 'Item Shop unlock', min: 0, max: 999999, step: 50 }
    // shovel max level + refund% are hardcoded in engine (not per-game configurable)
  ];
  function cfgDefaults() {
    var o = {};
    CFG_NUM_FIELDS.forEach(function (f) { o[f.key] = D.CONFIG[f.key]; });
    o.startItems = Object.assign({}, D.CONFIG.startItems || {});
    o.confirmActions = D.CONFIG.confirmActions !== false;
    o.tileMix = D.CONFIG.tileMix || 'balanced';
    o.tileWeights = Object.assign({}, D.CONFIG.tileWeights || {});
    return o;
  }
  function loadSettings() {
    var d = cfgDefaults();
    try {
      var raw = window.localStorage.getItem('gg_settings');
      if (raw) {
        var s = JSON.parse(raw);
        return Object.assign(d, s, {
          startItems: Object.assign({}, d.startItems, s.startItems || {}),
          tileWeights: Object.assign({}, d.tileWeights, s.tileWeights || {})
        });
      }
    } catch (e) {}
    return d;
  }
  function saveSettings(cfg) { try { window.localStorage.setItem('gg_settings', JSON.stringify(cfg)); } catch (e) {} }
  function clampNum(v, f) { if (isNaN(v)) v = f.min; return Math.max(f.min, Math.min(f.max, v)); }

  // avatar may be an emoji (default) or an uploaded image data-URL
  function isImgAvatar(av) { return typeof av === 'string' && av.indexOf('data:') === 0; }
  function avatarInner(av) { return isImgAvatar(av) ? html`<img class="av-img" src=${av} alt="" />` : av; }

  // Short capability tags for a fortress (shared by the Almanac and hover tooltips).
  function fortTags(f) {
    var t = [f.category];
    if (f.global) t.push('global');
    else if (f.directional) t.push('straight line ' + f.range);
    else if (f.area === 'plus') t.push('plus (' + (f.range * 4) + ' cells)');
    else if (f.range) t.push('radius ' + f.range);
    if (f.damage) t.push('dmg ' + f.damage);
    if (f.instakill) t.push('instant KO');
    if (f.steal && f.steal.gold) t.push('steals ' + f.steal.gold + ' sun');
    if (f.steal && f.steal.item) t.push('steals item');
    if (f.landOnly) t.push('on stop');
    if (f.arm) t.push('arms ' + f.arm);
    if (f.consumable) t.push('one-shot');
    if (f.uses) t.push(f.uses + ' uses');
    if (f.cooldown) t.push('fire cd ' + f.cooldown);
    if (f.recharge) t.push('recharge ' + f.recharge);
    if (f.costPerOwned) t.push('+' + f.costPerOwned + '/owned');
    if (f.income) t.push('+' + f.income + ' sun');
    if (f.protectRadius) t.push('shields 3×3' + (f.shieldAll ? ' (all at once)' : ''));
    if (f.shieldHp > 1) t.push('takes ' + f.shieldHp + ' hits');
    if (f.lifespan) t.push('lasts ' + f.lifespan + ' rounds');
    if (f.resetAll) t.push('fires on planting');
    if (f.startRecharge) t.push('locked ' + f.startRecharge + ' rounds at start');
    return t;
  }
  function itemTags(it) {
    var t = ['target: ' + it.target];
    if (it.stockMax) t.push('stock ' + it.stockMax + ' · restock ' + it.restockEvery);
    if (it.id === 'mine') t.push((it.radius * 2 + 1) + '×' + (it.radius * 2 + 1) + ' · fuse ' + it.fuse + ' rounds');
    if (it.heal) t.push('+' + it.heal + ' HP');
    if (it.minSteps) t.push('move ' + it.minSteps + '–' + it.maxSteps);
    if (it.preRollOnly) t.push('before roll only');
    t.push(E.isSpammable(it) ? 'spammable' : '1 per turn');
    if (it.shopOnly) t.push('shop only');
    if (it.odds) {
      var tot = 0, ev = 0;
      it.odds.forEach(function (o) { var d = E.itemDef(o.id); tot += o.w; ev += o.w * (d ? d.cost : 0); });
      t.push('avg value ☀️ ' + Math.round(ev / tot));
    }
    return t;
  }
  // The Blind Box publishes its own odds — a gamble the player cannot inspect is just a con.
  function itemOdds(it) {
    if (!it.odds) return null;
    var tot = 0;
    it.odds.forEach(function (o) { tot += o.w; });
    return it.odds.map(function (o) {
      var d = E.itemDef(o.id);
      return { id: o.id, icon: d.icon, name: d.name, pct: Math.round(1000 * o.w / tot) / 10, cost: d.cost };
    });
  }

  function tileIndex(map) { var idx = {}; map.tiles.forEach(function (t) { idx[t.id] = t; }); return idx; }
  function cLeft(map, x) { return (x - map.bounds.minX) * TS; }
  function cTop(map, y) { return (y - map.bounds.minY) * TS; }
  function cCx(map, x) { return cLeft(map, x) + TS / 2; }
  function cCy(map, y) { return cTop(map, y) + TS / 2; }

  // ===================================================================
  //  SETUP
  // ===================================================================
  function Setup(props) {
    var _map = useState('medium'); var mapId = _map[0], setMapId = _map[1];
    var _n = useState(2); var count = _n[0], setCount = _n[1];
    var _names = useState(D.PLAYERS.map(function (p) { return p.name; })); var names = _names[0], setNames = _names[1];
    var _avatars = useState(D.PLAYERS.map(function (p) { return p.avatar; })); var avatars = _avatars[0], setAvatars = _avatars[1];
    // every seat is a human by default; 'easy'/'hard' turn it into a computer player
    var _seats = useState(D.PLAYERS.map(function () { return 'human'; })); var seats = _seats[0], setSeats = _seats[1];
    function setSeat(i, v) { var a = seats.slice(); a[i] = v; setSeats(a); }
    var fileRefs = useRef([]);
    // --- per-game settings (override CONFIG before starting) ---
    var _cfg = useState(loadSettings()); var cfg = _cfg[0], setCfg = _cfg[1];
    var _showCfg = useState(false); var showCfg = _showCfg[0], setShowCfg = _showCfg[1];
    function setCfgKey(k, v) { var n = Object.assign({}, cfg); n[k] = v; setCfg(n); }
    function setItemCount(id, v) { var it = Object.assign({}, cfg.startItems); if (v <= 0) delete it[id]; else it[id] = v; setCfg(Object.assign({}, cfg, { startItems: it })); }
    function setTileWeight(k, v) { var w = Object.assign({}, cfg.tileWeights); w[k] = Math.max(0, Math.min(99, v)); setCfg(Object.assign({}, cfg, { tileWeights: w })); }
    function setTileMix(m) { setCfg(Object.assign({}, cfg, { tileMix: m })); }
    function setName(i, v) { var n = names.slice(); n[i] = v; setNames(n); }
    function setAvatar(i, v) { var a = avatars.slice(); a[i] = v; setAvatars(a); }
    // read an uploaded image, crop-to-square and downscale to 64px so the data-URL
    // stays tiny (it is stored in game state and cloned on every action).
    function onFile(i, file) {
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var size = 64, c = document.createElement('canvas'); c.width = size; c.height = size;
          var ctx = c.getContext('2d');
          var s = Math.min(img.width, img.height);
          ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
          setAvatar(i, c.toDataURL('image/jpeg', 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    }
    function start() {
      var players = [];
      for (var i = 0; i < count; i++) players.push({
        name: names[i] || D.PLAYERS[i].name, color: D.PLAYERS[i].color, accent: D.PLAYERS[i].accent,
        avatar: avatars[i] || D.PLAYERS[i].avatar,
        kind: seats[i] === 'human' ? 'human' : 'ai',
        aiLevel: seats[i] === 'hard' ? 'hard' : 'easy'
      });
      saveSettings(cfg);
      props.onStart(mapId, players, cfg.defaultTargetLaps, cfg);
    }
    return html`
      <div class="setup">
        <h1 class="title">🌱 Garden Gauntlet</h1>
        <p class="subtitle">Race your sprout around a one-way garden, run the gauntlet of rival plant-forts, and be first to finish your laps.</p>
        <section class="setup-block">
          <h2>Choose a map</h2>
          <div class="map-cards">
            ${D.MAP_LIST.map(function (m) {
              var mm = D.MAPS[m.id];
              return html`<button key=${m.id} class=${'map-card' + (mapId === m.id ? ' sel' : '')} onClick=${function () { setMapId(m.id); }}>
                <div class="map-name">${m.name}</div>
                <div class="map-meta">${mm.tiles.length} tiles · one-way</div>
                <div class="map-blurb">${m.blurb}</div>
              </button>`;
            })}
          </div>
        </section>
        <section class="setup-block">
          <h2>Players</h2>
          <div class="count-row">${[2, 3, 4].map(function (c) { return html`<button key=${c} class=${'chip' + (count === c ? ' sel' : '')} onClick=${function () { setCount(c); }}>${c} players</button>`; })}</div>
          <div class="player-setup">
            ${D.PLAYERS.slice(0, count).map(function (p, i) {
              var custom = isImgAvatar(avatars[i]);
              return html`<div class="player-setup-row" key=${i}>
                <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(avatars[i])}</span>
                <input class="name-input" value=${names[i]} maxLength="12" onInput=${function (e) { setName(i, e.target.value); }} />
                <input type="file" accept="image/*" style=${{ display: 'none' }}
                  ref=${function (el) { fileRefs.current[i] = el; }}
                  onChange=${function (e) { onFile(i, e.target.files && e.target.files[0]); e.target.value = ''; }} />
                <button class="btn-ghost small" onClick=${function () { fileRefs.current[i] && fileRefs.current[i].click(); }}>⬆ Photo</button>
                ${custom ? html`<button class="btn-ghost small" title="Reset to emoji" onClick=${function () { setAvatar(i, D.PLAYERS[i].avatar); }}>↺</button>` : null}
                <div class="seat-pick">
                  ${[['human', '👤 Human'], ['easy', '🤖 Easy'], ['hard', '🤖 Hard']].map(function (o) {
                    return html`<button key=${o[0]} class=${'chip tiny' + (seats[i] === o[0] ? ' sel' : '')}
                      onClick=${function () { setSeat(i, o[0]); }}>${o[1]}</button>`;
                  })}
                </div>
              </div>`;
            })}
          </div>
        </section>
        <section class="setup-block">
          <div class="cfg-header">
            <h2>Game settings</h2>
            <button class="btn-ghost small" onClick=${function () { setShowCfg(!showCfg); }}>${showCfg ? 'Hide ▲' : 'Customize ▼'}</button>
          </div>
          ${showCfg ? html`<div class="cfg-body">
            <div class="cfg-grid">
              ${CFG_NUM_FIELDS.map(function (f) {
                var val = f.pct ? Math.round((cfg[f.key] || 0) * 100) : cfg[f.key];
                return html`<label class="cfg-field" key=${f.key}>
                  <span class="cfg-label">${f.label}${f.pct ? ' (%)' : ''}</span>
                  <input class="cfg-input" type="number" value=${val}
                    min=${f.pct ? 0 : f.min} max=${f.pct ? 100 : f.max} step=${f.pct ? 5 : f.step}
                    onInput=${function (e) {
                      var raw = parseFloat(e.target.value);
                      var v = f.pct ? clampNum(raw, { min: 0, max: 100 }) / 100 : clampNum(raw, f);
                      setCfgKey(f.key, v);
                    }} />
                </label>`;
              })}
            </div>
            <div class="cfg-items">
              <span class="cfg-label">Starting items</span>
              <div class="cfg-item-row">
                ${D.SUPPORT_ITEMS.map(function (it) {
                  var n = cfg.startItems[it.id] || 0;
                  return html`<div class="cfg-item" key=${it.id} title=${it.name}>
                    <span class="cfg-item-icon">${it.icon}</span>
                    <button class="step" onClick=${function () { setItemCount(it.id, Math.max(0, n - 1)); }}>−</button>
                    <span class="cfg-item-n">${n}</span>
                    <button class="step" onClick=${function () { setItemCount(it.id, Math.min(9, n + 1)); }}>+</button>
                  </div>`;
                })}
              </div>
            </div>
            ${(function () {
              var mm = D.MAPS[mapId];
              var N = mm ? mm.tiles.filter(function (t) { return t.kind !== 'start' && t.kind !== 'checkpoint'; }).length : 0;
              var totalW = 0; D.TILE_KINDS.forEach(function (k) { totalW += (cfg.tileWeights[k.kind] || 0); });
              return html`<div class="cfg-tiles">
                <div class="cfg-label-row">
                  <span class="cfg-label">Tile mix <span class="panel-hint">${N} path tiles on this map</span></span>
                  <div class="mix-mode">
                    <button class=${'chip tiny' + (cfg.tileMix !== 'random' ? ' sel' : '')} onClick=${function () { setTileMix('balanced'); }}>Balanced</button>
                    <button class=${'chip tiny' + (cfg.tileMix === 'random' ? ' sel' : '')} onClick=${function () { setTileMix('random'); }}>Random</button>
                  </div>
                </div>
                <div class="cfg-tile-row">
                  ${D.TILE_KINDS.map(function (tk) {
                    var w = cfg.tileWeights[tk.kind] || 0;
                    var approx = totalW > 0 ? Math.round(N * w / totalW) : 0;
                    return html`<div class="cfg-tile" key=${tk.kind}>
                      <span class="cfg-tile-icon">${tk.icon || '⬜'}</span>
                      <span class="cfg-tile-name">${tk.kind}</span>
                      <input class="cfg-tile-input" type="number" min="0" max="99" value=${w}
                        onInput=${function (e) { var v = parseInt(e.target.value, 10); setTileWeight(tk.kind, isNaN(v) ? 0 : v); }} />
                      <span class="cfg-tile-approx">≈ ${approx}</span>
                    </div>`;
                  })}
                </div>
                <div class="note small">${cfg.tileMix === 'random'
                  ? 'Random: every tile is rolled independently — counts vary between games (≈ shows the average).'
                  : 'Balanced: each map gets these exact counts, so the mix never skews.'}</div>
              </div>`;
            })()}
            <label class="cfg-toggle">
              <input type="checkbox" checked=${cfg.confirmActions !== false} onChange=${function (e) { setCfgKey('confirmActions', e.target.checked); }} />
              <span>Ask to confirm before building, using items & ending turn</span>
            </label>
            <button class="btn-ghost small" onClick=${function () { setCfg(cfgDefaults()); }}>↺ Reset to defaults</button>
          </div>` : html`<div class="note small">${cfg.defaultTargetLaps} laps · HP ${cfg.maxHp} · sun ${cfg.startGold} (+${cfg.passiveIncome}/round) · shovel ${cfg.shovelCost} · confirms ${cfg.confirmActions === false ? 'off' : 'on'} · tiles ${cfg.tileMix}. Click Customize to change.</div>`}
        </section>

        <button class="btn-primary big" onClick=${start}>Start Game →</button>
        <p class="tiphint">Follow the arrows — roads are one-way. Attack plants fire in the direction they face.</p>
      </div>`;
  }

  // ===================================================================
  //  CODEX BOOK
  // ===================================================================
  // A tiered family (gift/hazard) row: header shows the family & its overall
  // odds, and expands to reveal each tier's own flavour text + real odds
  // (family% × tier%). Single-tier families still expand to show their text.
  function FamilyRow(props) {
    var fam = props.fam, famPct = props.famPct, good = props.good;
    var open = props.open, onToggle = props.onToggle;
    var tierTot = 0; fam.tiers.forEach(function (t) { tierTot += t.w; });
    // Round each tier's global odds to one decimal, then show the family total
    // as the SUM of those displayed tiers — so the parts always add to the whole
    // (avoids round(a)+round(b) ≠ round(a+b) looking wrong).
    var tierPct = fam.tiers.map(function (t) { return Math.round(famPct * (t.w / tierTot) * 1000) / 10; });
    var famShown = tierPct.reduce(function (a, b) { return a + b; }, 0);
    var fmt = function (v) { return (Math.round(v * 10) / 10) + '%'; };
    return html`<div class=${'book-fam ' + (good ? 'good' : 'bad')} key=${fam.id}>
      <button class="fam-head" onClick=${onToggle}>
        <span class="fam-caret">${open ? '▾' : '▸'}</span>
        <span class="fam-icon">${fam.icon}</span>
        <span class="fam-name">${fam.name}</span>
        ${props.badge ? html`<span class="fam-badge">${props.badge}</span>` : null}
        <span class="fam-count">${fam.tiers.length > 1 ? fam.tiers.length + ' tiers' : ''}</span>
        <span class="br-odds">${fmt(famShown)}</span>
      </button>
      ${open ? html`<div class="fam-tiers">
        ${fam.tiers.map(function (t, i) {
          return html`<div class="fam-tier" key=${i}>
            <span class="br-text">${t.text}</span>
            <span class="br-odds">${fmt(tierPct[i])}</span>
          </div>`;
        })}
      </div>` : null}
    </div>`;
  }

  function Book(props) {
    // collapsed sections + expanded families are per-open UI state
    var collapsedState = useState({});
    var collapsed = collapsedState[0], setCollapsed = collapsedState[1];
    var openFamState = useState({});
    var openFam = openFamState[0], setOpenFam = openFamState[1];
    function toggleSec(k) { setCollapsed(function (c) { var n = Object.assign({}, c); n[k] = !n[k]; return n; }); }
    function toggleFam(id) { setOpenFam(function (c) { var n = Object.assign({}, c); n[id] = !n[id]; return n; }); }

    function Section(key, title, note, body) {
      var isOpen = !collapsed[key];
      return html`<div class="book-sec">
        <button class="book-sechead" onClick=${function () { toggleSec(key); }}>
          <span class="sec-caret">${isOpen ? '▾' : '▸'}</span>
          <h3>${title} ${note ? html`<span class="h3-note">${note}</span>` : null}</h3>
        </button>
        ${isOpen ? body : null}
      </div>`;
    }

    var giftTot = 0; D.GIFTS.forEach(function (g) { giftTot += g.family_w; });
    var hazTot = 0; D.DEBUFFS.forEach(function (d) { hazTot += d.family_w; });
    var metaTot = 0; D.META_EVENTS.forEach(function (m) { metaTot += m.family_w; });

    return html`<div class="overlay" onClick=${props.onClose}>
      <div class="book" onClick=${function (e) { e.stopPropagation(); }}>
        <div class="book-head"><h2>📖 Almanac</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">
          ${Section('forts', 'Fortress plants', null, html`<div class="book-grid">
            ${D.FORTRESSES.map(function (f) {
              return html`<div class="book-card" key=${f.id}>
                <div class="bc-head"><span class="bc-sprite">${f.sprite}</span><span class="bc-name">${f.name}</span><span class="bc-cost">☀️ ${f.cost}</span></div>
                <div class="bc-tags">
                  ${fortTags(f).map(function (t, i) { return html`<span class="tag" key=${i}>${t}</span>`; })}
                </div>
                <div class="bc-desc">${f.desc}</div>
              </div>`;
            })}
          </div>`)}
          ${Section('items', 'Support items', null, html`<div class="book-grid">
            ${D.SUPPORT_ITEMS.map(function (it) {
              var odds = itemOdds(it);
              return html`<div class="book-card" key=${it.id}>
                <div class="bc-head"><span class="bc-sprite">${it.icon}</span><span class="bc-name">${it.name}</span></div>
                <div class="bc-tags">${itemTags(it).map(function (t, i) { return html`<span class="tag" key=${i}>${t}</span>`; })}</div>
                <div class="bc-desc">${it.desc}</div>
                ${odds ? html`<div class="ic-odds">${odds.map(function (o) {
                  return html`<div class="odds-row" key=${o.id}><span class="odds-name">${o.icon} ${o.name}</span><span class="odds-pct">${o.pct}%</span></div>`;
                })}</div>` : null}
              </div>`;
            })}
          </div>`)}
          ${Section('gifts', '🎁 Gifts', '(drawn on gift & mixed tiles — click a family for tiers)', html`<div class="book-rows">
            ${D.GIFTS.slice().sort(function (a, b) { return b.family_w - a.family_w; }).map(function (g) {
              return html`<${FamilyRow} key=${g.id} fam=${g} good=${true} famPct=${g.family_w / giftTot} open=${!!openFam[g.id]} onToggle=${function () { toggleFam(g.id); }} />`;
            })}
          </div>`)}
          ${Section('hazards', '☣️ Hazards', '(drawn on hazard & mixed tiles — click a family for tiers)', html`<div class="book-rows">
            ${D.DEBUFFS.slice().sort(function (a, b) { return b.family_w - a.family_w; }).map(function (d) {
              return html`<${FamilyRow} key=${d.id} fam=${d} good=${false} famPct=${d.family_w / hazTot} open=${!!openFam[d.id]} onToggle=${function () { toggleFam(d.id); }} />`;
            })}
          </div>`)}
          ${Section('meta', '🌐 Meta events', '(fire when someone STOPS on a 🌐 tile — affect multiple players)', html`<div class="book-rows">
            ${D.META_EVENTS.slice().sort(function (a, b) { return b.family_w - a.family_w; }).map(function (m) {
              return html`<${FamilyRow} key=${m.id} fam=${m} good=${E.fxIsGood(m.tiers[0].fx)} badge=${m.scope} famPct=${m.family_w / metaTot} open=${!!openFam[m.id]} onToggle=${function () { toggleFam(m.id); }} />`;
            })}
          </div>`)}
          ${Section('effects', 'Status effects', '(applied by plants, tiles & items)', html`<div class="book-rows">
            ${Object.keys(D.EFFECTS).map(function (k) {
              var e = D.EFFECTS[k];
              return html`<div class=${'book-row ' + (e.good ? 'good' : 'bad')} key=${k}>
                <span class="br-eff"><span class=${'eff ' + (e.good ? 'good' : 'bad')}>${e.icon} ${e.name}</span></span>
                <span class="br-text">${e.desc}</span>
                <span class="br-odds">${e.good ? 'buff' : 'debuff'}</span>
              </div>`;
            })}
          </div>`)}
        </div>
      </div>
    </div>`;
  }

  // ===================================================================
  //  BOARD
  // ===================================================================
  function Board(props) {
    var game = props.game, ui = props.ui, map = game.map, idx = tileIndex(map);
    var vpRef = useRef(null);
    var _pan = useState({ x: 40, y: 40 }); var pan = _pan[0], setPan = _pan[1];
    var _scale = useState(1); var scale = _scale[0], setScale = _scale[1];
    var _smooth = useState(true); var smooth = _smooth[0], setSmooth = _smooth[1];
    var drag = useRef(null);
    var _boom = useState(null); var boom = _boom[0], setBoom = _boom[1];

    // keep latest pan/scale readable from the (once-registered) wheel listener
    var panRef = useRef(pan); panRef.current = pan;
    var scaleRef = useRef(scale); scaleRef.current = scale;
    var MIN_ZOOM = 0.35, MAX_ZOOM = 2.5;

    var W = (map.bounds.maxX - map.bounds.minX + 1) * TS;
    var H = (map.bounds.maxY - map.bounds.minY + 1) * TS;
    var TG = Math.round(TS * 0.09), PG = Math.round(TS * 0.19);
    function tileBox(o) { return { left: (cLeft(map, o.x) + TG) + 'px', top: (cTop(map, o.y) + TG) + 'px', width: (TS - 2 * TG) + 'px', height: (TS - 2 * TG) + 'px' }; }
    function plotBox(o) { return { left: (cLeft(map, o.x) + PG) + 'px', top: (cTop(map, o.y) + PG) + 'px', width: (TS - 2 * PG) + 'px', height: (TS - 2 * PG) + 'px' }; }

    var activeTile = game.players[game.current].tile;
    useEffect(function () {
      var vp = vpRef.current; if (!vp) return; var t = idx[activeTile]; if (!t) return;
      var s = scaleRef.current;
      setSmooth(true);
      setPan({ x: vp.clientWidth / 2 - cCx(map, t.x) * s, y: vp.clientHeight / 2 - cCy(map, t.y) * s });
    }, [game.current, activeTile, game.mapId]);

    // wheel zoom with the cursor as pivot (registered natively so preventDefault
    // works — React's synthetic onWheel is passive and cannot block page scroll).
    useEffect(function () {
      var vp = vpRef.current; if (!vp) return;
      function onWheel(e) {
        e.preventDefault();
        var rect = vp.getBoundingClientRect();
        var mx = e.clientX - rect.left, my = e.clientY - rect.top;
        var prev = scaleRef.current;
        var next = prev * (e.deltaY < 0 ? 1.1 : 1 / 1.1);
        next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
        if (next === prev) return;
        var k = next / prev, cur = panRef.current;
        // keep the world point under the cursor fixed: pan' = mouse - (mouse - pan) * k
        setSmooth(false);
        setPan({ x: mx - (mx - cur.x) * k, y: my - (my - cur.y) * k });
        setScale(next);
      }
      vp.addEventListener('wheel', onWheel, { passive: false });
      return function () { vp.removeEventListener('wheel', onWheel); };
    }, []);

    // explosion fx
    useEffect(function () {
      if (game.lastBoom) { setBoom(game.lastBoom); var t = setTimeout(function () { setBoom(null); }, 950); return function () { clearTimeout(t); }; }
    }, [game.lastBoom ? game.lastBoom.key : 0]);

    function onDown(e) { setSmooth(false); drag.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y }; }
    function onMove(e) { if (!drag.current) return; setPan({ x: drag.current.px + (e.clientX - drag.current.sx), y: drag.current.py + (e.clientY - drag.current.sy) }); }
    function onUp() { drag.current = null; }

    var preview = {};
    // the plot the player just clicked — the facing popover anchors on it (rendered
    // INSIDE the canvas at world coords, so it shares the plots' coordinate space).
    var facePlot = null;
    if (ui.mode === 'facing' && ui.plotId) {
      var plot = map.plots.filter(function (p) { return p.id === ui.plotId; })[0];
      if (plot) {
        E.previewCoverage(game, plot, ui.typeId, ui.facing, game.current).forEach(function (id) { preview[id] = true; });
        facePlot = plot;
      }
    }
    var forkSet = {};
    if (game.phase === 'fork' && game.pending) game.pending.forkOptions.forEach(function (id) { forkSet[id] = true; });

    var occupied = {}; game.fortresses.forEach(function (f) { occupied[f.plotId] = f; });
    var canPlace = ui.mode === 'placing';
    var cellTarget = ui.mode === 'item-cell';
    var fortTarget = ui.mode === 'item-fortress';
    var shovelTarget = ui.mode === 'shovel';
    var tokenTarget = ui.mode === 'sniper' || ui.mode === 'item-player';

    var byTile = {}; game.players.forEach(function (p) { (byTile[p.tile] = byTile[p.tile] || []).push(p); });

    // directed edges with arrows
    var arrows = [];
    map.tiles.forEach(function (t) {
      t.out.forEach(function (nid) {
        var o = idx[nid];
        var ax = cCx(map, t.x), ay = cCy(map, t.y), bx = cCx(map, o.x), by = cCy(map, o.y);
        var mx = (ax + bx) / 2, my = (ay + by) / 2;
        var ux = Math.sign(bx - ax), uy = Math.sign(by - ay);
        var px = -uy, py = ux;
        var tip = (mx + ux * 7) + ',' + (my + uy * 7);
        var b1 = (mx - ux * 3 + px * 5) + ',' + (my - uy * 3 + py * 5);
        var b2 = (mx - ux * 3 - px * 5) + ',' + (my - uy * 3 - py * 5);
        arrows.push({ x1: ax, y1: ay, x2: bx, y2: by, tri: tip + ' ' + b1 + ' ' + b2, key: t.id + '>' + nid });
      });
    });

    return html`
      <div class="board-viewport" ref=${vpRef} onMouseDown=${onDown} onMouseMove=${onMove} onMouseUp=${onUp} onMouseLeave=${onUp}>
        <div class="board-canvas" style=${{ width: W + 'px', height: H + 'px', transformOrigin: '0 0', transform: 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + scale + ')', transition: smooth ? 'transform .4s ease' : 'none' }}>
          <svg class="track-layer" width=${W} height=${H}>
            ${arrows.map(function (a) { return html`<line key=${a.key} x1=${a.x1} y1=${a.y1} x2=${a.x2} y2=${a.y2} class="track-line" />`; })}
            ${arrows.map(function (a) { return html`<polygon key=${'a' + a.key} points=${a.tri} class="track-arrow" />`; })}
          </svg>

          ${map.plots.map(function (plot) {
            var f = occupied[plot.id];
            if (f) {
              var def = E.fortDef(f.type), owner = game.players[f.owner];
              var canRocket = fortTarget && f.owner !== game.current;
              var canDig = shovelTarget && f.owner === game.current;
              var ftCls = 'fortress' + (canRocket ? ' targetable' : '') + (canDig ? ' diggable' : '');
              return html`<div key=${plot.id} class="plot built" style=${plotBox(plot)}>
                <div class=${ftCls} style=${{ borderColor: owner.color, boxShadow: '0 0 0 2px ' + owner.color }}
                     title=${def.name + ' — ' + owner.name}
                     onClick=${canRocket ? function (e) { e.stopPropagation(); props.onFortress(f.id); } : canDig ? function (e) { e.stopPropagation(); props.onShovel(f.id); } : null}>
                  <span class="fort-sprite">${def.sprite}</span>
                  ${def.directional ? html`<span class="facing-arrow">${D.FACINGS[f.facing].arrow}</span>` : null}
                  ${f.cooldownLeft > 0 ? html`<span class="cd-badge">${f.cooldownLeft}</span>` : null}
                  ${f.disabledTurns > 0 ? html`<span class="cd-badge off">✖</span>` : null}
                  ${def.lifespan && f.lifeLeft > 0 ? html`<span class="cd-badge life" title="Withers in ${f.lifeLeft} rounds">${f.lifeLeft}</span>` : null}
                  ${def.shieldHp > 1 && E.shieldLeftOf(f) > 0 ? html`<span class="cd-badge shield" title="Can absorb ${E.shieldLeftOf(f)} more hit(s)">🛡${E.shieldLeftOf(f)}</span>` : null}
                </div>
              </div>`;
            }
            var clickable = canPlace || cellTarget;
            return html`<div key=${plot.id}
              class=${'plot' + (canPlace ? ' placeable' : '') + (cellTarget ? ' celltarget' : '') + (ui.plotId === plot.id ? ' active' : '')}
              style=${plotBox(plot)}
              onClick=${clickable ? function (e) { e.stopPropagation(); if (canPlace) props.onPlotClick(plot.id); else props.onCell(plot.x, plot.y); } : null}></div>`;
          })}

          ${map.tiles.map(function (t) {
            var kind = game.tileType[t.id];
            var cls = 'tile k-' + (t.kind === 'start' ? 'start' : t.kind === 'checkpoint' ? 'checkpoint' : kind);
            if (preview[t.id]) cls += ' covered';
            if (forkSet[t.id]) cls += ' fork';
            if (cellTarget) cls += ' celltarget';
            var onClk = forkSet[t.id] ? function (e) { e.stopPropagation(); props.onForkClick(t.id); }
              : cellTarget ? function (e) { e.stopPropagation(); props.onCell(t.x, t.y); } : null;
            var icon = tileIcon(t, kind);
            if (t.kind === 'checkpoint' && game.players[game.current].cpVisited[t.id]) { icon = '✅'; cls += ' cp-done'; }
            return html`<div key=${t.id} class=${cls} style=${tileBox(t)} onClick=${onClk}><span class="tile-icon">${icon}</span></div>`;
          })}

          ${game.mines.map(function (m, i) {
            return html`<div key=${'m' + i} class="mine" style=${{ left: (cCx(map, m.x) - 15) + 'px', top: (cCy(map, m.y) - 15) + 'px' }} title=${'Spore Mine — fuse ' + m.fuse}>
              <span>💣</span><span class="mine-fuse">${m.fuse}</span>
            </div>`;
          })}

          ${boom ? html`<div class="boom" style=${{ left: cCx(map, boom.x) + 'px', top: cCy(map, boom.y) + 'px', width: ((boom.r * 2 + 1) * TS) + 'px', height: ((boom.r * 2 + 1) * TS) + 'px' }}></div>` : null}

          ${Object.keys(byTile).map(function (tid) {
            var t = idx[tid], group = byTile[tid];
            return group.map(function (p, i) {
              var off = group.length > 1 ? (i - (group.length - 1) / 2) * 15 : 0;
              var clsTok = 'token' + (p.id === game.current ? ' active' : '') + (tokenTarget && p.id !== game.current ? ' targetable' : '');
              return html`<div key=${p.id} class=${clsTok}
                style=${{ left: (cCx(map, t.x) + off - 16) + 'px', top: (cCy(map, t.y) - 16) + 'px', background: p.color, '--tkc': p.color }}
                onClick=${tokenTarget && p.id !== game.current ? function (e) { e.stopPropagation(); props.onToken(p.id); } : null}>
                ${p.id === game.current ? html`<span class="token-caret" style=${{ borderTopColor: p.color }}></span>` : null}
                ${avatarInner(p.avatar)}</div>`;
            });
          })}

          ${(props.floaters || []).map(function (fl) {
            return html`<div key=${fl.key} class=${'floater ' + fl.cls}
              style=${{ left: cCx(map, fl.x) + 'px', top: (cCy(map, fl.y) - 20 - fl.slot * 20) + 'px' }}>${fl.text}</div>`;
          })}

          ${facePlot ? html`<div class="facing-pop"
              style=${{ left: cCx(map, facePlot.x) + 'px', top: cTop(map, facePlot.y) + 'px',
                        transform: 'translate(-50%, calc(-100% - 8px)) scale(' + (1 / scale) + ')', transformOrigin: '50% 100%' }}
              onMouseDown=${function (e) { e.stopPropagation(); }}>
            <div class="fp-title">${E.fortDef(ui.typeId).sprite} ${E.fortDef(ui.typeId).name}</div>
            <div class="fp-sub">choose a facing</div>
            <div class="fp-grid">
              <span></span>
              <button class=${'fp-arrow' + (ui.facing === 'N' ? ' sel' : '')} title="North" onClick=${function () { props.onFacing('N'); }}>${D.FACINGS.N.arrow}</button>
              <span></span>
              <button class=${'fp-arrow' + (ui.facing === 'W' ? ' sel' : '')} title="West" onClick=${function () { props.onFacing('W'); }}>${D.FACINGS.W.arrow}</button>
              <span class="fp-center">${E.fortDef(ui.typeId).sprite}</span>
              <button class=${'fp-arrow' + (ui.facing === 'E' ? ' sel' : '')} title="East" onClick=${function () { props.onFacing('E'); }}>${D.FACINGS.E.arrow}</button>
              <span></span>
              <button class=${'fp-arrow' + (ui.facing === 'S' ? ' sel' : '')} title="South" onClick=${function () { props.onFacing('S'); }}>${D.FACINGS.S.arrow}</button>
              <span></span>
            </div>
            <div class="fp-actions">
              <button class="btn-primary" onClick=${props.onConfirmBuild}>🌱 Plant</button>
              <button class="btn-ghost" onClick=${props.onCancel}>Cancel</button>
            </div>
          </div>` : null}
        </div>

        <div class="board-hint">🖐 drag · 🔍 zoom · ⌨ R roll · Enter move/end · Esc cancel · Space skip${canPlace ? ' · click a plot' : ''}${cellTarget ? ' · click any cell' : ''}${fortTarget ? ' · click an enemy fortress' : ''}${shovelTarget ? ' · click one of YOUR plants to dig up' : ''}${tokenTarget ? ' · click an opponent' : ''}${game.phase === 'fork' ? ' · pick a glowing fork' : ''}</div>
      </div>`;
  }

  // Sun a player will collect at the START of their next turn: the passive baseline plus
  // every income plant they own. Mirrors runUpkeep's income step — disable ticks down first,
  // so a plant with one round of jam left (disabledTurns <= 1) still pays next upkeep.
  function nextIncome(game, p) {
    var v = game.config.passiveIncome || 0;
    game.fortresses.forEach(function (f) {
      if (f.owner !== p.id) return;
      var def = E.fortDef(f.type);
      if (def.income && f.disabledTurns <= 1) v += def.income;
    });
    return v;
  }

  function tileIcon(t, kind) {
    if (t.kind === 'start') return '🏁';
    if (t.kind === 'checkpoint') return '⛳';
    for (var i = 0; i < D.TILE_KINDS.length; i++) if (D.TILE_KINDS[i].kind === kind) return D.TILE_KINDS[i].icon;
    return '';
  }

  // ===================================================================
  //  SIDEBAR PIECES
  // ===================================================================
  function PlayerCard(props) {
    var p = props.p, target = props.targetable, inc = props.income;
    return html`<div class=${'pcard' + (props.active ? ' active' : '') + (target ? ' targetable' : '')} style=${{ '--pc': p.color }}
        onClick=${target ? function () { props.onTarget(p.id); } : null}>
      <div class="pcard-head">
        <span class="avatar-wrap">
          <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span>
          ${p.kind === 'ai' ? html`<span class=${'ai-dot ' + (p.aiLevel === 'hard' ? 'hard' : 'easy')} title=${'Computer player — ' + (p.aiLevel === 'hard' ? 'Hard' : 'Easy')}>🤖</span>` : null}
        </span>
        <span class="pname">${p.name}</span>
        <span class="laps" title=${'Laps completed — first to ' + props.targetLaps + ' wins'}>🏁 ${p.laps}/${props.targetLaps}</span>
      </div>
      <div class="hpbar"><div class="hpfill" style=${{ width: Math.max(0, p.hp / p.maxHp * 100) + '%' }}></div><span class="hptext">${p.hp}/${p.maxHp} HP</span></div>
      <div class="pcard-stats">
        <span class="gold-badge">☀️ ${p.gold}</span>
        ${inc > 0 ? html`<span class="income-badge" title="Sun collected at the start of the next turn — base income plus every income plant">+${inc}</span>` : null}
        ${p.rerolls > 0 ? html`<span class="reroll-badge">🍀 ${p.rerolls}</span>` : null}
      </div>
      ${(p.effects.length || p.aegisActive) ? html`<div class="effects">
        ${p.aegisActive ? html`<span class="eff good" title="Aegis — immune to all effects until this player's next move ends">🪬 Aegis</span>` : null}
        ${p.effects.map(function (e, i) {
          var m = D.EFFECTS[e.effect];
          // detour is measured in FORKS (power), everything else in turns
          var n = m.forkBased ? (e.power || 1) : e.turns;
          var unit = m.forkBased ? (n === 1 ? 'next fork' : n + ' forks') : (n + (n === 1 ? ' turn' : ' turns'));
          return html`<span key=${i} class=${'eff ' + (m.good ? 'good' : 'bad')} title=${m.name + ' — ' + m.desc + ' (' + unit + ' left)'}>${m.icon}${n > 1 ? n : ''}</span>`;
        })}
      </div>` : null}
    </div>`;
  }

  // Items tab — merges the owned inventory (use) and the item shop (buy) so all
  // item interaction lives in one place.
  function ItemsPanel(props) {
    var game = props.game, ui = props.ui, cfg = game.config, p = game.players[game.current];
    var slotSpent = p.usedItemThisTurn;   // the one unspammable use for this turn
    var owned = D.SUPPORT_ITEMS.filter(function (it) { return (p.items[it.id] || 0) > 0; });
    var targeting = ui.mode && ui.mode.indexOf('item-') === 0;
    return html`<div class="items-panel">
      <div class="ip-sec">
        <div class="ip-head"><span>Your items <span class="panel-hint">hover for details</span></span>${slotSpent ? html`<span class="ib-used">1-per-turn item used</span>` : null}</div>
        ${owned.length === 0 ? html`<div class="note small">No items yet — buy below, or find them on 🎁 / 🛒 tiles.</div>` : html`<div class="item-list">
          ${owned.map(function (it) {
            var n = p.items[it.id] || 0;
            var active = (ui.itemId === it.id);
            var spammable = E.isSpammable(it, cfg);
            // blocked if this turn's single unspammable use is spent (spammables never are),
            // or if it is a pre-roll item and we are past the roll
            var blocked = (slotSpent && !spammable) || (it.preRollOnly && game.phase !== 'roll');
            var info = { sprite: it.icon, name: it.name, cost: null, tags: itemTags(it), desc: it.desc, odds: itemOdds(it) };
            return html`<button key=${it.id} class=${'item-btn' + (active ? ' sel' : '') + (blocked ? ' disabled' : '')}
              onMouseEnter=${function (e) { props.onInfo(info, e); }} onMouseLeave=${props.onInfoLeave}
              onClick=${blocked ? null : function () { props.onUseItem(it); }}>
              <span class="ib-icon">${it.icon}</span><span class="ib-name">${it.name}</span><span class="ib-count">×${n}</span>
            </button>`;
          })}
        </div>`}
        ${targeting ? html`<div class="note small">Choose a target on the board. <button class="btn-ghost small" onClick=${props.onCancel}>Cancel</button></div>` : null}
      </div>
      <div class="ip-sec ip-shop">
        ${!p.shopOwned ? html`<button class=${'btn-ghost shop-buy' + (p.gold >= cfg.shopUnlockCost ? '' : ' disabled')} disabled=${p.gold < cfg.shopUnlockCost} onClick=${props.onBuy}>
            🛍️ Unlock Item Shop — ☀️ ${cfg.shopUnlockCost}
          </button>
          <div class="note small">Buy support items on demand at listed prices.</div>`
        : html`<div class="ip-head">🛍️ Buy <span class="panel-hint">stock refills over your rounds</span></div>
          <div class="shop-list">
            ${D.SUPPORT_ITEMS.map(function (it) {
              var stock = E.shopStockOf(p, it.id), restockIn = E.shopRestockIn(p, it.id);
              var afford = p.gold >= it.cost, inStock = stock > 0;
              var blocked = !afford || !inStock;
              var info = { sprite: it.icon, name: it.name, cost: it.cost, tags: itemTags(it), desc: it.desc, odds: itemOdds(it) };
              return html`<button key=${it.id} class=${'shop-item' + (blocked ? ' disabled' : '')} disabled=${blocked}
                onMouseEnter=${function (e) { props.onInfo(info, e); }} onMouseLeave=${props.onInfoLeave}
                onClick=${blocked ? null : function () { props.onBuyItem(it.id); }}>
                <span class="ib-icon">${it.icon}</span>
                <span class="ib-name">${it.name}</span>
                <span class="shop-right">
                  <span class="shop-price">☀️ ${it.cost}</span>
                  <span class=${'shop-stock' + (inStock ? '' : ' out')}>${inStock ? stock + '/' + it.stockMax : 'restock ' + restockIn}</span>
                </span>
              </button>`;
            })}
          </div>`}
      </div>
    </div>`;
  }

  function BuildPanel(props) {
    var game = props.game, ui = props.ui, p = game.players[game.current];
    var buildlocked = E.hasEffect(p, 'buildlock');
    return html`<div class="build-panel">
      <h3>Build a fortress <span class="panel-hint">hover for details</span></h3>
      ${buildlocked ? html`<div class="note warn">Frost blocks building this turn.</div>` : null}
      <div class="fort-list">
        ${D.FORTRESSES.map(function (def) {
          var disc = E.hasEffect(p, 'discount');
          var cost = E.fortressCost(game, p.id, def.id);
          var rl = E.rechargeLeft(p, def.id);
          var afford = p.gold >= cost;
          var blocked = !afford || buildlocked || rl > 0;
          var sel = ui.typeId === def.id && (ui.mode === 'placing' || ui.mode === 'facing');
          var info = { sprite: def.sprite, name: def.name, cost: cost, tags: fortTags(def), desc: def.desc };
          return html`<button key=${def.id} class=${'fort-btn' + (sel ? ' sel' : '') + (blocked ? ' disabled' : '')}
            onClick=${blocked ? null : function () { props.onPickType(def.id); }}
            onMouseEnter=${function (e) { props.onInfo(info, e); }} onMouseLeave=${props.onInfoLeave}>
            <span class="fb-sprite">${def.sprite}</span>
            <span class="fb-main"><span class="fb-name">${def.name}</span></span>
            <span class="fb-right">
              <span class=${'fb-cost' + (disc ? ' disc' : '') + (def.costPerOwned ? ' scaled' : '')}>☀️ ${cost}</span>
              ${rl > 0 ? html`<span class="fb-recharge" title="Recharging">🔁 ${rl}</span>` : null}
            </span>
          </button>`;
        })}
      </div>
      ${ui.mode === 'placing' ? html`<div class="note">Click a highlighted plot on the board${E.fortDef(ui.typeId).directional ? ', then pick a facing' : ''}. <button class="btn-ghost small" onClick=${props.onCancel}>Cancel</button></div>` : null}
      ${ui.mode === 'facing' ? html`<div class="note">Pick a facing on the board popover. <button class="btn-ghost small" onClick=${props.onCancel}>Cancel</button></div>` : null}
    </div>`;
  }

  function ShovelPanel(props) {
    var game = props.game, ui = props.ui, cfg = game.config, p = game.players[game.current];
    var owned = p.shovelOwned;
    var lvl = p.shovelLevel || 0, maxLvl = E.SHOVEL_MAX_LEVEL;
    var refundPct = Math.round(E.shovelRefundPct(game, p) * 100);
    var maxPct = Math.round(maxLvl * E.SHOVEL_REFUND_PER_LEVEL * 100);
    var ownPlants = game.fortresses.filter(function (f) { return f.owner === game.current; }).length;
    if (!owned) {
      var afford = p.gold >= cfg.shovelCost;
      return html`<div class="shovel-box">
        <button class=${'btn-ghost shovel-buy' + (afford ? '' : ' disabled')} disabled=${!afford} onClick=${props.onBuy}>
          🪏 Buy Shovel — ☀️ ${cfg.shovelCost}
        </button>
        <div class="note small">Dig up your own plants for a partial refund. Upgrade it to refund up to ${maxPct}%.</div>
      </div>`;
    }
    var upCost = lvl < maxLvl ? E.shovelUpgradeCost(game, lvl) : 0;
    var canUp = lvl < maxLvl && p.gold >= upCost;
    return html`<div class="shovel-box">
      <div class="shovel-head">🪏 Shovel <span class="shovel-lv">Lv ${lvl}/${maxLvl}</span> <span class="shovel-ref">refund ${refundPct}%</span></div>
      <div class="shovel-actions">
        <button class=${'btn-ghost small' + (ownPlants && ui.mode !== 'shovel' ? '' : ' disabled')} disabled=${!ownPlants} onClick=${ui.mode === 'shovel' ? props.onCancel : props.onDig}>
          ${ui.mode === 'shovel' ? 'Cancel' : '🪏 Dig up (' + refundPct + '%)'}
        </button>
        ${lvl < maxLvl ? html`<button class=${'btn-ghost small' + (canUp ? '' : ' disabled')} disabled=${!canUp} onClick=${props.onUpgrade}>
          ⬆ Upgrade — ☀️ ${upCost}
        </button>` : html`<span class="note small">Max level — ${maxPct}% refund.</span>`}
      </div>
    </div>`;
  }

  function LogPanel(props) {
    var ref = useRef(null);
    useEffect(function () { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [props.log.length]);
    return html`<div class="log" ref=${ref}>${props.log.slice(-70).map(function (l, i) { return html`<div key=${i} class=${'logline lk-' + l.kind}>${l.text}</div>`; })}</div>`;
  }

  // ===================================================================
  //  EVENT REVEAL (slot-style roll for gift / hazard / shop tiles)
  // ===================================================================
  var REEL = {
    gift: ['🎁', '☀️', '🍀', '🛡️', '💨', '🍓', '🌀', '🎯'],
    debuff: ['☣️', '☠️', '🐌', '🕸️', '💣', '💔', '🌫️', '⛔'],
    mixed: ['🎭', '🎁', '☣️', '☀️', '☠️', '🍀', '🐌'],
    shop: ['🛒', '💊', '🍓', '🌀', '💣', '🚀'],
    meta: ['🌐', '🌾', '📦', '☄️', '🍀', '💸', '🛡️', '🥶']
  };
  var KIND_ICON = { gift: '🎁', debuff: '☣️', mixed: '🎭', shop: '🛒', meta: '🌐' };
  var KIND_LABEL = { gift: 'Gift!', debuff: 'Hazard!', mixed: 'Mixed tile!', shop: 'Shop!', meta: 'Meta Event!' };

  function EventReveal(props) {
    var ev = props.event;
    var pool = REEL[ev.kind] || REEL.gift;
    var _spin = useState(true); var spinning = _spin[0], setSpinning = _spin[1];
    var _sym = useState(pool[0]); var sym = _sym[0], setSym = _sym[1];
    useEffect(function () {
      setSpinning(true);
      var i = 0;
      var iv = setInterval(function () { i++; setSym(pool[i % pool.length]); }, 80);
      var done = setTimeout(function () { clearInterval(iv); setSpinning(false); }, 950);
      return function () { clearInterval(iv); clearTimeout(done); };
    }, [ev.key]);
    var owner = props.players[ev.playerId];
    return html`<div class=${'reveal ' + ev.kind}>
      <div class="reveal-who" style=${{ color: owner ? owner.color : '#333' }}>${owner ? html`<span class="reveal-av">${avatarInner(owner.avatar)}</span> ${owner.name}` : ''}</div>
      <div class=${'reveal-reel' + (spinning ? ' spin' : ' land')}>${spinning ? sym : (KIND_ICON[ev.kind] || '🎁')}</div>
      ${!spinning ? html`<div class="reveal-title">${KIND_LABEL[ev.kind] || ''}</div>
        <div class="reveal-lines">
          ${ev.lines.map(function (l, i) { return html`<div key=${i} class=${'reveal-line ' + (l.good ? 'good' : 'bad')}>${(l.icon || (l.good ? '🎁 ' : '☣️ ')) + l.text}</div>`; })}
        </div>` : html`<div class="reveal-title dim">Rolling…</div>`}
    </div>`;
  }

  // ===================================================================
  //  HOVER INFO CARD + CONFIRM DIALOG
  // ===================================================================
  // Floating detail card shown while hovering a build/item button. Rendered at
  // the Game root (position: fixed) so it escapes the sidebar's overflow.
  function InfoCard(props) {
    var f = props.info;
    var W = 220, vh = window.innerHeight;
    // sit just to the LEFT of the button; if there's no room, flip to its right.
    var left = f.anchorLeft - W - 10;
    if (left < 8) left = f.anchorRight + 10;
    var top = Math.max(8, Math.min(f.anchorTop, vh - 170));
    return html`<div class="infocard" style=${{ left: left + 'px', top: top + 'px', width: W + 'px' }}>
      <div class="ic-head">
        <span class="ic-sprite">${f.sprite}</span>
        <span class="ic-name">${f.name}</span>
        ${f.cost != null ? html`<span class="ic-cost">☀️ ${f.cost}</span>` : null}
      </div>
      ${f.tags && f.tags.length ? html`<div class="ic-tags">${f.tags.map(function (t, i) { return html`<span class="tag" key=${i}>${t}</span>`; })}</div>` : null}
      <div class="ic-desc">${f.desc}</div>
      ${f.odds ? html`<div class="ic-odds">
        ${f.odds.map(function (o) {
          return html`<div class="odds-row" key=${o.id}>
            <span class="odds-name">${o.icon} ${o.name}</span>
            <span class="odds-pct">${o.pct}%</span>
          </div>`;
        })}
      </div>` : null}
    </div>`;
  }

  // Doubles as a chooser: with `choices` it lists them and passes the picked key to run().
  function ConfirmDialog(props) {
    var c = props.confirm;
    return html`<div class="overlay confirm-overlay" onClick=${props.onCancel}>
      <div class="confirm-card" onClick=${function (e) { e.stopPropagation(); }}>
        <div class="confirm-icon">${c.icon || '❓'}</div>
        <div class="confirm-text">${c.text}</div>
        ${c.choices ? html`<div class="confirm-choices">
          ${c.choices.map(function (ch) {
            return html`<button key=${ch.key} class="choice-row" onClick=${function () { props.onPick(ch.key); }}>
              <span class="choice-icon">${ch.icon}</span>
              <span class="choice-body">
                <span class="choice-label">${ch.label}</span>
                ${ch.sub ? html`<span class="choice-sub">${ch.sub}</span>` : null}
              </span>
            </button>`;
          })}
        </div>` : null}
        <div class="confirm-actions">
          ${c.choices ? null : html`<button class="btn-primary" onClick=${props.onYes}>${c.yes || 'Confirm'}</button>`}
          <button class="btn-ghost" onClick=${props.onCancel}>Cancel</button>
        </div>
      </div>
    </div>`;
  }

  // ===================================================================
  //  GAME
  // ===================================================================
  function Game(props) {
    var _g = useState(props.initial); var game = _g[0], setGame = _g[1];
    var _ui = useState({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null });
    var ui = _ui[0], setUi = _ui[1];
    var _tab = useState('build'); var tab = _tab[0], setTab = _tab[1];
    var _rolling = useState(false); var rolling = _rolling[0], setRolling = _rolling[1];
    var _face = useState(1); var face = _face[0], setFace = _face[1];
    var _toast = useState(null); var toast = _toast[0], setToast = _toast[1];
    var _book = useState(false); var book = _book[0], setBook = _book[1];
    var _reveal = useState(null); var reveal = _reveal[0], setReveal = _reveal[1];
    var _confirm = useState(null); var confirm = _confirm[0], setConfirm = _confirm[1];
    var _hover = useState(null); var hover = _hover[0], setHover = _hover[1];
    var _floaters = useState([]); var floaters = _floaters[0], setFloaters = _floaters[1];
    var toastKey = useRef(0);
    var revealKey = useRef(0);
    var statsRef = useRef(null);
    var flKey = useRef(0);
    var aiActs = useRef(0);    // actions the AI has taken this turn
    var aiTurn = useRef(-1);   // which turn that budget belongs to
    var STEP_DELAY = 360;
    var resetUi = function () { setUi({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); };
    // switching tabs cancels any in-progress board selection (placing / targeting / etc.)
    var selectTab = function (t) { resetUi(); setTab(t); };

    // confirmation gate for irreversible actions (build / use item / fire / end turn).
    // When the player has turned confirmations off, run the action immediately.
    function askConfirm(opts) {
      // never gate a computer player behind a dialog it can't click
      if (game.players[game.current].kind === 'ai') { opts.run(); return; }
      if (game.config && game.config.confirmActions === false) { opts.run(); return; }
      setConfirm(opts);
    }
    function confirmYes() { var run = confirm && confirm.run; setConfirm(null); if (run) run(); }
    function confirmNo() { setConfirm(null); }
    function confirmPick(key) { var run = confirm && confirm.run; setConfirm(null); if (run) run(key); }
    // A chooser is INPUT, not a confirmation, so it ignores the "skip confirmations"
    // setting — there is no sane default to skip to. AI seats never reach it; they pass
    // their own choice straight to the engine.
    function askChoice(opts) { setConfirm(opts); }

    // hover detail card — anchored to the hovered button (to its LEFT, over the
    // board) so it never overlaps or reflows the sidebar and steals its own hover.
    function onInfo(info, e) {
      var r = e.currentTarget.getBoundingClientRect();
      setHover(Object.assign({}, info, { anchorLeft: r.left, anchorRight: r.right, anchorTop: r.top }));
    }
    function onInfoLeave() { setHover(null); }

    // event toast from newest notable log line
    useEffect(function () {
      if (!game.log.length) return;
      var entry = game.log[game.log.length - 1];
      // tile gift/hazard results get the reveal animation instead of a toast
      var notable = { hit: 1, reset: 1, boom: 1, lap: 1, shield: 1 };
      if (notable[entry.kind] && entry.seq !== toastKey.current) {
        toastKey.current = entry.seq;
        setToast({ text: entry.text, kind: entry.kind, key: entry.seq });
      }
    }, [game.logSeq]);
    useEffect(function () { if (!toast) return; var t = setTimeout(function () { setToast(null); }, 1900); return function () { clearTimeout(t); }; }, [toast]);

    // walk one tile at a time so the move is watchable
    useEffect(function () {
      if (game.phase !== 'move') return;
      var t = setTimeout(function () { setGame(E.advanceMove(game, null)); }, STEP_DELAY);
      return function () { clearTimeout(t); };
    }, [game]);

    // gift/hazard/shop reveal animation when landing on a special tile
    useEffect(function () {
      if (game.lastEvent && game.lastEvent.key !== revealKey.current) {
        revealKey.current = game.lastEvent.key;
        setReveal(game.lastEvent);
      }
    }, [game.lastEvent ? game.lastEvent.key : 0]);
    useEffect(function () { if (!reveal) return; var t = setTimeout(function () { setReveal(null); }, 2400); return function () { clearTimeout(t); }; }, [reveal]);

    // No reroll to decide? Skip the "Move" button — auto-commit shortly after the
    // dice settles (brief pause so the player still sees the number).
    useEffect(function () {
      if (game.phase === 'rolled' && !rolling && game.winner === null &&
          (game.players[game.current].rerolls <= 0 || game.chosenRoll)) {
        var t = setTimeout(function () { setGame(E.commitMove(game)); }, 550);
        return function () { clearTimeout(t); };
      }
    }, [game, rolling]);

    // ---- computer players -------------------------------------------------------
    // Drives an AI seat one action at a time through the SAME engine calls a human's
    // clicks use, paced by AI_DELAY so the turn is watchable. Waits out animations and
    // dialogs; the 'move' phase is walked by the step effect above.
    useEffect(function () {
      if (game.winner !== null) return;
      var p = game.players[game.current];
      if (!AI || p.kind !== 'ai') return;
      if (rolling || confirm || reveal) return;
      if (game.phase === 'move') return;
      if (game.phase === 'rolled' && (p.rerolls <= 0 || game.chosenRoll)) return; // auto-commit effect has it
      if (aiTurn.current !== game.turn) { aiTurn.current = game.turn; aiActs.current = 0; resetUi(); }
      var t = setTimeout(function () {
        if (aiActs.current >= AI_MAX_ACTIONS) { setGame(E.endTurn(game)); return; }
        aiActs.current += 1;
        var act = AI.decide(game);
        if (act.type === 'roll') { doRoll(); return; }      // keep the dice animation
        var next = AI.apply(game, act);
        // engine rejected the action -> end the turn rather than retry it forever
        if (next === game && act.type !== 'endTurn') next = E.endTurn(game);
        setGame(next);
      }, AI_DELAY);
      return function () { clearTimeout(t); };
    }, [game, rolling, confirm, reveal]);

    // Floating combat/economy numbers: diff each player's hp & gold between states
    // and spawn a rising number over their token. (A death-reset jumps HP back to
    // full — we skip that so it doesn't read as a huge heal.)
    useEffect(function () {
      var prev = statsRef.current;
      statsRef.current = { players: game.players.map(function (pl) { return { hp: pl.hp, gold: pl.gold }; }), logSeq: game.logSeq };
      if (!prev) return;
      var idx = tileIndex(game.map), spawned = [];
      game.players.forEach(function (pl) {
        var pp = prev.players[pl.id]; if (!pp) return;
        var t = idx[pl.tile]; if (!t) return;
        var dhp = pl.hp - pp.hp, dgold = pl.gold - pp.gold;
        var wasReset = game.log.some(function (l) { return l.seq > prev.logSeq && l.kind === 'reset' && l.text.indexOf(pl.name) === 0; });
        if (dhp !== 0 && !(dhp > 0 && wasReset)) spawned.push({ key: ++flKey.current, x: t.x, y: t.y, slot: 0, cls: dhp > 0 ? 'heal' : 'dmg', text: (dhp > 0 ? '+' : '−') + Math.abs(dhp) });
        if (dgold !== 0) spawned.push({ key: ++flKey.current, x: t.x, y: t.y, slot: 1, cls: dgold > 0 ? 'goldup' : 'golddn', text: (dgold > 0 ? '+' : '−') + Math.abs(dgold) + '☀️' });
      });
      if (!spawned.length) return;
      setFloaters(function (f) { return f.concat(spawned); });
      var keys = spawned.map(function (s) { return s.key; });
      var to = setTimeout(function () { setFloaters(function (f) { return f.filter(function (x) { return keys.indexOf(x.key) === -1; }); }); }, 1100);
      return function () { clearTimeout(to); };
    }, [game]);

    var p = game.players[game.current];
    var readySnipers = game.fortresses.filter(function (f) { return f.owner === game.current && E.fortDef(f.type).global && f.cooldownLeft === 0 && f.disabledTurns === 0; });
    var noSniper = E.hasEffect(p, 'nosniper');
    var itemMode = ui.mode && ui.mode.indexOf('item-') === 0;

    function doRoll() {
      if (rolling) return;
      var next = E.rollDice(game);
      setRolling(true);
      var spins = 0;
      var iv = setInterval(function () {
        setFace(1 + Math.floor(Math.random() * 6)); spins++;
        if (spins > 9) { clearInterval(iv); setRolling(false); setFace(next.dice); setGame(next); }
      }, 65);
    }
    function doReroll() { setGame(E.useReroll(game)); }
    function doMove() { resetUi(); setGame(E.commitMove(game)); }
    function onForkClick(tid) { setGame(E.advanceMove(game, tid)); }

    function onPickType(typeId) { setUi({ mode: 'placing', typeId: typeId, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); }
    function onPlotClick(plotId) {
      var def = E.fortDef(ui.typeId);
      if (def.directional) { setUi(Object.assign({}, ui, { mode: 'facing', plotId: plotId })); return; }
      var typeId = ui.typeId, cost = E.fortressCost(game, p.id, typeId);
      askConfirm({ icon: def.sprite, yes: 'Plant it', text: 'Plant ' + def.name + ' here for ☀️ ' + cost + '?',
        run: function () { setGame(E.buildFortress(game, plotId, typeId, 'N')); resetUi(); } });
    }
    function onFacing(fk) { setUi(Object.assign({}, ui, { facing: fk })); }
    function onConfirmBuild() {
      var def = E.fortDef(ui.typeId), cost = E.fortressCost(game, p.id, ui.typeId);
      var plotId = ui.plotId, typeId = ui.typeId, facing = ui.facing;
      askConfirm({ icon: def.sprite, yes: 'Plant it', text: 'Plant ' + def.name + ' facing ' + D.FACINGS[facing].label + ' for ☀️ ' + cost + '?',
        run: function () { setGame(E.buildFortress(game, plotId, typeId, facing)); resetUi(); } });
    }

    function startSnipe(fid) { setUi({ mode: 'sniper', typeId: null, plotId: null, facing: 'N', sniperFortId: fid, itemId: null }); }

    function onUseItem(it) {
      // spammable items are always usable; unspammable ones only if the slot is unspent
      if (p.usedItemThisTurn && !E.isSpammable(it, game.config)) return;
      if (it.preRollOnly && game.phase !== 'roll') {
        toastKey.current -= 1;
        setToast({ text: it.name + ' can only be used before you roll.', kind: 'info', key: toastKey.current });
        return;
      }
      if (it.target === 'steps') {                  // Calculated Gamble: name your move
        var lo = it.minSteps || 1, hi = it.maxSteps || 6, opts = [];
        for (var n = lo; n <= hi; n++) opts.push(n);
        askChoice({
          icon: it.icon, text: 'Name your next move — this replaces your roll.',
          choices: opts.map(function (v) {
            return { key: v, icon: '🎲', label: 'Move ' + v, sub: 'step' + (v > 1 ? 's' : '') + ' forward' };
          }),
          run: function (steps) { setGame(E.useItem(game, it.id, { steps: steps })); resetUi(); }
        });
        return;
      }
      if (it.target === 'effect') {                 // Antidote: pick which affliction to cure
        var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
        if (!bad.length) {
          toastKey.current -= 1;
          setToast({ text: 'Nothing to cure — you have no negative effects.', kind: 'info', key: toastKey.current });
          return;
        }
        askChoice({
          icon: it.icon, text: 'Cure which effect? Only the one you pick is removed.',
          choices: bad.map(function (e) {
            var d = D.EFFECTS[e.effect];
            return { key: e.effect, icon: d.icon, label: d.name,
              sub: d.desc + ' · ' + e.turns + ' turn' + (e.turns > 1 ? 's' : '') + ' left' };
          }),
          run: function (effect) { setGame(E.useItem(game, it.id, { effect: effect })); resetUi(); }
        });
        return;
      }
      if (it.target === 'none') {
        askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + '?',
          run: function () { setGame(E.useItem(game, it.id, null)); resetUi(); } });
        return;
      }
      var mode = it.target === 'player' ? 'item-player' : it.target === 'fortress' ? 'item-fortress' : 'item-cell';
      setUi({ mode: mode, typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: it.id });
    }
    function onToken(pid) {
      var target = game.players[pid];
      if (ui.mode === 'sniper') {
        var fid = ui.sniperFortId, fname = E.fortDef(game.fortresses.filter(function (f) { return f.id === fid; })[0].type).name;
        askConfirm({ icon: '🏹', yes: 'Fire', text: 'Fire ' + fname + ' at ' + target.name + '?',
          run: function () { setGame(E.fireSniper(game, fid, pid)); resetUi(); } });
      } else if (ui.mode === 'item-player') {
        var it = E.itemDef(ui.itemId);
        askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on ' + target.name + '?',
          run: function () { setGame(E.useItem(game, it.id, { playerId: pid })); resetUi(); } });
      }
    }
    function onFortress(fid) {
      if (ui.mode !== 'item-fortress') return;
      var it = E.itemDef(ui.itemId), f = game.fortresses.filter(function (x) { return x.id === fid; })[0];
      var label = f ? (game.players[f.owner].name + "'s " + E.fortDef(f.type).name) : 'that fortress';
      askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on ' + label + '?',
        run: function () { setGame(E.useItem(game, it.id, { fortressId: fid })); resetUi(); } });
    }
    function onCell(x, y) {
      if (ui.mode !== 'item-cell') return;
      var it = E.itemDef(ui.itemId);
      askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on this cell?',
        run: function () { setGame(E.useItem(game, it.id, { x: x, y: y })); resetUi(); } });
    }
    function onShovel(fid) { if (ui.mode === 'shovel') { setGame(E.shovelFortress(game, fid)); resetUi(); } }
    function buyShovel() { setGame(E.buyShovel(game)); }
    function upgradeShovel() { setGame(E.upgradeShovel(game)); }
    function buyShop() { setGame(E.buyShop(game)); }
    function buyItem(itemId) {
      var it = E.itemDef(itemId);
      askConfirm({ icon: it.icon, yes: 'Buy', text: 'Buy ' + it.name + ' for ☀️ ' + it.cost + '?',
        run: function () { setGame(E.buyItem(game, itemId)); } });
    }
    function startDig() { setUi({ mode: 'shovel', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); }

    function endTurn() {
      askConfirm({ icon: '↵', yes: 'End turn', text: 'End ' + p.name + "'s turn?",
        run: function () { resetUi(); setGame(E.endTurn(game)); } });
    }

    var phase = game.phase;
    var myTurnActive = phase === 'roll' || phase === 'rolled' || phase === 'action';

    // keyboard shortcuts: R roll · Enter move/end · Esc cancel/close · Space skip a step
    useEffect(function () {
      function onKey(e) {
        var tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (confirm) { if (e.key === 'Enter') { e.preventDefault(); confirmYes(); } else if (e.key === 'Escape') { e.preventDefault(); confirmNo(); } return; }
        if (book) { if (e.key === 'Escape') setBook(false); return; }
        if (game.winner !== null) return;
        if (e.key === 'Escape') { if (ui.mode !== 'idle') { e.preventDefault(); resetUi(); } return; }
        if (e.key === ' ' || e.key === 'Spacebar') { if (phase === 'move') { e.preventDefault(); setGame(E.advanceMove(game, null)); } return; }
        if (e.key === 'Enter') {
          if (phase === 'action') { e.preventDefault(); endTurn(); }
          else if (phase === 'rolled' && p.rerolls > 0) { e.preventDefault(); doMove(); }
          return;
        }
        if ((e.key === 'r' || e.key === 'R') && phase === 'roll' && !rolling) { e.preventDefault(); doRoll(); }
      }
      window.addEventListener('keydown', onKey);
      return function () { window.removeEventListener('keydown', onKey); };
    }, [game, ui, confirm, book, rolling, phase]);

    // ---- action-phase tab model (Build / Items / Shovel / Snipe) ----
    var ownedGlobals = game.fortresses.filter(function (f) { return f.owner === game.current && E.fortDef(f.type).global; });
    var buildlocked = E.hasEffect(p, 'buildlock');
    var buildDot = !buildlocked && D.FORTRESSES.some(function (def) { return p.gold >= E.fortressCost(game, p.id, def.id) && E.rechargeLeft(p, def.id) === 0; });
    var ownedItemCount = D.SUPPORT_ITEMS.reduce(function (a, it) { return a + (p.items[it.id] || 0); }, 0);
    var itemsDot = (!p.usedItemThisTurn && ownedItemCount > 0) ||
      (p.shopOwned ? D.SUPPORT_ITEMS.some(function (it) { return p.gold >= it.cost && E.shopStockOf(p, it.id) > 0; }) : p.gold >= game.config.shopUnlockCost);
    var ownPlants = game.fortresses.filter(function (f) { return f.owner === game.current; }).length;
    var shovelDot = p.shovelOwned
      ? (ownPlants > 0 || (p.shovelLevel < E.SHOVEL_MAX_LEVEL && p.gold >= E.shovelUpgradeCost(game, p.shovelLevel)))
      : p.gold >= game.config.shovelCost;
    var snipeDot = readySnipers.length > 0 && !noSniper;
    var tabDefs = [];
    if (phase === 'action') tabDefs.push({ id: 'build', icon: '🔨', label: 'Build', dot: buildDot });
    tabDefs.push({ id: 'items', icon: '🎒', label: 'Items', dot: itemsDot });
    if (phase === 'action') tabDefs.push({ id: 'shovel', icon: '🪏', label: 'Shovel', dot: shovelDot });
    if (phase === 'action' && ownedGlobals.length) tabDefs.push({ id: 'snipe', icon: '🏹', label: 'Snipe', dot: snipeDot });
    var visibleTabIds = tabDefs.map(function (t) { return t.id; });
    var activeTab = visibleTabIds.indexOf(tab) >= 0 ? tab : (visibleTabIds[0] || null);

    // primary bottom-bar action for the current phase
    var primaryAction = null;
    if (!rolling && phase === 'roll') primaryAction = html`<button class="btn-primary big" onClick=${doRoll}>🎲 Roll</button>`;
    else if (!rolling && phase === 'rolled' && p.rerolls > 0 && !game.chosenRoll) primaryAction = html`<div class="bar-roll">
        <button class="btn-primary" onClick=${doMove}>Move ${game.dice}</button>
        <button class="btn-ghost" onClick=${doReroll}>🍀 Reroll (${p.rerolls})</button>
      </div>`;
    else if (phase === 'action') primaryAction = html`<button class="btn-primary big" onClick=${endTurn}>End turn ↵</button>`;

    return html`
      <div class="game">
        <aside class="sidebar left">
          <div class="brand">🌱 Garden Gauntlet</div>
          <div class="turn-order">
            ${game.players.map(function (pl, i) {
              var isCur = i === game.current;
              return html`<div key=${pl.id} class=${'to-chip' + (isCur ? ' cur' : '')} style=${{ '--pc': pl.color }} title=${pl.name + (isCur ? ' — now playing' : '')}>
                <span class="to-av" style=${{ background: pl.color }}>${avatarInner(pl.avatar)}</span>
                ${isCur ? html`<span class="to-now">NOW</span>` : null}
              </div>`;
            })}
          </div>
          <div class="players">
            ${game.players.map(function (pl) {
              return html`<${PlayerCard} key=${pl.id} p=${pl} active=${pl.id === game.current}
                targetLaps=${game.targetLaps} income=${nextIncome(game, pl)}
                targetable=${(ui.mode === 'sniper' || ui.mode === 'item-player') && pl.id !== game.current} onTarget=${onToken} />`;
            })}
          </div>
          <button class="btn-ghost small" onClick=${function () { setBook(true); }}>📖 Almanac</button>
          <div class="goal">Goal: first to <strong>${game.targetLaps}</strong> laps · ${game.map.name}</div>
        </aside>

        <${Board} game=${game} ui=${ui} floaters=${floaters} onPlotClick=${onPlotClick} onForkClick=${onForkClick}
          onToken=${onToken} onFortress=${onFortress} onCell=${onCell} onShovel=${onShovel}
          onFacing=${onFacing} onConfirmBuild=${onConfirmBuild} onCancel=${resetUi} />

        <aside class="sidebar right">
          <div class="turn-banner" style=${{ '--pc': p.color }}>
            <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span>
            <strong><span class="tb-turn">${p.name}'s turn</span></strong>
            <span class="tb-gold">☀️ ${p.gold}</span>
          </div>

          ${(rolling || phase === 'rolled' || phase === 'fork') ? html`<div class="phase-top">
            ${rolling ? html`<div class="dice rolling">🎲 ${face}</div>` : null}
            ${!rolling && phase === 'rolled' ? html`<div class="rolled">
              <div class="dice">🎲 ${game.dice}</div>
              ${p.rerolls > 0 && !game.chosenRoll ? html`<span class="note small">Move, or spend a reroll.</span>`
                : html`<span class="auto-move-note">${game.chosenRoll ? 'Chosen move ' : 'Moving '}${game.dice}…</span>`}
            </div>` : null}
            ${phase === 'fork' ? html`<div class="note">Pick a glowing fork on the board.</div>` : null}
          </div>` : null}

          ${myTurnActive && tabDefs.length ? html`<div class="tabbar">
            ${tabDefs.map(function (t) {
              return html`<button key=${t.id} class=${'tab' + (t.id === activeTab ? ' sel' : '')} onClick=${function () { selectTab(t.id); }}>
                <span class="tab-icon">${t.icon}</span><span class="tab-label">${t.label}</span>${t.dot ? html`<span class="tab-dot"></span>` : null}
              </button>`;
            })}
          </div>` : null}

          ${myTurnActive ? html`<div class="tab-body">
            ${activeTab === 'build' ? html`<${BuildPanel} game=${game} ui=${ui} onPickType=${onPickType} onFacing=${onFacing} onConfirmBuild=${onConfirmBuild} onCancel=${resetUi}
              onInfo=${onInfo} onInfoLeave=${onInfoLeave} />` : null}
            ${activeTab === 'items' ? html`<${ItemsPanel} game=${game} ui=${ui} onUseItem=${onUseItem} onCancel=${resetUi}
              onBuy=${buyShop} onBuyItem=${buyItem} onInfo=${onInfo} onInfoLeave=${onInfoLeave} />` : null}
            ${activeTab === 'shovel' ? html`<${ShovelPanel} game=${game} ui=${ui} onBuy=${buyShovel} onUpgrade=${upgradeShovel} onDig=${startDig} onCancel=${resetUi} />` : null}
            ${activeTab === 'snipe' ? html`<div class="snipe-panel">
              ${noSniper ? html`<div class="note small">🌫️ Fog blocks your snipers this turn.</div>` : null}
              ${!noSniper && readySnipers.length ? html`<div class="snipe-box">${readySnipers.map(function (f) { return html`<button key=${f.id} class="btn-warn" onClick=${function () { startSnipe(f.id); }}>🏹 Fire ${E.fortDef(f.type).name}</button>`; })}</div>` : null}
              ${!noSniper && !readySnipers.length ? html`<div class="note small">Your snipers are recharging.</div>` : null}
              ${ui.mode === 'sniper' ? html`<div class="note small">Pick a target on the board. <button class="btn-ghost small" onClick=${resetUi}>Cancel</button></div>` : null}
            </div>` : null}
          </div>` : null}

          <${LogPanel} log=${game.log} />

          <div class="action-bar">
            ${primaryAction}
            <button class="btn-ghost small quit" onClick=${props.onQuit}>Quit to menu</button>
          </div>
        </aside>

        ${hover ? html`<${InfoCard} info=${hover} />` : null}
        ${confirm ? html`<${ConfirmDialog} confirm=${confirm} onYes=${confirmYes} onPick=${confirmPick} onCancel=${confirmNo} />` : null}
        ${toast ? html`<div key=${toast.key} class=${'toast lk-' + toast.kind}>${toast.text}</div>` : null}
        ${reveal ? html`<${EventReveal} key=${reveal.key} event=${reveal} players=${game.players} />` : null}
        ${book ? html`<${Book} onClose=${function () { setBook(false); }} />` : null}

        ${game.winner !== null ? html`<div class="overlay">
          <div class="win-card" style=${{ '--pc': game.players[game.winner].color }}>
            <div class="win-avatar">${avatarInner(game.players[game.winner].avatar)}</div>
            <h2>${game.players[game.winner].name} wins!</h2>
            <p>Completed ${game.targetLaps} laps of ${game.map.name}.</p>
            <button class="btn-primary big" onClick=${props.onQuit}>Play again</button>
          </div>
        </div>` : null}
      </div>`;
  }

  // ===================================================================
  //  APP
  // ===================================================================
  function App() {
    var _s = useState(null); var game = _s[0], setGame = _s[1];
    var _l = useState(false); var loaded = _l[0], setLoaded = _l[1];
    var _e = useState(null); var err = _e[0], setErr = _e[1];
    useEffect(function () {
      window.GGMaps.loadMaps().then(function () { setLoaded(true); })
        .catch(function (e) { setErr(String(e && e.message || e)); });
    }, []);
    function start(mapId, players, laps, overrides) { var g = E.createGame(mapId, players, laps, overrides); g = E.runUpkeep(g); setGame(g); }
    if (err) return html`<div class="setup"><h1 class="title">🌱 Garden Gauntlet</h1>
      <div class="note warn">Could not load maps: ${err}<br /><br />
      Map data lives in <strong>public/maps/*.json</strong> and is fetched over HTTP —
      start the server with <strong>npm start</strong> and open http://localhost:3000
      (opening index.html straight from disk blocks the fetch).</div></div>`;
    if (!loaded) return html`<div class="setup"><h1 class="title">🌱 Garden Gauntlet</h1><p class="subtitle">Loading maps…</p></div>`;
    if (!game) return html`<${Setup} onStart=${start} />`;
    return html`<${Game} initial=${game} onQuit=${function () { setGame(null); }} />`;
  }

  ReactDOM.createRoot(document.getElementById('root')).render(html`<${App} />`);
})();
