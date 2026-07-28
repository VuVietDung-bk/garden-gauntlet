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

  // The three game modes, as [id, label, one-line blurb]. Shared by the setup panel and the
  // How-to-Play guide so the Goal/Modes copy never drifts between them.
  var GAME_MODES = [
    ['race', '🏁 Race', 'Free-for-all — first to the lap goal wins.'],
    ['2v2', '🅰🅱 2v2', 'Two teams (seats 1+4 vs 2+3). First team home wins. Needs exactly 4 players.'],
    ['survival', '💀 Survival', 'No lap goal — lose all HP and you are out. Last one standing wins.']
  ];

  // editable-per-game CONFIG keys (tileSize/plotReach are build/render constants, excluded)
  var CFG_NUM_FIELDS = [
    { key: 'defaultTargetLaps', label: 'Laps to win', min: 1, max: 20, step: 1 },
    { key: 'maxHp', label: 'Max HP', min: 1, max: 9999, step: 1 },
    { key: 'startGold', label: 'Starting sun', min: 0, max: 999999, step: 10 },
    { key: 'passiveIncome', label: 'Passive sun / round', min: 0, max: 9999, step: 1 },
    { key: 'deathHpBonus', label: 'Max HP gain / death', min: 0, max: 9999, step: 10 },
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
    o.tileMix = D.CONFIG.tileMix || 'balanced';
    o.tileWeights = Object.assign({}, D.CONFIG.tileWeights || {});
    o.randomOrder = !!D.CONFIG.randomOrder;
    o.gameMode = D.CONFIG.gameMode || 'race';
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
  // "Ask to confirm actions" is a PER-PLAYER preference (not part of the shared game config),
  // so online each player picks their own; it lives in localStorage, read by every Game.
  function loadConfirmPref() { try { var v = window.localStorage.getItem('gg_confirm'); return v === null ? true : v === '1'; } catch (e) { return true; } }
  function saveConfirmPref(b) { try { window.localStorage.setItem('gg_confirm', b ? '1' : '0'); } catch (e) {} }
  // Whether the player has already seen the "How to Play" guide — it auto-opens once on the very
  // first visit, then only on demand from the ❓ buttons.
  function loadSeenGuide() { try { return window.localStorage.getItem('gg_seen_guide') === '1'; } catch (e) { return true; } }
  function saveSeenGuide() { try { window.localStorage.setItem('gg_seen_guide', '1'); } catch (e) {} }
  // Online session (room code + per-seat resume token) so a refresh or a dropped connection
  // can rejoin the same seat mid-game (§7). Cleared when the player deliberately leaves.
  function loadSession() { try { return JSON.parse(window.localStorage.getItem('gg_session') || 'null'); } catch (e) { return null; } }
  function saveSession(s) { try { window.localStorage.setItem('gg_session', JSON.stringify(s)); } catch (e) {} }
  function clearSession() { try { window.localStorage.removeItem('gg_session'); } catch (e) {} }
  // Account auth (§8): {accessToken, refreshToken, user} in localStorage. Guests simply have none.
  function loadAuth() { try { return JSON.parse(window.localStorage.getItem('gg_auth') || 'null'); } catch (e) { return null; } }
  function saveAuth(a) { try { window.localStorage.setItem('gg_auth', JSON.stringify(a)); } catch (e) {} }
  function clearAuth() { try { window.localStorage.removeItem('gg_auth'); } catch (e) {} }
  function updateAuthUser(user) { var a = loadAuth(); if (a) { a.user = user; saveAuth(a); } }
  // fetch wrapper that attaches the bearer token and transparently refreshes it once on 401.
  function api(method, path, body) {
    var a = loadAuth();
    function call(tok) {
      var h = { 'Content-Type': 'application/json' };
      if (tok) h.Authorization = 'Bearer ' + tok;
      return fetch(path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined });
    }
    return call(a && a.accessToken).then(function (res) {
      if (res.status !== 401 || !a || !a.refreshToken) return res;
      return fetch('/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: a.refreshToken }) })
        .then(function (rr) { return rr.ok ? rr.json() : null; })
        .then(function (j) {
          if (!j) { clearAuth(); return res; }
          a.accessToken = j.accessToken; saveAuth(a);
          return call(a.accessToken);
        });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) { return { status: res.status, json: json }; });
    });
  }

  // avatar may be an emoji (default) or an uploaded image data-URL
  function isImgAvatar(av) { return typeof av === 'string' && av.indexOf('data:') === 0; }
  function avatarInner(av) { return isImgAvatar(av) ? html`<img class="av-img" src=${av} alt="" />` : av; }
  // Read an uploaded image, crop to square and downscale to 64px -> a tiny JPEG data-URL (kept
  // small because it lives in game state / the account record). Calls cb(dataUrl).
  function cropImageFile(file, cb) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var size = 64, c = document.createElement('canvas'); c.width = size; c.height = size;
        var ctx = c.getContext('2d');
        var s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        cb(c.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }
  // A small palette of plant/creature emoji for picking an avatar without uploading.
  var AVATAR_EMOJI = ['🌱', '🌻', '🌵', '🍓', '🫐', '🥦', '🌶️', '🍄', '🌸', '🌷', '🍅', '🥕', '🌽', '🍀', '🐛', '🐝', '🦋', '🐌'];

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
    if (it.postRollOnly) t.push('after roll only');
    if (it.id === 'aegis') t.push('stack 2 to block damage');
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
  // Reusable full game-settings editor (numbers, starting items, tile mix). Shared by the
  // offline Setup screen and the online host's Lobby. Pure: it calls onChange(newCfg) with a
  // fresh cfg object; the parent owns the state. (The confirm-actions toggle is NOT here — it
  // is a per-player preference handled separately by each screen.)
  function GameSettingsPanel(props) {
    var cfg = props.cfg, mapId = props.mapId, onChange = props.onChange, ro = !!props.readOnly;
    function setKey(k, v) { var n = Object.assign({}, cfg); n[k] = v; onChange(n); }
    function setItemCount(id, v) { var it = Object.assign({}, cfg.startItems); if (v <= 0) delete it[id]; else it[id] = v; onChange(Object.assign({}, cfg, { startItems: it })); }
    function setTileWeight(k, v) { var w = Object.assign({}, cfg.tileWeights); w[k] = Math.max(0, Math.min(99, v)); onChange(Object.assign({}, cfg, { tileWeights: w })); }
    function setTileMix(m) { onChange(Object.assign({}, cfg, { tileMix: m })); }
    var gameMode = cfg.gameMode || 'race';
    var MODES = GAME_MODES;
    return html`<div class=${'cfg-body' + (ro ? ' read-only' : '')}>
      <div class="cfg-modes">
        <span class="cfg-label">Game mode</span>
        <div class="mode-chips">
          ${MODES.map(function (m) {
            return html`<button key=${m[0]} class=${'chip mode-chip' + (gameMode === m[0] ? ' sel' : '')} disabled=${ro}
              title=${m[2]} onClick=${ro ? null : function () { setKey('gameMode', m[0]); }}>${m[1]}</button>`;
          })}
        </div>
        <div class="note small">${(MODES.filter(function (m) { return m[0] === gameMode; })[0] || MODES[0])[2]}</div>
      </div>
      <div class="cfg-grid">
        ${CFG_NUM_FIELDS.map(function (f) {
          var val = f.pct ? Math.round((cfg[f.key] || 0) * 100) : cfg[f.key];
          return html`<label class="cfg-field" key=${f.key}>
            <span class="cfg-label">${f.label}${f.pct ? ' (%)' : ''}</span>
            <input class="cfg-input" type="number" value=${val} disabled=${ro}
              min=${f.pct ? 0 : f.min} max=${f.pct ? 100 : f.max} step=${f.pct ? 5 : f.step}
              onInput=${function (e) {
                var raw = parseFloat(e.target.value);
                var v = f.pct ? clampNum(raw, { min: 0, max: 100 }) / 100 : clampNum(raw, f);
                setKey(f.key, v);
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
              ${ro ? null : html`<button class="step" onClick=${function () { setItemCount(it.id, Math.max(0, n - 1)); }}>−</button>`}
              <span class="cfg-item-n">${n}</span>
              ${ro ? null : html`<button class="step" onClick=${function () { setItemCount(it.id, Math.min(9, n + 1)); }}>+</button>`}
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
              <button class=${'chip tiny' + (cfg.tileMix !== 'random' ? ' sel' : '')} disabled=${ro} onClick=${function () { setTileMix('balanced'); }}>Balanced</button>
              <button class=${'chip tiny' + (cfg.tileMix === 'random' ? ' sel' : '')} disabled=${ro} onClick=${function () { setTileMix('random'); }}>Random</button>
            </div>
          </div>
          <div class="cfg-tile-row">
            ${D.TILE_KINDS.map(function (tk) {
              var w = cfg.tileWeights[tk.kind] || 0;
              var approx = totalW > 0 ? Math.round(N * w / totalW) : 0;
              return html`<div class="cfg-tile" key=${tk.kind}>
                <span class="cfg-tile-icon">${tk.icon || '⬜'}</span>
                <span class="cfg-tile-name">${tk.kind}</span>
                <input class="cfg-tile-input" type="number" min="0" max="99" value=${w} disabled=${ro}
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
      <label class="cfg-toggle rule-toggle">
        <input type="checkbox" checked=${!!cfg.randomOrder} disabled=${ro}
          onChange=${ro ? null : function (e) { setKey('randomOrder', e.target.checked); }} />
        <span>🎲 Randomize player order when the game starts</span>
      </label>
      ${ro ? null : html`<button class="btn-ghost small" onClick=${function () { onChange(cfgDefaults()); }}>↺ Reset to defaults</button>`}
    </div>`;
  }

  // A compact settings summary line (collapsed state / non-host lobby view).
  function cfgSummary(cfg) {
    var modeLabel = cfg.gameMode === '2v2' ? '🅰🅱 2v2' : cfg.gameMode === 'survival' ? '💀 survival' : '🏁 race';
    return modeLabel + ' · ' + cfg.defaultTargetLaps + ' laps · HP ' + cfg.maxHp + ' · sun ' + cfg.startGold +
      ' (+' + cfg.passiveIncome + '/round) · shovel ' + cfg.shovelCost + ' · tiles ' + cfg.tileMix +
      (cfg.randomOrder ? ' · 🎲 random order' : '');
  }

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
    var _confirm = useState(loadConfirmPref()); var confirmActions = _confirm[0], setConfirmActions = _confirm[1];
    function toggleConfirm(v) { setConfirmActions(v); saveConfirmPref(v); }
    var mode = cfg.gameMode || 'race';
    var is2v2 = mode === '2v2';
    // 2v2 always needs exactly four players — lock the count while it's selected.
    useEffect(function () { if (is2v2 && count !== 4) setCount(4); }, [is2v2]);
    function teamTag(i) { return (i === 0 || i === 3) ? 'A' : 'B'; }
    function setName(i, v) { var n = names.slice(); n[i] = v; setNames(n); }
    function setAvatar(i, v) { var a = avatars.slice(); a[i] = v; setAvatars(a); }
    function onFile(i, file) { cropImageFile(file, function (url) { setAvatar(i, url); }); }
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
          <div class="count-row">${[2, 3, 4].map(function (c) { return html`<button key=${c} class=${'chip' + (count === c ? ' sel' : '') + (is2v2 ? ' disabled' : '')} disabled=${is2v2} onClick=${function () { if (!is2v2) setCount(c); }}>${c} players</button>`; })}
            ${is2v2 ? html`<span class="note small">🅰🅱 2v2 locks the game to 4 players — Team A = seats 1 & 4, Team B = seats 2 & 3.</span>` : null}</div>
          <div class="player-setup">
            ${D.PLAYERS.slice(0, count).map(function (p, i) {
              var custom = isImgAvatar(avatars[i]);
              return html`<div class=${'player-setup-row' + (is2v2 ? ' team-' + teamTag(i).toLowerCase() : '')} key=${i}>
                ${is2v2 ? html`<span class=${'team-tag t-' + teamTag(i).toLowerCase()} title=${'Team ' + teamTag(i)}>${teamTag(i)}</span>` : null}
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
          ${showCfg ? html`<div>
            <${GameSettingsPanel} cfg=${cfg} mapId=${mapId} onChange=${setCfg} />
            <label class="cfg-toggle">
              <input type="checkbox" checked=${confirmActions} onChange=${function (e) { toggleConfirm(e.target.checked); }} />
              <span>Ask to confirm before building, using items & ending turn</span>
            </label>
          </div>` : html`<div class="note small">${cfgSummary(cfg)} · confirms ${confirmActions ? 'on' : 'off'}. Click Customize to change.</div>`}
        </section>

        <button class="btn-primary big" onClick=${start}>Start Game →</button>
        ${props.onBack ? html`<button class="btn-ghost small" onClick=${props.onBack}>← Back to menu</button>` : null}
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
    // Round each tier's global odds to two decimals, then show the family total
    // as the SUM of those displayed tiers — so the parts always add to the whole
    // (avoids round(a)+round(b) ≠ round(a+b) looking wrong).
    var tierPct = fam.tiers.map(function (t) { return Math.round(famPct * (t.w / tierTot) * 10000) / 100; });
    var famShown = tierPct.reduce(function (a, b) { return a + b; }, 0);
    var fmt = function (v) { return (Math.round(v * 100) / 100) + '%'; };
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

  // A short, static "How to Play" guide for new players. Teaches the objective and the turn
  // loop; points to the 📖 Almanac (Book) for the full plant/item/tile catalog. Reuses the
  // Almanac's .overlay/.book shell. Shown once automatically on first visit, then on demand.
  function HowToPlay(props) {
    var TURN_STEPS = [
      ['🎲', 'Roll', 'Roll the die to see how far you move.'],
      ['👣', 'Move', 'Step that many tiles. At a 🔀 junction you choose which way to go.'],
      ['✨', 'Land', 'The tile you stop on resolves — a gift, a hazard, a shop, and so on.'],
      ['🌱', 'Act', 'Then build a plant-fort, fire a sniper, or use & buy support items.'],
      ['↵', 'End turn', 'Pass to the next player.']
    ];
    var TILES = [
      [KIND_ICON.gift, 'Gift', 'A boon — sun, a buff, or a free item.'],
      [KIND_ICON.debuff, 'Hazard', 'A setback — a debuff or some damage.'],
      [KIND_ICON.mixed, 'Mixed', 'A coin-flip: it draws a gift or a hazard.'],
      [KIND_ICON.shop, 'Shop', 'Grab support items (more per stop once everyone has looped).'],
      [KIND_ICON.meta, 'Meta', 'Stopping here fires a board-wide event.'],
      ['🚩', 'Start & checkpoints', 'Touch every checkpoint, then the start line, to bank a lap.']
    ];
    return html`<div class="overlay" onClick=${props.onClose}>
      <div class="book" onClick=${function (e) { e.stopPropagation(); }}>
        <div class="book-head"><h2>❓ How to Play</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">
          <p class="guide-lead">🌱 <strong>Garden Gauntlet</strong> — race your sprout around the board past rival plant-forts. Be the first to finish the required laps — or in Survival, the last one still standing.</p>

          <h3>🔄 Your turn</h3>
          <ol class="guide-steps">
            ${TURN_STEPS.map(function (s, i) {
              return html`<li key=${i}><span class="gs-ico">${s[0]}</span><span class="gs-txt"><strong>${s[1]}.</strong> ${s[2]}</span></li>`;
            })}
          </ol>

          <h3>🧭 Tiles</h3>
          <div class="guide-tiles">
            ${TILES.map(function (t, i) {
              return html`<div class="guide-tile" key=${i}><span class="gt-ico">${t[0]}</span><span class="gt-txt"><strong>${t[1]}</strong> — ${t[2]}</span></div>`;
            })}
          </div>

          <h3>🌱 Build & fight</h3>
          <ul class="guide-list">
            <li>Spend ☀️ <strong>sun</strong> to plant forts on the plots beside the road. <strong>Sunflowers</strong> earn you sun every round — your economy.</li>
            <li><strong>Attack plants</strong> fire on rivals who cross their range; <strong>nuts</strong> (walls) soak hits to shield neighbours; a <strong>Torchwood</strong> doubles the attack plants next to it.</li>
            <li>Lose all your <strong>HP</strong> and you fall back to your last checkpoint restored — except in Survival, where it knocks you out for good.</li>
          </ul>

          <h3>🎒 Items</h3>
          <p class="guide-p">Support items come from 🛒 shops and 🎁 gifts. You may use one "big" item per turn (cheap ones are unlimited). Warp swaps places with a rival, Berry heals, Antidote cures a debuff, Aegis wards off harm, and more.</p>

          <h3>🏁 Modes</h3>
          <div class="guide-modes">
            ${GAME_MODES.map(function (m) {
              return html`<div class="guide-mode" key=${m[0]}><strong>${m[1]}</strong><span>${m[2]}</span></div>`;
            })}
          </div>

          <p class="guide-foot">Tip: open the 📖 <strong>Almanac</strong> any time for every plant, item, tile and effect in detail.</p>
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
    var p = props.p, target = props.targetable, inc = props.income, mode = props.mode || 'race';
    var eliminated = mode === 'survival' && p.alive === false;
    var teamTag = (mode === '2v2' && p.team != null) ? (p.team === 0 ? 'A' : 'B') : null;
    return html`<div class=${'pcard' + (props.active ? ' active' : '') + (target ? ' targetable' : '') + (eliminated ? ' eliminated' : '') + (teamTag ? ' team-' + teamTag.toLowerCase() : '')} style=${{ '--pc': p.color }}
        onClick=${target ? function () { props.onTarget(p.id); } : null}>
      <div class="pcard-head">
        <span class="avatar-wrap">
          <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span>
          ${p.kind === 'ai' ? html`<span class=${'ai-dot ' + (p.aiLevel === 'hard' ? 'hard' : 'easy')} title=${'Computer player — ' + (p.aiLevel === 'hard' ? 'Hard' : 'Easy')}>🤖</span>` : null}
        </span>
        <span class="pname">${p.name}</span>
        ${eliminated ? html`<span class="laps out" title="Eliminated — out of the game">💀 out</span>`
          : mode === 'survival' ? null
          : html`<span class="laps" title=${'Laps completed — first to ' + props.targetLaps + ' wins'}>🏁 ${p.laps}/${props.targetLaps}</span>`}
      </div>
      <div class="hpbar"><div class="hpfill" style=${{ width: Math.max(0, p.hp / p.maxHp * 100) + '%' }}></div><span class="hptext">${p.hp}/${p.maxHp} HP</span></div>
      <div class="pcard-stats">
        <span class="gold-badge">☀️ ${p.gold}</span>
        ${inc > 0 ? html`<span class="income-badge" title="Sun collected at the start of the next turn — base income plus every income plant">+${inc}</span>` : null}
        ${p.rerolls > 0 ? html`<span class="reroll-badge">🍀 ${p.rerolls}</span>` : null}
      </div>
      ${(p.effects.length || p.aegisStacks) ? html`<div class="effects">
        ${p.aegisStacks ? html`<span class="eff good" title=${p.aegisStacks >= 2 ? 'Aegis ×2 — immune to ALL harm, damage included, until this player\'s next move ends' : 'Aegis — wards off effects (not damage) until this player\'s next move ends'}>🪬 Aegis${p.aegisStacks >= 2 ? ' ×2' : ''}</span>` : null}
        ${p.effects.map(function (e, i) {
          var m = D.EFFECTS[e.effect];
          // detour is measured in FORKS (power), everything else in turns
          var n = m.forkBased ? (e.power || 1) : e.turns;
          var unit = m.forkBased ? (n === 1 ? 'next fork' : n + ' forks') : (n + (n === 1 ? ' turn' : ' turns'));
          var stackNote = m.stack === 'extend' ? ' · re-applying stacks its duration' : '';
          return html`<span key=${i} class=${'eff ' + (m.good ? 'good' : 'bad')} title=${m.name + ' — ' + m.desc + ' (' + unit + ' left)' + stackNote}>${m.icon}${n > 1 ? n : ''}</span>`;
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
            // one gate for all the rules — slot, phase (pre/post-roll), and the Aegis stack
            var blocked = !E.canUseItem(game, it.id);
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
              // Warp is unusable on a map with no checkpoints — don't let it be bought there either.
              var deadHere = it.id === 'swap' && !E.mapHasCheckpoints(game);
              var blocked = !afford || !inStock || deadHere;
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
        ${D.FORTRESSES.filter(function (def) { return !(game.gameMode === 'survival' && (def.resetAll || def.instakill)); }).map(function (def) {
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
          <button class="btn-ghost" onClick=${props.onCancel}>${c.no || 'Cancel'}</button>
        </div>
      </div>
    </div>`;
  }

  // ===================================================================
  //  GAME
  // ===================================================================
  function Game(props) {
    // Local hotseat owns the game state and mutates it through the engine directly. Online, the
    // authoritative state comes from the server (props.game) and actions are sent as intents —
    // setGame becomes a no-op so nothing local ever fights the broadcast.
    var online = !!props.net;
    var youId = (props.youPlayerId != null) ? props.youPlayerId : null;
    var _g = useState(props.initial); var localGame = _g[0], setLocalGame = _g[1];
    var game = online ? props.game : localGame;
    function setGame(g) { if (!online) setLocalGame(g); }
    var _ui = useState({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null });
    var ui = _ui[0], setUi = _ui[1];
    var _tab = useState('build'); var tab = _tab[0], setTab = _tab[1];
    var _rolling = useState(false); var rolling = _rolling[0], setRolling = _rolling[1];
    var _face = useState(1); var face = _face[0], setFace = _face[1];
    var _toast = useState(null); var toast = _toast[0], setToast = _toast[1];
    var _book = useState(false); var book = _book[0], setBook = _book[1];
    var _guide = useState(false); var guide = _guide[0], setGuide = _guide[1];
    var _reveal = useState(null); var reveal = _reveal[0], setReveal = _reveal[1];
    var _confirm = useState(null); var confirm = _confirm[0], setConfirm = _confirm[1];
    var _hover = useState(null); var hover = _hover[0], setHover = _hover[1];
    var _floaters = useState([]); var floaters = _floaters[0], setFloaters = _floaters[1];
    // per-player preference (see loadConfirmPref) — each device decides for itself
    var _cpref = useState(loadConfirmPref()); var confirmActions = _cpref[0], setConfirmActions = _cpref[1];
    function toggleConfirm() { var v = !confirmActions; setConfirmActions(v); saveConfirmPref(v); }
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
      if (!confirmActions) { opts.run(); return; }
      setConfirm(opts);
    }
    function confirmYes() { var run = confirm && confirm.run; setConfirm(null); if (run) run(); }
    function confirmNo() { setConfirm(null); }
    // Leaving a game loses your seat/progress, so ALWAYS confirm — regardless of the per-device
    // "confirm my actions" preference (setConfirm bypasses askConfirm's pref gate).
    function askQuit() {
      setConfirm({ icon: '🚪', yes: props.spectator ? 'Stop watching' : 'Leave', no: 'Stay',
        text: props.spectator ? 'Stop watching and return to the menu?' : 'Leave the game and return to the menu? You will lose your place in this game.',
        run: props.onQuit });
    }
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

    // online: show server rejections (not your turn / busy / rejected) as a toast
    useEffect(function () {
      if (!online) return;
      return props.net.on(function (msg) {
        if (msg.t === 'error') { toastKey.current -= 1; setToast({ text: msg.msg || msg.code, kind: 'info', key: toastKey.current }); }
      });
    }, []);

    // walk one tile at a time so the move is watchable (LOCAL only — online, the server pumps
    // the walk and we just render the {t:'step'} broadcasts it sends).
    useEffect(function () {
      if (online) return;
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
      if (online) return;   // online: the current player presses Move (or the server-side AI does)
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
      if (online) return;   // online: AI seats are driven by the server, not any client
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

    // Every action goes through act(): local hotseat applies it to the engine right here;
    // online sends it as an intent and waits for the server's authoritative broadcast.
    function send(intent) { props.net.intent(intent); }
    function act(intent, localFn) { if (online) send(intent); else setGame(localFn()); }

    function doRoll() {
      if (rolling) return;
      if (online) { send({ a: 'roll' }); return; }
      var next = E.rollDice(game);
      setRolling(true);
      var spins = 0;
      var iv = setInterval(function () {
        setFace(1 + Math.floor(Math.random() * 6)); spins++;
        if (spins > 9) { clearInterval(iv); setRolling(false); setFace(next.dice); setGame(next); }
      }, 65);
    }
    function doReroll() { act({ a: 'reroll' }, function () { return E.useReroll(game); }); }
    function doMove() { resetUi(); act({ a: 'move' }, function () { return E.commitMove(game); }); }
    function onForkClick(tid) { if (online && game.current !== youId) return; act({ a: 'advance', tile: tid }, function () { return E.advanceMove(game, tid); }); }

    function onPickType(typeId) { setUi({ mode: 'placing', typeId: typeId, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); }
    function onPlotClick(plotId) {
      var def = E.fortDef(ui.typeId);
      if (def.directional) { setUi(Object.assign({}, ui, { mode: 'facing', plotId: plotId })); return; }
      var typeId = ui.typeId, cost = E.fortressCost(game, p.id, typeId);
      askConfirm({ icon: def.sprite, yes: 'Plant it', text: 'Plant ' + def.name + ' here for ☀️ ' + cost + '?',
        run: function () { act({ a: 'build', plotId: plotId, typeId: typeId, facing: 'N' }, function () { return E.buildFortress(game, plotId, typeId, 'N'); }); resetUi(); } });
    }
    function onFacing(fk) { setUi(Object.assign({}, ui, { facing: fk })); }
    function onConfirmBuild() {
      var def = E.fortDef(ui.typeId), cost = E.fortressCost(game, p.id, ui.typeId);
      var plotId = ui.plotId, typeId = ui.typeId, facing = ui.facing;
      askConfirm({ icon: def.sprite, yes: 'Plant it', text: 'Plant ' + def.name + ' facing ' + D.FACINGS[facing].label + ' for ☀️ ' + cost + '?',
        run: function () { act({ a: 'build', plotId: plotId, typeId: typeId, facing: facing }, function () { return E.buildFortress(game, plotId, typeId, facing); }); resetUi(); } });
    }

    function startSnipe(fid) { setUi({ mode: 'sniper', typeId: null, plotId: null, facing: 'N', sniperFortId: fid, itemId: null }); }

    function onUseItem(it) {
      // one gate for slot + phase + the Aegis stack; explain the phase reasons, stay quiet
      // when it is just the spent slot (the greyed button already shows that).
      if (!E.canUseItem(game, it.id)) {
        var why = it.preRollOnly && game.phase !== 'roll' ? it.name + ' can only be used before you roll.'
          : it.postRollOnly && game.phase === 'roll' ? it.name + ' can only be used after you roll.'
          : null;
        if (why) { toastKey.current -= 1; setToast({ text: why, kind: 'info', key: toastKey.current }); }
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
          run: function (steps) { act({ a: 'useItem', itemId: it.id, target: { steps: steps } }, function () { return E.useItem(game, it.id, { steps: steps }); }); resetUi(); }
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
          run: function (effect) { act({ a: 'useItem', itemId: it.id, target: { effect: effect } }, function () { return E.useItem(game, it.id, { effect: effect }); }); resetUi(); }
        });
        return;
      }
      if (it.target === 'none') {
        askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + '?',
          run: function () { act({ a: 'useItem', itemId: it.id, target: null }, function () { return E.useItem(game, it.id, null); }); resetUi(); } });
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
          run: function () { act({ a: 'fireSniper', fortressId: fid, targetPlayerId: pid }, function () { return E.fireSniper(game, fid, pid); }); resetUi(); } });
      } else if (ui.mode === 'item-player') {
        var it = E.itemDef(ui.itemId);
        if (it.id === 'swap' && E.pastLastCheckpoint(game, target)) {   // anti-camp rule
          toastKey.current -= 1;
          setToast({ text: 'Can\'t Warp onto ' + target.name + ' — they\'ve passed the last checkpoint.', kind: 'info', key: toastKey.current });
          return;
        }
        askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on ' + target.name + '?',
          run: function () { act({ a: 'useItem', itemId: it.id, target: { playerId: pid } }, function () { return E.useItem(game, it.id, { playerId: pid }); }); resetUi(); } });
      }
    }
    function onFortress(fid) {
      if (ui.mode !== 'item-fortress') return;
      var it = E.itemDef(ui.itemId), f = game.fortresses.filter(function (x) { return x.id === fid; })[0];
      var label = f ? (game.players[f.owner].name + "'s " + E.fortDef(f.type).name) : 'that fortress';
      askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on ' + label + '?',
        run: function () { act({ a: 'useItem', itemId: it.id, target: { fortressId: fid } }, function () { return E.useItem(game, it.id, { fortressId: fid }); }); resetUi(); } });
    }
    function onCell(x, y) {
      if (ui.mode !== 'item-cell') return;
      var it = E.itemDef(ui.itemId);
      askConfirm({ icon: it.icon, yes: 'Use', text: 'Use ' + it.name + ' on this cell?',
        run: function () { act({ a: 'useItem', itemId: it.id, target: { x: x, y: y } }, function () { return E.useItem(game, it.id, { x: x, y: y }); }); resetUi(); } });
    }
    function onShovel(fid) { if (ui.mode === 'shovel') { act({ a: 'shovel', fortressId: fid }, function () { return E.shovelFortress(game, fid); }); resetUi(); } }
    function buyShovel() { act({ a: 'buyShovel' }, function () { return E.buyShovel(game); }); }
    function upgradeShovel() { act({ a: 'upgradeShovel' }, function () { return E.upgradeShovel(game); }); }
    function buyShop() { act({ a: 'buyShop' }, function () { return E.buyShop(game); }); }
    function buyItem(itemId) {
      var it = E.itemDef(itemId);
      askConfirm({ icon: it.icon, yes: 'Buy', text: 'Buy ' + it.name + ' for ☀️ ' + it.cost + '?',
        run: function () { act({ a: 'buyItem', itemId: itemId }, function () { return E.buyItem(game, itemId); }); } });
    }
    function startDig() { setUi({ mode: 'shovel', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); }

    function endTurn() {
      askConfirm({ icon: '↵', yes: 'End turn', text: 'End ' + p.name + "'s turn?",
        run: function () { resetUi(); act({ a: 'endTurn' }, function () { return E.endTurn(game); }); } });
    }

    var phase = game.phase;
    // Local hotseat: whoever's turn it is sits at the same screen, so controls are always live.
    // Online: only the seat that matches this client (youId) may act.
    var myTurn = !online || game.current === youId;
    var myTurnActive = myTurn && (phase === 'roll' || phase === 'rolled' || phase === 'action');

    // keyboard shortcuts: R roll · Enter move/end · Esc cancel/close · Space skip a step
    useEffect(function () {
      function onKey(e) {
        var tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (confirm) { if (e.key === 'Enter') { e.preventDefault(); confirmYes(); } else if (e.key === 'Escape') { e.preventDefault(); confirmNo(); } return; }
        if (book) { if (e.key === 'Escape') setBook(false); return; }
        if (guide) { if (e.key === 'Escape') setGuide(false); return; }
        if (game.winner !== null) return;
        if (e.key === 'Escape') { if (ui.mode !== 'idle') { e.preventDefault(); resetUi(); } return; }
        if (online && game.current !== youId) return;   // not your turn online — no shortcuts
        if (e.key === ' ' || e.key === 'Spacebar') { if (!online && phase === 'move') { e.preventDefault(); setGame(E.advanceMove(game, null)); } return; }
        if (e.key === 'Enter') {
          if (phase === 'action') { e.preventDefault(); endTurn(); }
          else if (phase === 'rolled' && p.rerolls > 0) { e.preventDefault(); doMove(); }
          return;
        }
        if ((e.key === 'r' || e.key === 'R') && phase === 'roll' && !rolling) { e.preventDefault(); doRoll(); }
      }
      window.addEventListener('keydown', onKey);
      return function () { window.removeEventListener('keydown', onKey); };
    }, [game, ui, confirm, book, guide, rolling, phase]);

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

    // primary bottom-bar action for the current phase (online: only on your own turn)
    var primaryAction = null;
    if (!myTurn) primaryAction = null;
    else if (!rolling && phase === 'roll') primaryAction = html`<button class="btn-primary big" onClick=${doRoll}>🎲 Roll</button>`;
    else if (!rolling && phase === 'rolled' && p.rerolls > 0 && !game.chosenRoll) primaryAction = html`<div class="bar-roll">
        <button class="btn-primary" onClick=${doMove}>Move ${game.dice}</button>
        <button class="btn-ghost" onClick=${doReroll}>🍀 Reroll (${p.rerolls})</button>
      </div>`;
    // online has no auto-commit effect, so the mover always needs an explicit Move button
    else if (online && !rolling && phase === 'rolled') primaryAction = html`<button class="btn-primary big" onClick=${doMove}>Move ${game.dice}</button>`;
    else if (phase === 'action') primaryAction = html`<button class="btn-primary big" onClick=${endTurn}>End turn ↵</button>`;

    return html`
      <div class="game">
        <aside class="sidebar left">
          ${online && props.roomCode ? html`<div class="game-roomcode">Room <${CopyCode} code=${props.roomCode} /></div>` : null}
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
              var curP = game.players[game.current];
              var mate = game.gameMode === '2v2' && pl.team != null && pl.team === curP.team;
              return html`<${PlayerCard} key=${pl.id} p=${pl} active=${pl.id === game.current} mode=${game.gameMode}
                targetLaps=${game.targetLaps} income=${nextIncome(game, pl)}
                targetable=${(ui.mode === 'sniper' || ui.mode === 'item-player') && pl.id !== game.current && !mate && pl.alive !== false} onTarget=${onToken} />`;
            })}
          </div>
          <div class="sidebar-refs">
            <button class="btn-ghost small" onClick=${function () { setGuide(true); }}>❓ Guide</button>
            <button class="btn-ghost small" onClick=${function () { setBook(true); }}>📖 Almanac</button>
          </div>
          <label class="cfg-toggle mini" title="Only affects your device">
            <input type="checkbox" checked=${confirmActions} onChange=${toggleConfirm} />
            <span>Confirm actions</span>
          </label>
          <div class="goal">${game.gameMode === 'survival'
            ? html`Goal: <strong>last one standing</strong> · ${game.map.name}`
            : game.gameMode === '2v2'
              ? html`Goal: first <strong>team</strong> to <strong>${game.targetLaps}</strong> laps · ${game.map.name}`
              : html`Goal: first to <strong>${game.targetLaps}</strong> laps · ${game.map.name}`}</div>
        </aside>

        <${Board} game=${game} ui=${ui} floaters=${floaters} onPlotClick=${onPlotClick} onForkClick=${onForkClick}
          onToken=${onToken} onFortress=${onFortress} onCell=${onCell} onShovel=${onShovel}
          onFacing=${onFacing} onConfirmBuild=${onConfirmBuild} onCancel=${resetUi} />

        <aside class="sidebar right">
          <div class="turn-banner" style=${{ '--pc': p.color }}>
            <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span>
            <strong><span class="tb-turn">${online && myTurn ? 'Your turn' : p.name + "'s turn"}</span></strong>
            <span class="tb-gold">☀️ ${p.gold}</span>
          </div>
          ${props.spectator
            ? html`<div class="note small spectating">👁 Spectating${props.spectators > 1 ? ' · ' + props.spectators + ' watching' : ''} — ${p.name}'s turn</div>`
            : (online && !myTurn && game.winner === null ? html`<div class="note small waiting">⏳ Waiting for ${p.name}…</div>` : null)}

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
            <button class="btn-ghost small quit" onClick=${askQuit}>${props.spectator ? 'Stop watching' : 'Quit to menu'}</button>
          </div>
        </aside>

        ${hover ? html`<${InfoCard} info=${hover} />` : null}
        ${confirm ? html`<${ConfirmDialog} confirm=${confirm} onYes=${confirmYes} onPick=${confirmPick} onCancel=${confirmNo} />` : null}
        ${toast ? html`<div key=${toast.key} class=${'toast lk-' + toast.kind}>${toast.text}</div>` : null}
        ${reveal ? html`<${EventReveal} key=${reveal.key} event=${reveal} players=${game.players} />` : null}
        ${book ? html`<${Book} onClose=${function () { setBook(false); }} />` : null}
        ${guide ? html`<${HowToPlay} onClose=${function () { setGuide(false); }} />` : null}

        ${game.winner !== null ? (function () {
          var champ = game.players[game.winner];
          var is2v2 = game.gameMode === '2v2' && game.winnerTeam != null;
          var teamMates = is2v2 ? game.players.filter(function (pl) { return pl.team === game.winnerTeam; }) : [champ];
          var title = is2v2 ? ('Team ' + (game.winnerTeam === 0 ? 'A' : 'B') + ' wins!')
            : game.gameMode === 'survival' ? (champ.name + ' survives!')
            : (champ.name + ' wins!');
          var sub = is2v2 ? ('First team home on ' + game.map.name + '.')
            : game.gameMode === 'survival' ? ('Last plant standing on ' + game.map.name + '.')
            : ('Completed ' + game.targetLaps + ' laps of ' + game.map.name + '.');
          return html`<div class="overlay">
          <div class="win-card" style=${{ '--pc': champ.color }}>
            <div class="win-avatar">${teamMates.map(function (m) { return html`<span key=${m.id} class="win-av-one" style=${{ background: m.color }}>${avatarInner(m.avatar)}</span>`; })}</div>
            <h2>${title}</h2>
            <p>${sub}</p>
            <button class="btn-primary big" onClick=${props.onQuit}>Play again</button>
          </div>
        </div>`;
        })() : null}
      </div>`;
  }

  // ===================================================================
  //  ONLINE (create / join / lobby, then hand off to Game with a net)
  // ===================================================================
  function authErr(code) {
    return ({ email_taken: 'That email is already registered.', bad_email: 'Enter a valid email.',
      weak_password: 'Password must be at least 6 characters.', bad_credentials: 'Wrong email or password.' })[code] || 'Something went wrong.';
  }

  // Full-screen login / sign-up gate shown before anything else (§8). On success it stores the
  // tokens and calls onAuthed so the app proceeds to the home menu.
  function AuthGate(props) {
    var _tab = useState('login'); var tab = _tab[0], setTab = _tab[1];
    var _email = useState(''); var email = _email[0], setEmail = _email[1];
    var _pass = useState(''); var pass = _pass[0], setPass = _pass[1];
    var _dn = useState(''); var dn = _dn[0], setDn = _dn[1];
    var _err = useState(null); var err = _err[0], setErr = _err[1];
    var _busy = useState(false); var busy = _busy[0], setBusy = _busy[1];
    var _show = useState(false); var showPass = _show[0], setShowPass = _show[1];
    function submit() {
      if (busy || !email || !pass) return;
      setBusy(true); setErr(null);
      var path = tab === 'register' ? '/auth/register' : '/auth/login';
      var body = tab === 'register' ? { email: email, password: pass, displayName: dn } : { email: email, password: pass };
      api('POST', path, body).then(function (r) {
        setBusy(false);
        if (r.status >= 200 && r.status < 300 && r.json.accessToken) {
          saveAuth({ accessToken: r.json.accessToken, refreshToken: r.json.refreshToken, user: r.json.user });
          props.onAuthed();
        } else setErr(authErr(r.json.error));
      }).catch(function () { setBusy(false); setErr('Network error — is the server running?'); });
    }
    function onKey(e) { if (e.key === 'Enter') submit(); }
    return html`<div class="setup authgate">
      <h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle">Sign in to play</p>
      <div class="op-panel auth-card">
        <div class="acc-tabs">
          <button class=${'chip' + (tab === 'login' ? ' sel' : '')} onClick=${function () { setTab('login'); setErr(null); }}>Log in</button>
          <button class=${'chip' + (tab === 'register' ? ' sel' : '')} onClick=${function () { setTab('register'); setErr(null); }}>Create account</button>
        </div>
        <label class="field">
          <span class="field-label">Email</span>
          <input class="txt" type="email" autocomplete="email" placeholder="you@example.com" value=${email} onInput=${function (e) { setEmail(e.target.value); }} onKeyDown=${onKey} />
        </label>
        <label class="field">
          <span class="field-label">Password</span>
          <span class="field-pass">
            <input class="txt" type=${showPass ? 'text' : 'password'} autocomplete=${tab === 'register' ? 'new-password' : 'current-password'} placeholder="••••••••" value=${pass} onInput=${function (e) { setPass(e.target.value); }} onKeyDown=${onKey} />
            <button type="button" class="pass-toggle" onClick=${function () { setShowPass(!showPass); }} title=${showPass ? 'Hide password' : 'Show password'}>${showPass ? '🙈' : '👁'}</button>
          </span>
        </label>
        ${tab === 'register' ? html`<label class="field">
          <span class="field-label">Display name <span class="field-opt">(optional)</span></span>
          <input class="txt" placeholder="e.g. Chili" maxLength=${24} value=${dn} onInput=${function (e) { setDn(e.target.value); }} onKeyDown=${onKey} />
        </label>` : null}
        ${err ? html`<div class="note warn">${err}</div>` : null}
        <button class="btn-primary big" disabled=${busy || !email || !pass} onClick=${submit}>${busy ? 'Please wait…' : (tab === 'register' ? 'Create account' : 'Log in')}</button>
      </div>
    </div>`;
  }

  // Personal account page (§8): edit display name + avatar (persisted to the DB), see match
  // history, log out. Reached from the home menu.
  function AccountPage(props) {
    var auth = loadAuth(); var user = (auth && auth.user) || {};
    var _name = useState(user.displayName || ''); var name = _name[0], setName = _name[1];
    var _avatar = useState(user.avatar || '🌱'); var avatar = _avatar[0], setAvatar = _avatar[1];
    var _busy = useState(false); var busy = _busy[0], setBusy = _busy[1];
    var _msg = useState(null); var msg = _msg[0], setMsg = _msg[1];
    var fileRef = useRef(null);
    var dirty = name.trim() !== (user.displayName || '') || avatar !== (user.avatar || '🌱');
    function save() {
      if (!name.trim()) { setMsg('Name cannot be empty.'); return; }
      setBusy(true); setMsg(null);
      api('PATCH', '/me', { displayName: name.trim(), avatar: avatar }).then(function (r) {
        setBusy(false);
        if (r.status === 200) { updateAuthUser(r.json.user); setMsg('Saved ✓'); if (props.onChanged) props.onChanged(); }
        else setMsg('Could not save.');
      }).catch(function () { setBusy(false); setMsg('Network error.'); });
    }
    function logout() { api('POST', '/auth/logout'); clearAuth(); props.onLogout(); }
    return html`<div class="setup account-page">
      <h1 class="title">👤 Your account</h1>
      <div class="op-panel">
        <div class="acc-head">
          <span class="acc-avatar" style=${{ background: '#eaf5df' }}>${avatarInner(avatar)}</span>
          <div><div class="acc-dn">${user.displayName}</div><div class="note small">${user.email}</div></div>
        </div>
        <label class="op-label">Display name</label>
        <input class="txt" value=${name} maxLength=${24} onInput=${function (e) { setName(e.target.value); }} />
        <label class="op-label">Avatar</label>
        <div class="avatar-grid">
          ${AVATAR_EMOJI.map(function (em) { return html`<button key=${em} class=${'av-pick' + (avatar === em ? ' sel' : '')} onClick=${function () { setAvatar(em); }}>${em}</button>`; })}
        </div>
        <input type="file" accept="image/*" style=${{ display: 'none' }} ref=${function (el) { fileRef.current = el; }}
          onChange=${function (e) { cropImageFile(e.target.files && e.target.files[0], function (url) { setAvatar(url); }); e.target.value = ''; }} />
        <div class="acc-avatar-actions">
          <button class="btn-ghost small" onClick=${function () { fileRef.current && fileRef.current.click(); }}>⬆ Upload photo</button>
          ${isImgAvatar(avatar) ? html`<button class="btn-ghost small" onClick=${function () { setAvatar('🌱'); }}>↺ Use emoji</button>` : null}
        </div>
        ${msg ? html`<div class=${'note small' + (msg.indexOf('✓') >= 0 ? '' : ' warn')}>${msg}</div>` : null}
        <button class="btn-primary" disabled=${busy || !dirty} onClick=${save}>Save changes</button>
      </div>
      <div class="op-panel">
        <div class="op-label">Recent games</div>
        <${MatchHistory} userId=${user.id} />
      </div>
      <div class="account-actions">
        <button class="btn-ghost small" onClick=${props.onBack}>← Back to menu</button>
        <button class="btn-ghost small danger" onClick=${logout}>Log out</button>
      </div>
    </div>`;
  }

  function MatchHistory(props) {
    var _m = useState(null); var matches = _m[0], setM = _m[1];
    useEffect(function () { api('GET', '/matches').then(function (r) { setM(r.status === 200 ? r.json.matches : []); }).catch(function () { setM([]); }); }, []);
    if (matches === null) return html`<div class="note small">Loading history…</div>`;
    if (!matches.length) return html`<div class="note small">No games recorded yet.</div>`;
    return html`<div class="history">
      ${matches.slice(0, 8).map(function (m) {
        var me = (m.players || []).filter(function (p) { return p.userId === props.userId; })[0];
        var won = me && me.result === 'win';
        // custom/upload maps aren't in the client's built-in D.MAPS, so show a friendly label
        // instead of the raw "custom:<id>" / "upload:<code>" fallback.
        var mapName = (D.MAPS[m.mapId] || {}).name ||
          (/^(custom|upload):/.test(m.mapId || '') ? 'Custom map' : (m.mapId || 'Unknown map'));
        return html`<div key=${m.id} class=${'hist-row' + (won ? ' win' : '')}>
          <span class="hr-res">${won ? '🏆 Win' : '· Loss'}</span>
          <span class="hr-map">${mapName}</span>
          <span class="hr-meta">${(m.players || []).length}p · ${m.turns} turns</span>
        </div>`;
      })}
    </div>`;
  }

  // Online, the game STATE carries small (emoji) avatars to keep per-step frames light; swap in each
  // seat's real avatar (emoji OR an uploaded image) from the room snapshot for display. Returns the
  // same game object when nothing changes, so Game's effects don't see a new reference each render.
  function hydrateAvatars(game, room) {
    if (!game || !room || !room.seats) return game;
    var byPlayer = {};
    room.seats.forEach(function (s) { if (s.playerId != null && s.avatar) byPlayer[s.playerId] = s.avatar; });
    var changed = game.players.some(function (pl) { return byPlayer[pl.id] && byPlayer[pl.id] !== pl.avatar; });
    if (!changed) return game;
    return Object.assign({}, game, { players: game.players.map(function (pl) {
      return (byPlayer[pl.id] && byPlayer[pl.id] !== pl.avatar) ? Object.assign({}, pl, { avatar: byPlayer[pl.id] }) : pl;
    }) });
  }

  // Room code + one-click copy (uses the async clipboard API, with a textarea fallback).
  function CopyCode(props) {
    var _c = useState(false); var copied = _c[0], setCopied = _c[1];
    function flash() { setCopied(true); setTimeout(function () { setCopied(false); }, 1500); }
    function doCopy() {
      var t = props.code || '';
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t).then(flash, function () { legacy(t); }); }
      else legacy(t);
      function legacy(txt) {
        try { var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.focus(); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); } catch (e) {}
        flash();
      }
    }
    return html`<span class=${'copy-code ' + (props.className || '')}>
      <strong class="cc-code">${props.code}</strong>
      <button class="btn-ghost tiny copy-btn" onClick=${doCopy} title="Copy the room code">${copied ? '✓ Copied' : '📋 Copy'}</button>
    </span>`;
  }

  function OnlineSetup(props) {
    var auth = loadAuth(); var me = (auth && auth.user) || {};
    var _code = useState(''); var code = _code[0], setCode = _code[1];
    var _map = useState('medium'); var mapId = _map[0], setMapId = _map[1];
    var _laps = useState(D.CONFIG.defaultTargetLaps); var laps = _laps[0], setLaps = _laps[1];
    var connecting = props.conn !== 'online';
    var pname = me.displayName;                 // seats use your account identity
    return html`<div class="setup online-setup">
      <h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle">Online · play with friends over the internet</p>
      <div class="op-panel playing-as"><span class="acc-avatar small" style=${{ background: 'var(--primary-tint)' }}>${avatarInner(me.avatar || '🌱')}</span> Playing as <strong>${pname}</strong></div>
      <div class=${'conn-status ' + (connecting ? (props.conn === 'offline' ? 'off' : 'wait') : 'on')}>
        <span class="conn-dot"></span>${connecting ? (props.conn === 'offline' ? 'Disconnected — retrying…' : 'Connecting to server…') : 'Connected'}
      </div>
      ${props.error ? html`<div class="note warn">${props.error}</div>` : null}
      <div class="online-forms">
        <div class="op-panel">
          <h3>Create a room</h3>
          <p class="op-hint">Pick a map, then share the code that appears.</p>
          <label class="op-label">Map</label>
          <select class="txt" value=${mapId} onChange=${function (e) { setMapId(e.target.value); }}>
            ${D.MAP_LIST.map(function (m) { return html`<option key=${m.id} value=${m.id}>${m.name}</option>`; })}
          </select>
          <label class="op-label">Laps to win: ${laps}</label>
          <input type="range" min=${1} max=${6} value=${laps} onInput=${function (e) { setLaps(Number(e.target.value)); }} />
          <button class="btn-primary big op-action" disabled=${connecting} onClick=${function () { props.onCreate({ name: pname, mapId: mapId, config: { targetLaps: laps } }); }}>Create room</button>
        </div>
        <div class="op-panel">
          <h3>Join a room</h3>
          <p class="op-hint">Enter the 5-letter code a friend shared.</p>
          <label class="op-label">Room code</label>
          <input class="txt code-input" value=${code} maxLength=${5} placeholder="ABCDE"
            onInput=${function (e) { setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '')); }} />
          <button class="btn-primary big op-action" disabled=${connecting || code.length < 5} onClick=${function () { props.onJoin({ name: pname, code: code }); }}>Join room</button>
        </div>
      </div>
      <button class="btn-ghost small" onClick=${props.onBack}>← Back to menu</button>
    </div>`;
  }

  function Lobby(props) {
    var room = props.room, net = props.net;
    var isHost = room.youSlot != null && room.youSlot === room.hostSlot;
    var mySeat = room.seats[room.youSlot];
    var _showCfg = useState(false); var showCfg = _showCfg[0], setShowCfg = _showCfg[1];
    // Host owns the shared game config locally and pushes changes to the server; it is not
    // reset from broadcasts (the host is the source of truth for settings).
    var _cfg = useState(function () { return Object.assign(cfgDefaults(), room.config || {}, { defaultTargetLaps: room.targetLaps }); });
    var cfg = _cfg[0], setCfg = _cfg[1];
    function pushCfg(next) { setCfg(next); net.lobbyConfig({ config: Object.assign({}, next, { targetLaps: next.defaultTargetLaps }) }); }
    var _cp = useState(loadConfirmPref()); var confirmActions = _cp[0], setConfirmActions = _cp[1];
    function toggleConfirm(v) { setConfirmActions(v); saveConfirmPref(v); }
    // config presets (§9) — host only, saved to the signed-in account
    var authed = !!(loadAuth() && loadAuth().user);
    var _presets = useState(null); var presets = _presets[0], setPresets = _presets[1];
    function refreshPresets() { api('GET', '/presets').then(function (r) { setPresets(r.status === 200 ? r.json.presets : []); }); }
    // custom maps the host can pick (own + public) — §15.1
    var _maps = useState({ mine: [], public: [] }); var customMaps = _maps[0], setCustomMaps = _maps[1];
    useEffect(function () { if (isHost && authed) { refreshPresets(); api('GET', '/maps').then(function (r) { if (r.status === 200) setCustomMaps({ mine: r.json.mine, public: r.json.public }); }); } }, []);
    // Host uploads a map .json file to use just for this room (validated server-side) — §15.1.
    function onUploadMap(e) {
      var f = e.target.files && e.target.files[0]; e.target.value = '';
      if (!f) return;
      var r = new FileReader();
      r.onload = function () { try { net.lobbyConfig({ mapJson: JSON.parse(String(r.result)) }); } catch (err) { window.alert('That file is not valid JSON.'); } };
      r.readAsText(f);
    }
    var uploaded = room.mapId && room.mapId.indexOf('upload:') === 0;
    function savePreset() {
      var nm = window.prompt('Save these settings as a preset named:'); if (!nm) return;
      api('POST', '/presets', { name: nm, config: Object.assign({}, cfg, { targetLaps: cfg.defaultTargetLaps }) }).then(function (r) { if (r.status === 201) refreshPresets(); });
    }
    function loadPreset(id) {
      var p = (presets || []).filter(function (x) { return x.id === id; })[0]; if (!p) return;
      var merged = Object.assign(cfgDefaults(), p.config, { defaultTargetLaps: p.config.targetLaps || p.config.defaultTargetLaps || cfg.defaultTargetLaps });
      pushCfg(merged);
    }
    // what everyone (host or guest) sees for the settings: host edits its own cfg; guests view
    // the authoritative room.config broadcast by the server (read-only).
    var roomCfg = Object.assign(cfgDefaults(), room.config || {}, { defaultTargetLaps: room.targetLaps });
    var viewCfg = isHost ? cfg : roomCfg;
    var aiTakeover = room.aiTakeover !== false;
    var allowSpectators = room.allowSpectators !== false;
    var active = room.seats.filter(function (s) { return s.kind === 'human' || s.kind === 'ai'; });
    var humansReady = active.every(function (s) { return s.kind === 'ai' || s.ready; });
    var lobbyMode = (viewCfg && viewCfg.gameMode) || 'race';
    var teamsOk = lobbyMode !== '2v2' || active.length === 4;
    var canStart = isHost && active.length >= 2 && humansReady && teamsOk;
    return html`<div class="setup lobby">
      <h1 class="title">🌱 Lobby</h1>
      <div class="room-code">Room code <${CopyCode} code=${room.code} /> <span class="rc-hint">— share it with friends</span></div>
      ${props.conn === 'offline' ? html`<div class="note warn">⚠️ Disconnected — reconnecting…</div>` : null}
      ${props.error ? html`<div class="note warn">${props.error}</div>` : null}
      <div class="lobby-seats">
        ${room.seats.map(function (s) {
          var you = s.slot === room.youSlot;
          var host = s.slot === room.hostSlot;
          var teamTag = lobbyMode === '2v2' ? ((s.slot === 0 || s.slot === 3) ? 'A' : 'B') : null;
          return html`<div key=${s.slot} class=${'lobby-seat kind-' + s.kind + (you ? ' you' : '') + (s.kind === 'human' && s.ready ? ' ready' : '') + (teamTag ? ' team-' + teamTag.toLowerCase() : '')} style=${{ '--pc': s.color }}>
            ${teamTag ? html`<span class=${'team-tag t-' + teamTag.toLowerCase()} title=${'Team ' + teamTag}>${teamTag}</span>` : null}
            <span class="ls-av" style=${{ background: s.kind === 'open' ? '#3a4a3f' : s.color }}>${s.kind === 'open' ? '＋' : avatarInner(s.avatar)}</span>
            <span class="ls-name">${s.kind === 'open' ? html`<em>Open seat</em>` : s.name}${you ? ' (you)' : ''}${host && s.kind !== 'open' ? html`<span class="ls-host" title="Host">👑</span>` : ''}</span>
            <span class=${'ls-tag' + (s.kind === 'human' ? (s.ready ? ' ok' : ' wait') : '')}>${s.kind === 'ai' ? '🤖 ' + (s.aiLevel === 'hard' ? 'Hard AI' : 'Easy AI') : s.kind === 'human' ? (s.ready ? '✓ Ready' : 'Not ready') : ''}</span>
            ${isHost && s.kind !== 'open' ? html`<span class="ls-reorder">
              <button class="btn-ghost small icon" title="Move up (earlier turn)" disabled=${s.slot === 0} onClick=${s.slot === 0 ? null : function () { net.reorder({ fromSlot: s.slot, toSlot: s.slot - 1 }); }}>▲</button>
              <button class="btn-ghost small icon" title="Move down (later turn)" disabled=${s.slot === room.seats.length - 1} onClick=${s.slot === room.seats.length - 1 ? null : function () { net.reorder({ fromSlot: s.slot, toSlot: s.slot + 1 }); }}>▼</button>
            </span>` : null}
            ${isHost && s.kind === 'open' ? html`<button class="btn-ghost small" onClick=${function () { net.lobbySet({ targetSlot: s.slot, seatKind: 'ai', slot: { aiLevel: 'hard' } }); }}>+ Hard AI</button>` : null}
            ${isHost && s.kind === 'open' ? html`<button class="btn-ghost small" onClick=${function () { net.lobbySet({ targetSlot: s.slot, seatKind: 'ai', slot: { aiLevel: 'easy' } }); }}>+ Easy AI</button>` : null}
            ${isHost && s.kind === 'ai' ? html`<button class="btn-ghost small" onClick=${function () { net.lobbySet({ targetSlot: s.slot, seatKind: 'open' }); }}>Remove</button>` : null}
            ${isHost && s.kind === 'human' && s.slot !== room.youSlot ? html`<button class="btn-ghost small danger" title=${'Remove ' + s.name} onClick=${function () { if (window.confirm('Remove ' + s.name + ' from the room?')) net.kick({ targetSlot: s.slot }); }}>Kick</button>` : null}
          </div>`;
        })}
      </div>
      <div class="lobby-config op-panel">
        <label class="op-label">Map</label>
        ${isHost
          ? html`<div class="map-pick-row">
            <select class="txt" value=${room.mapId} onChange=${function (e) { net.lobbyConfig({ mapId: e.target.value }); }}>
              ${uploaded ? html`<option value=${room.mapId}>${room.mapName} (uploaded)</option>` : null}
              <optgroup label="Built-in">
                ${D.MAP_LIST.map(function (m) { return html`<option key=${m.id} value=${m.id}>${m.name}</option>`; })}
              </optgroup>
              ${customMaps.mine.length ? html`<optgroup label="My maps">${customMaps.mine.map(function (m) { return html`<option key=${m.id} value=${'custom:' + m.id}>${m.name}${m.isPublic ? ' 🌍' : ''}</option>`; })}</optgroup>` : null}
              ${customMaps.public.length ? html`<optgroup label="Community">${customMaps.public.map(function (m) { return html`<option key=${m.id} value=${'custom:' + m.id}>${m.name}${m.ownerName ? ' · ' + m.ownerName : ''}</option>`; })}</optgroup>` : null}
            </select>
            <label class="btn-ghost small map-upload" title="Upload a map .json file for this room"><input type="file" accept=".json,application/json" onChange=${onUploadMap} />⬆ Upload map file</label>
          </div>`
          : html`<div class="txt ro-field">${room.mapName || (D.MAPS[room.mapId] || {}).name || room.mapId}</div>`}
        <div class="cfg-header">
          <span class="op-label">Game settings${isHost ? '' : ' (host controls these)'}</span>
          <button class="btn-ghost small" onClick=${function () { setShowCfg(!showCfg); }}>${showCfg ? 'Hide ▲' : (isHost ? 'Customize ▼' : 'View ▼')}</button>
        </div>
        ${showCfg
          ? html`<${GameSettingsPanel} cfg=${viewCfg} mapId=${room.mapId} readOnly=${!isHost} onChange=${isHost ? pushCfg : function () {}} />`
          : html`<div class="note small">${cfgSummary(viewCfg)}.${isHost ? ' Click Customize to change.' : ''}</div>`}
        ${isHost && authed ? html`<div class="preset-row">
          <select class="txt" value="" onChange=${function (e) { if (e.target.value) loadPreset(e.target.value); }}>
            <option value="">${(presets && presets.length) ? 'Load a preset…' : 'No saved presets'}</option>
            ${(presets || []).map(function (p) { return html`<option key=${p.id} value=${p.id}>${p.name}</option>`; })}
          </select>
          <button class="btn-ghost small" onClick=${savePreset}>💾 Save preset</button>
        </div>` : null}
        <label class="cfg-toggle ai-takeover">
          <input type="checkbox" checked=${aiTakeover} disabled=${!isHost}
            onChange=${isHost ? function (e) { net.lobbyConfig({ aiTakeover: e.target.checked }); } : null} />
          <span>If a player disconnects, let the AI take over their turns${aiTakeover ? '' : ' (otherwise the game waits for them)'}</span>
        </label>
        <label class="cfg-toggle allow-spectators">
          <input type="checkbox" checked=${allowSpectators} disabled=${!isHost}
            onChange=${isHost ? function (e) { net.lobbyConfig({ allowSpectators: e.target.checked }); } : null} />
          <span>Let anyone with the room code watch the game${allowSpectators ? '' : ' (spectators are turned off)'}</span>
        </label>
      </div>
      <label class="cfg-toggle">
        <input type="checkbox" checked=${confirmActions} onChange=${function (e) { toggleConfirm(e.target.checked); }} />
        <span>Ask to confirm my actions (this device only)</span>
      </label>
      <div class="lobby-actions">
        ${mySeat && mySeat.kind === 'human' ? html`<button class=${'btn-primary' + (mySeat.ready ? ' ready-on' : '')} onClick=${function () { net.lobbySet({ slot: { ready: !mySeat.ready } }); }}>${mySeat.ready ? '✅ Ready' : 'Ready up'}</button>` : null}
        ${isHost ? html`<button class="btn-primary big" disabled=${!canStart} onClick=${function () { net.start(); }}>Start game</button>` : html`<span class="note small">Waiting for the host to start…</span>`}
        ${isHost && lobbyMode === '2v2' && !teamsOk ? html`<span class="note small">🅰🅱 2v2 needs exactly 4 players (Team A = seats 1 & 4, Team B = seats 2 & 3).</span>` : null}
        <button class="btn-ghost small" onClick=${props.onLeave}>Leave</button>
      </div>
    </div>`;
  }

  function OnlineGame(props) {
    var netRef = useRef(null);
    var _conn = useState('connecting'); var conn = _conn[0], setConn = _conn[1];
    var _room = useState(null); var room = _room[0], setRoom = _room[1];
    var _game = useState(null); var game = _game[0], setGame = _game[1];
    var _err = useState(null); var err = _err[0], setErr = _err[1];

    useEffect(function () {
      var net = new window.GGNet();
      netRef.current = net;
      var leaving = false, retry = null;
      function tryConnect() { net.connect().catch(function () { setConn('offline'); if (!leaving) retry = setTimeout(tryConnect, 1500); }); }
      var off = net.on(function (msg) {
        if (msg.t === '_open') {
          setConn('online');
          var acc = loadAuth();                          // re-authenticate the socket if signed in
          if (acc && acc.accessToken) net.send({ t: 'auth', token: acc.accessToken });
          var s = loadSession();                         // refresh / reconnect -> resume the seat
          if (s && s.code && s.token) net.joinRoom({ code: s.code, resumeToken: s.token });
          return;
        }
        if (msg.t === '_closed') { setConn('offline'); if (!leaving) retry = setTimeout(tryConnect, 900); return; }
        if (msg.t === 'room') { setRoom(msg); setErr(null); if (msg.youToken) saveSession({ code: msg.code, token: msg.youToken }); return; }
        if (msg.t === 'state' || msg.t === 'step') { setGame(msg.game); return; }
        if (msg.t === 'ended') { return; }              // winner is already in the game state
        if (msg.t === 'error') {
          setErr(msg.code === 'kicked' ? 'The host removed you from the room.' : (msg.msg || msg.code));
          if (msg.code === 'cannot_resume' || msg.code === 'no_such_room' || msg.code === 'kicked') { clearSession(); setRoom(null); setGame(null); }
          return;
        }
      });
      tryConnect();
      return function () { leaving = true; if (retry) clearTimeout(retry); off(); net.close(); };
    }, []);

    function onCreate(opts) { setErr(null); netRef.current.createRoom(opts); }
    function onJoin(opts) { setErr(null); netRef.current.joinRoom(opts); }
    function leaveToMenu() { clearSession(); if (netRef.current) { netRef.current.leave(); netRef.current.close(); } props.onQuit(); }

    // playing (or ended): hand the authoritative game to the shared Game view
    if (room && room.status !== 'lobby' && game) {
      var mySeat = room.seats[room.youSlot];
      var youPlayerId = mySeat ? mySeat.playerId : null;
      return html`<${Game} net=${netRef.current} game=${hydrateAvatars(game, room)} youPlayerId=${youPlayerId} roomCode=${room.code} onQuit=${leaveToMenu} />`;
    }
    if (room && room.status === 'lobby') {
      return html`<${Lobby} room=${room} net=${netRef.current} conn=${conn} error=${err} onLeave=${leaveToMenu} />`;
    }
    return html`<${OnlineSetup} conn=${conn} error=${err} onCreate=${onCreate} onJoin=${onJoin} onBack=${props.onQuit} />`;
  }

  // ===================================================================
  //  MAP MAKER (§15.1) — draw a board, validate it live, save/load/share, test-play locally.
  // ===================================================================
  var MM_X0 = -3, MM_X1 = 23, MM_Y0 = -3, MM_Y1 = 23;   // editable grid range (cells)
  function keyXY(x, y) { return x + ',' + y; }
  function slugId() { return 'draft-' + Math.random().toString(36).slice(2, 8); }
  // Build the grid cells as a SINGLE flat, row-major array (never nested arrays): React reorders
  // DOM nodes across keyless nested arrays, which shears the CSS-grid auto-flow. One flat list
  // with globally-unique keys keeps DOM order == visual order.
  function gridCells(rows, cols, render) {
    var out = [];
    for (var yi = 0; yi < rows.length; yi++) for (var xi = 0; xi < cols.length; xi++) out.push(render(cols[xi], rows[yi]));
    return out;
  }

  function MapMaker(props) {
    var _paths = useState(function () { return [{ waypoints: [], closed: false }]; });
    var paths = _paths[0], setPaths = _paths[1];
    var _active = useState(0); var active = _active[0], setActive = _active[1];
    var _start = useState(null); var start = _start[0], setStart = _start[1];
    var _cps = useState([]); var cps = _cps[0], setCps = _cps[1];
    var _name = useState('My Garden'); var name = _name[0], setName = _name[1];
    var _blurb = useState(''); var blurb = _blurb[0], setBlurb = _blurb[1];
    var _reqCp = useState(true); var reqCp = _reqCp[0], setReqCp = _reqCp[1];
    var _mode = useState('path'); var mode = _mode[0], setMode = _mode[1];
    var _editId = useState(null); var editId = _editId[0], setEditId = _editId[1];
    var _pub = useState(false); var isPublic = _pub[0], setIsPublic = _pub[1];
    var _mine = useState([]); var mine = _mine[0], setMine = _mine[1];
    var _pubList = useState([]); var pubList = _pubList[0], setPubList = _pubList[1];
    var _msg = useState(null); var msg = _msg[0], setMsg = _msg[1];
    var _showJson = useState(false); var showJson = _showJson[0], setShowJson = _showJson[1];
    var _help = useState(true); var help = _help[0], setHelp = _help[1];

    function refresh() { api('GET', '/maps').then(function (r) { if (r.status === 200) { setMine(r.json.mine); setPubList(r.json.public); } }); }
    useEffect(function () { refresh(); }, []);

    // Build the map JSON from the editor state; validate with the SAME builder the engine uses.
    var okPaths = paths.filter(function (p) { return p.waypoints.length >= 2; });
    var json = { id: editId || slugId(), name: name || 'Untitled', blurb: blurb, requireCheckpoints: reqCp, start: start, checkpoints: cps, paths: okPaths };
    var built = null, error = null;
    if (!start) error = 'Click “Start” then a cell to place the start tile.';
    else if (okPaths.length < 1) error = 'Draw at least one path (a path needs 2+ points).';
    else { try { built = window.GGMaps.buildMap(json); } catch (e) { error = String((e && e.message) || e); } }
    if (built) {
      var st = built.tiles.filter(function (t) { return t.id === built.start; })[0];
      if (!st || !st.out.length) { error = 'The start tile has no outgoing road — make the track a loop.'; built = null; }
    }

    // road + plot overlays for the grid
    var roadSet = {};
    paths.forEach(function (p) { if (p.waypoints.length >= 2) { try { window.GGMaps.expandWaypoints(p.waypoints, p.closed).forEach(function (c) { roadSet[keyXY(c[0], c[1])] = true; }); } catch (e) {} } });
    var plotSet = {};
    if (built) built.plots.forEach(function (pl) { plotSet[keyXY(pl.x, pl.y)] = true; });
    var cpSet = {}; cps.forEach(function (c) { cpSet[keyXY(c[0], c[1])] = true; });
    var wpNum = {};   // waypoint order labels for the ACTIVE path
    (paths[active] ? paths[active].waypoints : []).forEach(function (w, i) { wpNum[keyXY(w[0], w[1])] = i + 1; });
    // one-way direction arrows: for each road cell, which way the token leaves it (§15.1 UX)
    var arrow = {};
    function dirArrow(a, c) { if (c[0] > a[0]) return '→'; if (c[0] < a[0]) return '←'; if (c[1] > a[1]) return '↓'; if (c[1] < a[1]) return '↑'; return ''; }
    paths.forEach(function (p) {
      if (p.waypoints.length < 2) return;
      try {
        var cells = window.GGMaps.expandWaypoints(p.waypoints, p.closed);
        for (var i = 0; i < cells.length - 1; i++) arrow[keyXY(cells[i][0], cells[i][1])] = dirArrow(cells[i], cells[i + 1]);
        if (p.closed && cells.length > 1) arrow[keyXY(cells[cells.length - 1][0], cells[cells.length - 1][1])] = dirArrow(cells[cells.length - 1], cells[0]);
      } catch (e) {}
    });
    var MODE_HINT = { path: 'Click cells to lay a straight one-way road; click a corner to turn.',
      start: 'Click a road cell to set the 🏁 start (where everyone begins a lap).',
      checkpoint: 'Click road cells to place ⛳ checkpoints (toggle to remove).',
      erase: 'Click a road point, start, or checkpoint to remove it.' };

    function setActivePath(fn) { setPaths(paths.map(function (p, i) { return i === active ? fn(p) : p; })); }
    function onCell(x, y) {
      if (mode === 'start') { setStart([x, y]); return; }
      if (mode === 'checkpoint') {
        setCps(cpSet[keyXY(x, y)] ? cps.filter(function (c) { return !(c[0] === x && c[1] === y); }) : cps.concat([[x, y]]));
        return;
      }
      if (mode === 'erase') {
        if (start && start[0] === x && start[1] === y) { setStart(null); return; }
        if (cpSet[keyXY(x, y)]) { setCps(cps.filter(function (c) { return !(c[0] === x && c[1] === y); })); return; }
        setActivePath(function (p) { return { waypoints: p.waypoints.filter(function (w) { return !(w[0] === x && w[1] === y); }), closed: p.closed }; });
        return;
      }
      // path mode: append a waypoint (must stay axis-aligned with the previous point)
      var cur = paths[active] || { waypoints: [], closed: false };
      var last = cur.waypoints[cur.waypoints.length - 1];
      if (last && last[0] === x && last[1] === y) return;                 // ignore repeat
      if (last && last[0] !== x && last[1] !== y) { setMsg('Points must share a row or column (roads are straight).'); setTimeout(function () { setMsg(null); }, 2200); return; }
      setActivePath(function (p) { return { waypoints: p.waypoints.concat([[x, y]]), closed: p.closed }; });
    }

    function newPath() { var np = paths.concat([{ waypoints: [], closed: false }]); setPaths(np); setActive(np.length - 1); setMode('path'); }
    function undoPoint() { setActivePath(function (p) { return { waypoints: p.waypoints.slice(0, -1), closed: p.closed }; }); }
    function delActivePath() { if (paths.length <= 1) { setPaths([{ waypoints: [], closed: false }]); setActive(0); return; } var np = paths.filter(function (_, i) { return i !== active; }); setPaths(np); setActive(Math.max(0, active - 1)); }
    function toggleClosed() { setActivePath(function (p) { return { waypoints: p.waypoints, closed: !p.closed }; }); }

    function loadRecord(rec, owned) {
      var j = rec.json || {};
      setPaths((j.paths && j.paths.length ? j.paths.map(function (p) { return { waypoints: (p.waypoints || []).map(function (w) { return [w[0], w[1]]; }), closed: !!p.closed }; }) : [{ waypoints: [], closed: false }]));
      setActive(0);
      setStart(j.start ? [j.start[0], j.start[1]] : null);
      setCps((j.checkpoints || []).map(function (c) { return [c[0], c[1]]; }));
      setName(owned ? rec.name : rec.name + ' (copy)');
      setBlurb(j.blurb || '');
      setReqCp(j.requireCheckpoints !== false);
      setEditId(owned ? rec.id : null);          // editing someone else's public map saves a new copy
      setIsPublic(owned ? !!rec.isPublic : false);
      setMsg('Loaded “' + rec.name + '”.'); setTimeout(function () { setMsg(null); }, 2000);
    }
    function onPick(id) {
      if (!id) return;
      var owned = mine.filter(function (m) { return m.id === id; })[0];
      if (owned) return loadRecord(owned, true);
      var p = pubList.filter(function (m) { return m.id === id; })[0];
      if (p) return loadRecord(p, false);
    }
    function newMap() { setPaths([{ waypoints: [], closed: false }]); setActive(0); setStart(null); setCps([]); setName('My Garden'); setBlurb(''); setReqCp(true); setEditId(null); setIsPublic(false); setMode('path'); }

    function save() {
      if (!built) { setMsg('Fix the map before saving: ' + error); return; }
      var body = { name: name, json: json, isPublic: isPublic };
      if (editId) {
        api('PATCH', '/maps/' + editId, body).then(function (r) {
          if (r.status === 200) { setMsg('Saved.'); refresh(); } else setMsg('Save failed: ' + (r.json.msg || r.json.error));
        });
      } else {
        api('POST', '/maps', body).then(function (r) {
          if (r.status === 201) { setEditId(r.json.map.id); setMsg('Saved “' + r.json.map.name + '”.'); refresh(); } else setMsg('Save failed: ' + (r.json.msg || r.json.error));
        });
      }
    }
    function del() {
      if (!editId) { newMap(); return; }
      if (!window.confirm('Delete this map permanently?')) return;
      api('DELETE', '/maps/' + editId).then(function (r) { if (r.status === 200) { setMsg('Deleted.'); newMap(); refresh(); } });
    }
    function importJson(text) {
      try { var j = JSON.parse(text); loadRecord({ name: j.name || 'Imported', json: j, isPublic: false }, false); setEditId(null); }
      catch (e) { setMsg('That is not valid JSON.'); }
    }
    // Save the current map to a .json file on disk (share it, back it up, upload it in a room).
    function downloadJson() {
      var slug = (name || 'map').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'map';
      var blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a'); a.href = url; a.download = slug + '.json';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 0);
      setMsg('Downloaded ' + slug + '.json'); setTimeout(function () { setMsg(null); }, 2000);
    }
    function uploadFile(e) {
      var f = e.target.files && e.target.files[0]; e.target.value = '';
      if (!f) return;
      var r = new FileReader(); r.onload = function () { importJson(String(r.result)); }; r.readAsText(f);
    }
    function testPlay() { if (!built) { setMsg('Fix the map before test-playing.'); return; } props.onTestPlay(json); }

    var rows = [];
    for (var yy = MM_Y0; yy <= MM_Y1; yy++) rows.push(yy);
    var cols = [];
    for (var xx = MM_X0; xx <= MM_X1; xx++) cols.push(xx);

    return html`<div class="setup mapmaker">
      <div class="mm-head">
        <h1 class="title">🛠 Map maker</h1>
        <button class="btn-ghost small" onClick=${props.onBack}>← Back to menu</button>
      </div>
      <div class="mm-help">
        <button class="mm-help-toggle" onClick=${function () { setHelp(!help); }}>${help ? '▾' : '▸'} How to use the map maker</button>
        ${help ? html`<ol class="mm-steps">
          <li><strong>Place the start.</strong> Click <em>🏁 Start</em>, then click a cell — that is where every lap begins.</li>
          <li><strong>Draw a road.</strong> Click <em>✏️ Draw road</em>, then click cells one by one. Each click adds a point; the road runs <em>straight</em> between points, so click a cell in the same row or column, and click a corner to turn. Roads are <strong>one-way</strong> in the order you click (arrows show the flow).</li>
          <li><strong>Make it a loop.</strong> To race, the track must return to the start. Either end a road back on the start cell, or tick <em>“Loop back to first point”</em>.</li>
          <li><strong>Branch (optional).</strong> Click <em>+ New road</em> to start another road. Two roads that leave the same cell make a <em>fork</em>; keep both lanes the same length so neither is a shortcut.</li>
          <li><strong>Add checkpoints.</strong> Click <em>⛳ Checkpoint</em> and click road cells. A lap only counts once every checkpoint is visited.</li>
          <li><strong>Check & play.</strong> The status turns green when the map is valid. <em>💾 Save</em> it, <em>▶️ Test play</em> locally, or tick <em>🌍 Share publicly</em> so friends can pick it online.</li>
        </ol>` : null}
      </div>
      ${msg ? html`<div class="note small mm-msg">${msg}</div>` : null}
      <div class="mm-body">
        <div class="mm-tools op-panel">
          <div class="mm-modes">
            ${[['path', '✏️ Draw road'], ['start', '🏁 Start'], ['checkpoint', '⛳ Checkpoint'], ['erase', '🧽 Erase']].map(function (m) {
              return html`<button key=${m[0]} class=${'btn-ghost small' + (mode === m[0] ? ' on' : '')} onClick=${function () { setMode(m[0]); }}>${m[1]}</button>`;
            })}
          </div>
          <div class="mm-path-row">
            <label class="op-label">Roads (${paths.length})</label>
            <select class="txt" value=${active} onChange=${function (e) { setActive(Number(e.target.value)); setMode('path'); }}>
              ${paths.map(function (p, i) { return html`<option key=${i} value=${i}>Road ${i + 1} — ${p.waypoints.length} pts${p.closed ? ' (loop)' : ''}</option>`; })}
            </select>
            <div class="mm-path-btns">
              <button class="btn-ghost small" onClick=${newPath}>+ New road</button>
              <button class="btn-ghost small" onClick=${undoPoint}>↩ Undo point</button>
              <button class="btn-ghost small" onClick=${delActivePath}>🗑 Road</button>
              <label class="cfg-toggle mini"><input type="checkbox" checked=${paths[active] ? paths[active].closed : false} onChange=${toggleClosed} /><span>Loop back to first point</span></label>
            </div>
          </div>
          <div class="mm-meta">
            <label class="op-label">Name</label>
            <input class="txt" value=${name} maxLength=${60} onInput=${function (e) { setName(e.target.value); }} />
            <label class="op-label">Blurb</label>
            <input class="txt" value=${blurb} maxLength=${120} onInput=${function (e) { setBlurb(e.target.value); }} />
            <label class="cfg-toggle mini"><input type="checkbox" checked=${reqCp} onChange=${function (e) { setReqCp(e.target.checked); }} /><span>A lap needs every checkpoint</span></label>
            <label class="cfg-toggle mini"><input type="checkbox" checked=${isPublic} onChange=${function (e) { setIsPublic(e.target.checked); }} /><span>🌍 Share publicly (others can play it)</span></label>
          </div>
          <div class="mm-status ${built ? 'ok' : 'bad'}">
            ${built ? html`✓ Valid — ${built.tiles.length} tiles · ${built.plots.length} plots · ${built.checkpoints.length} ⛳` : html`⚠️ ${error}`}
          </div>
          <div class="mm-save-row">
            <button class="btn-primary" disabled=${!built} onClick=${save}>💾 ${editId ? 'Save' : 'Save new'}</button>
            <button class="btn-ghost small" onClick=${testPlay} disabled=${!built}>▶️ Test play</button>
            <button class="btn-ghost small" onClick=${newMap}>✨ New</button>
            <button class="btn-ghost small" onClick=${del}>🗑 Delete</button>
          </div>
          <div class="mm-load-row">
            <label class="op-label">Open a saved map</label>
            <select class="txt" value="" onChange=${function (e) { onPick(e.target.value); e.target.value = ''; }}>
              <option value="">Choose a map…</option>
              ${mine.length ? html`<optgroup label="My maps">${mine.map(function (m) { return html`<option key=${m.id} value=${m.id}>${m.name}${m.isPublic ? ' 🌍' : ''}</option>`; })}</optgroup>` : null}
              ${pubList.length ? html`<optgroup label="Community">${pubList.map(function (m) { return html`<option key=${m.id} value=${m.id}>${m.name}${m.ownerName ? ' · ' + m.ownerName : ''}</option>`; })}</optgroup>` : null}
            </select>
          </div>
          <div class="mm-file-row">
            <button class="btn-ghost small" onClick=${downloadJson}>⬇ Download .json</button>
            <label class="btn-ghost small mm-upload" title="Load a map .json file from your computer"><input type="file" accept=".json,application/json" onChange=${uploadFile} />⬆ Upload .json</label>
            <button class="btn-ghost small" onClick=${function () { setShowJson(!showJson); }}>${showJson ? 'Hide JSON' : '{ } JSON'}</button>
          </div>
          <p class="note small mm-file-note">Download your map to a file to back it up or share it, then <strong>Upload map file</strong> in a room lobby to play it — no account save needed.</p>
          ${showJson ? html`<textarea class="txt mm-json" spellcheck="false" onInput=${function (e) { e.target._v = e.target.value; }}
              onBlur=${function (e) { if (e.target.value && e.target.value !== JSON.stringify(json)) importJson(e.target.value); }}>${JSON.stringify(json, null, 1)}</textarea>` : null}
        </div>
        <div class="mm-grid-col">
          <div class="mm-hint"><strong>${mode === 'path' ? '✏️ Draw road' : mode === 'start' ? '🏁 Start' : mode === 'checkpoint' ? '⛳ Checkpoint' : '🧽 Erase'}:</strong> ${MODE_HINT[mode]}</div>
          <div class="mm-grid-wrap">
            <div class="mm-grid" style=${{ gridTemplateColumns: 'repeat(' + cols.length + ', 22px)' }}>
              ${gridCells(rows, cols, function (x, y) {
                var k = keyXY(x, y);
                var isStart = start && start[0] === x && start[1] === y;
                // NB: cell-state classes are namespaced (mm-*) so they never collide with the game
                // board's generic classes (.plot/.tile are position:absolute — that shears the grid).
                var cls = 'mm-cell';
                if (x === 0 || y === 0) cls += ' mm-axis';
                if (x === 0 && y === 0) cls += ' mm-origin';
                if (roadSet[k]) cls += ' mm-road';
                if (plotSet[k]) cls += ' mm-plot';
                if (isStart) cls += ' mm-start';
                else if (cpSet[k]) cls += ' mm-cp';
                if (wpNum[k]) cls += ' mm-wp';
                var isArrow = !isStart && !cpSet[k] && !wpNum[k] && roadSet[k] && arrow[k];
                if (isArrow) cls += ' mm-arrow';
                var label = isStart ? '🏁' : (cpSet[k] ? '⛳' : (wpNum[k] ? wpNum[k] : (isArrow ? arrow[k] : '')));
                return html`<div key=${k} class=${cls} title=${x + ',' + y} onClick=${function () { onCell(x, y); }}>${label}</div>`;
              })}
            </div>
            ${(!start && okPaths.length === 0) ? html`<div class="mm-empty">Pick <strong>🏁 Start</strong>, then click a cell to begin.<br/>Then <strong>✏️ Draw road</strong> and click cells to lay your track.</div>` : null}
          </div>
          <div class="mm-legend">
            <span><span class="lg sw-start"></span> start</span>
            <span><span class="lg sw-cp"></span> checkpoint</span>
            <span><span class="lg sw-road"></span> road (arrows = one-way)</span>
            <span><span class="lg sw-plot"></span> buildable plot</span>
          </div>
        </div>
      </div>
    </div>`;
  }

  // Spectator flow (§15.2): own connection, but no seat — enter a code, then render the shared
  // Game view read-only from the server's broadcasts. No session is saved (viewers don't resume).
  function SpectateGame(props) {
    var netRef = useRef(null);
    var _conn = useState('connecting'); var conn = _conn[0], setConn = _conn[1];
    var _code = useState(''); var code = _code[0], setCode = _code[1];
    var _watching = useState(false); var watching = _watching[0], setWatching = _watching[1];
    var _room = useState(null); var room = _room[0], setRoom = _room[1];
    var _game = useState(null); var game = _game[0], setGame = _game[1];
    var _err = useState(null); var err = _err[0], setErr = _err[1];
    var watchRef = useRef({ watching: false, code: '' });   // mirror for the _open handler (re-watch on reconnect)

    useEffect(function () {
      var net = new window.GGNet();
      netRef.current = net;
      var leaving = false, retry = null;
      function tryConnect() { net.connect().catch(function () { setConn('offline'); if (!leaving) retry = setTimeout(tryConnect, 1500); }); }
      var off = net.on(function (msg) {
        if (msg.t === '_open') {
          setConn('online');
          var acc = loadAuth(); if (acc && acc.accessToken) net.send({ t: 'auth', token: acc.accessToken });
          if (watchRef.current.watching && watchRef.current.code) net.spectate({ code: watchRef.current.code });
          return;
        }
        if (msg.t === '_closed') { setConn('offline'); if (!leaving) retry = setTimeout(tryConnect, 900); return; }
        if (msg.t === 'room') { setRoom(msg); setErr(null); return; }
        if (msg.t === 'state' || msg.t === 'step') { setGame(msg.game); return; }
        if (msg.t === 'ended') { return; }
        if (msg.t === 'error') {
          setErr(msg.msg || msg.code);
          if (['no_such_room', 'not_watchable', 'spectate_disabled', 'room_closed'].indexOf(msg.code) >= 0) {
            watchRef.current = { watching: false, code: watchRef.current.code }; setWatching(false); setRoom(null); setGame(null);
          }
          return;
        }
      });
      tryConnect();
      return function () { leaving = true; if (retry) clearTimeout(retry); off(); net.close(); };
    }, []);

    function watch() {
      var c = code.trim().toUpperCase(); if (c.length < 5) return;
      setErr(null); watchRef.current = { watching: true, code: c }; setWatching(true);
      netRef.current.spectate({ code: c });
    }
    function stop() { if (netRef.current) netRef.current.unspectate(); watchRef.current = { watching: false, code: '' }; props.onQuit(); }

    if (watching && room && room.status !== 'lobby' && game) {
      return html`<${Game} net=${netRef.current} game=${hydrateAvatars(game, room)} youPlayerId=${null} spectator=${true} spectators=${room.spectators} roomCode=${room.code} onQuit=${stop} />`;
    }
    var connecting = conn !== 'online';
    return html`<div class="setup online-setup spectate-setup">
      <h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle">Spectate · watch a live game with its room code</p>
      <div class=${'conn-status ' + (connecting ? (conn === 'offline' ? 'off' : 'wait') : 'on')}>
        <span class="conn-dot"></span>${connecting ? (conn === 'offline' ? 'Disconnected — retrying…' : 'Connecting to server…') : 'Connected'}
      </div>
      ${err ? html`<div class="note warn">${err}</div>` : null}
      <div class="op-panel">
        <h3>Watch a game</h3>
        <p class="op-hint">Enter the 5-letter code of a game in progress.</p>
        <label class="op-label">Room code</label>
        <input class="txt code-input" value=${code} maxLength=${5} placeholder="ABCDE"
          onInput=${function (e) { setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '')); }} />
        <button class="btn-primary big op-action" disabled=${connecting || code.length < 5} onClick=${watch}>👁 Watch</button>
        ${watching && !err ? html`<div class="note small">Connecting to the game…</div>` : null}
      </div>
      <button class="btn-ghost small" onClick=${props.onQuit}>← Back to menu</button>
    </div>`;
  }

  function HomeMenu(props) {
    var auth = loadAuth(); var me = (auth && auth.user) || {};
    var choices = [
      { mode: 'local', icon: '🛋️', label: 'Local hotseat', blurb: 'Pass one device around the table.', primary: true },
      { mode: 'online', icon: '🌐', label: 'Online multiplayer', blurb: 'Play from separate devices with a room code.', primary: true },
      { mode: 'watch', icon: '👁', label: 'Watch a game', blurb: 'Spectate a live game with its code.' },
      { mode: 'maker', icon: '🛠', label: 'Map maker', blurb: 'Build & share your own boards.' }
    ];
    return html`<div class="setup home">
      <div class="home-topbar">
        <button class="acc-chip" onClick=${function () { props.onPick('account'); }} title="Your account">
          <span class="acc-avatar tiny" style=${{ background: 'var(--primary-tint)' }}>${avatarInner(me.avatar || '🌱')}</span>
          <span>${me.displayName || 'Account'}</span>
        </button>
        <button class="acc-chip home-help" onClick=${props.onHelp} title="How to play">❓ How to play</button>
      </div>
      <h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle">Race your sprout through a gauntlet of rival plant-forts.</p>
      <div class="home-choices">
        ${choices.map(function (c) {
          return html`<button key=${c.mode} class=${'home-card' + (c.primary ? ' primary' : '')} onClick=${function () { props.onPick(c.mode); }}>
            <span class="hc-icon">${c.icon}</span>
            <span class="hc-label">${c.label}</span>
            <span class="hc-blurb">${c.blurb}</span>
          </button>`;
        })}
      </div>
    </div>`;
  }

  // ===================================================================
  //  APP
  // ===================================================================
  function App() {
    var _s = useState(null); var game = _s[0], setGame = _s[1];
    var _l = useState(false); var loaded = _l[0], setLoaded = _l[1];
    var _e = useState(null); var err = _e[0], setErr = _e[1];
    var _auth = useState(0); var authTick = _auth[0], setAuthTick = _auth[1];   // bump to re-read login state
    // resume straight into the online flow if a live session token is saved (refresh mid-game)
    var _mode = useState(loadSession() ? 'online' : 'home'); var mode = _mode[0], setMode = _mode[1];   // home | local | online | account
    var _guide = useState(false); var showGuide = _guide[0], setShowGuide = _guide[1];
    useEffect(function () {
      window.GGMaps.loadMaps().then(function () { setLoaded(true); })
        .catch(function (e) { setErr(String(e && e.message || e)); });
    }, []);
    // First visit ever: pop the How-to-Play guide once (only after maps load & the player is
    // logged in, so it doesn't fight the boot/auth screens). Reopenable from the ❓ buttons.
    useEffect(function () {
      if (loaded && loadAuth() && !loadSeenGuide()) setShowGuide(true);
    }, [loaded, authTick]);
    function closeGuide() { saveSeenGuide(); setShowGuide(false); }
    function start(mapId, players, laps, overrides) {
      var ps = players;
      // Randomize turn order if enabled — each player keeps their name/colour/avatar, only the
      // order (and thus who goes first) is shuffled. Offline uses Math.random (no replay needs).
      if (overrides && overrides.randomOrder && overrides.gameMode !== '2v2' && players.length > 1) {
        ps = players.slice();
        for (var i = ps.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = ps[i]; ps[i] = ps[j]; ps[j] = t; }
      }
      var g = E.createGame(mapId, ps, laps, overrides); g = E.runUpkeep(g); setGame(g);
    }
    // Test-play a map from the Map maker: register the built board under a scratch id and drop
    // straight into a local hotseat game with two players (§15.1).
    function testPlayMap(json) {
      var built = window.GGMaps.buildMap(json); built.id = '__draft'; D.MAPS['__draft'] = built;
      var players = [0, 1].map(function (i) { var b = D.PLAYERS[i]; return { name: b.name, color: b.color, accent: b.accent, avatar: b.avatar, kind: 'human' }; });
      start('__draft', players, D.CONFIG.defaultTargetLaps);
      setMode('local');
    }
    if (err) return html`<div class="setup boot"><h1 class="title">🌱 Garden Gauntlet</h1>
      <div class="op-panel"><div class="note warn">Could not load maps: ${err}<br /><br />
      Map data lives in <strong>public/maps/*.json</strong> and is fetched over HTTP —
      start the server with <strong>npm start</strong> and open http://localhost:3000
      (opening index.html straight from disk blocks the fetch).</div></div></div>`;
    if (!loaded) return html`<div class="setup boot"><h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle loading-dots">Loading maps<span>.</span><span>.</span><span>.</span></p></div>`;

    // Login is required up front (§8). Everything else is behind it.
    if (!loadAuth()) return html`<${AuthGate} onAuthed=${function () { setAuthTick(authTick + 1); setMode('home'); }} />`;

    // Account page: edit profile, view history, log out.
    if (mode === 'account') return html`<${AccountPage} onBack=${function () { setMode('home'); }}
      onChanged=${function () { setAuthTick(authTick + 1); }}
      onLogout=${function () { clearSession(); setGame(null); setMode('home'); setAuthTick(authTick + 1); }} />`;

    // Online multiplayer flow (own connection + lobby, then the shared Game view).
    if (mode === 'online') return html`<${OnlineGame} onQuit=${function () { setMode('home'); }} />`;

    // Spectator flow (own connection, no seat) — watch a live game read-only.
    if (mode === 'watch') return html`<${SpectateGame} onQuit=${function () { setMode('home'); }} />`;

    // Map maker (§15.1): build a board, then optionally test-play it locally.
    if (mode === 'maker') return html`<${MapMaker} onBack=${function () { setMode('home'); }} onTestPlay=${testPlayMap} />`;

    // Local hotseat: setup screen, then the Game driven by the in-browser engine.
    if (mode === 'local') {
      if (!game) return html`<${Setup} onStart=${start} onBack=${function () { setMode('home'); }} />`;
      return html`<${Game} initial=${game} onQuit=${function () { setGame(null); }} />`;
    }
    return html`<${React.Fragment}>
      <${HomeMenu} onPick=${function (m) { setMode(m); }} onHelp=${function () { setShowGuide(true); }} />
      ${showGuide ? html`<${HowToPlay} onClose=${closeGuide} />` : null}
    <//>`;
  }

  ReactDOM.createRoot(document.getElementById('root')).render(html`<${App} />`);
})();
