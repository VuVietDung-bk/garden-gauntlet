/* Garden Gauntlet — React UI (htm, no build step). Drives window.GGEngine. */
(function () {
  'use strict';
  var html = htm.bind(React.createElement);
  var useState = React.useState;
  var useEffect = React.useEffect;
  var useRef = React.useRef;
  var D = window.GGData;
  var Profiles=window.GGBotProfiles;
  var E = window.GGEngine;
  var AI = window.GGAI;
  var Replay = window.GGReplay;
  var Appearance = window.GGAppearance;
  var Campaign = window.GGCampaign;
  var AI_DELAY = 600;        // fixed pace for computer turns, so they stay watchable
  // Safety valve against a hang, NOT a rule — it must sit above the longest honest turn or
  // it silently robs the AI of its last builds. A rich late game on the largest map spends
  // 14 (one economy plant, then one of every other type its recharge allows).
  var AI_MAX_ACTIONS = 40;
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
  // Summary stats are a device preference, kept separately for each game mode.
  function loadPlayerStatPref(mode) {
    try {
      var value = window.localStorage.getItem('gg_player_stat_' + mode);
      if (['hp', 'sun', 'laps'].indexOf(value) >= 0) return value;
    } catch (e) {}
    return mode === 'survival' ? 'hp' : 'sun';
  }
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
  function Art(props) {
    var kind = props.kind || 'ui', id = props.id;
    var src = Appearance.asset(kind, id);
    var failedState = useState(null), failed = failedState[0], setFailed = failedState[1];
    var angle = props.facing ? ({ E: 0, S: 90, W: 180, N: -90 })[props.facing] : 0;
    return html`<span class=${'art art-' + kind + (props.className ? ' ' + props.className : '')}
      data-art=${kind + '/' + id} data-facing=${props.facing || null} aria-hidden=${props.label ? null : 'true'}
      role=${props.label ? 'img' : null} aria-label=${props.label || null}>
      ${failed === src ? html`<svg viewBox="0 0 32 32" class="art-fallback" aria-hidden="true"><path d="M16 28V14M16 20Q2 20 5 7Q19 5 16 20M16 15Q16 2 29 4Q31 17 16 15" fill="#9caf79" stroke="#294537" stroke-width="2" /></svg>`
        : html`<img src=${src} alt="" draggable="false" decoding="async" style=${angle ? { transform: 'rotate(' + angle + 'deg)' } : null} onError=${function () { setFailed(src); }} />`}
    </span>`;
  }
  var iconAssets = {};
  D.FORTRESSES.forEach(function (def) { iconAssets[def.sprite] = ['plants', def.id]; });
  D.SUPPORT_ITEMS.forEach(function (def) { iconAssets[def.icon] = ['items', def.id]; });
  [['☀️','sun'],['♥','heart'],['🍀','clover'],['🪏','shovel'],['🔨','build'],['🎒','bag'],['📖','book'],['❓','help'],['🛡','shield'],['🔁','recharge']].forEach(function (pair) { iconAssets[pair[0]] = ['ui',pair[1]]; });
  ['slow','root','poison','regen','lucky','haste','shield','rangeboost'].forEach(function (id) { iconAssets[D.EFFECTS[id].icon] = ['ui',id]; });
  function artIcon(value) { var art = value && value.kind && value.id ? [value.kind, value.id] : typeof value === 'string' && iconAssets[value]; return art ? html`<${Art} kind=${art[0]} id=${art[1]} />` : value; }
  function sunText(text) { return String(text).split('☀️').map(function (part, index) { return html`${index ? html`<${Art} id="sun" />` : null}${part}`; }); }
  function avatarInner(av, player) {
    var profile=Profiles.get(typeof av==='string'&&av.startsWith('profile:')?av.slice(8):player&&player.profileId);
    if(profile?.id==='eris'&&!isImgAvatar(av))return html`<img class="av-img" src=${profile.portrait} alt="" draggable="false" decoding="async" />`;
    if (isImgAvatar(av)) return html`<img class="av-img" src=${av} alt="" />`;
    var id = Appearance.botId(av);
    if (!id && player && player.kind === 'ai') id = Appearance.botId(Appearance.botAvatar(player.slot == null ? player.id : player.slot));
    return id ? html`<${Art} kind="bots" id=${id} />` : av;
  }
  // Read an uploaded image, crop to square and downscale to 64px -> a tiny JPEG data-URL (kept
  // small because it lives in game state / the account record). Calls cb(dataUrl).
  function cropImageFile(file, cb, onError) {
    if (!file) return;
    var reader = new FileReader();
    reader.onerror = onError || null;
    reader.onload = function () {
      var img = new Image();
      img.onerror = onError || null;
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
    if (f.protectRadius) t.push('shields ' + (f.protectRadius * 2 + 1) + '×' + (f.protectRadius * 2 + 1) + (f.shieldAll ? ' (all at once)' : ''));
    if (f.shieldHp > 1) t.push('takes ' + f.shieldHp + ' hits');
    if (f.lifespan) t.push('lasts ' + f.lifespan + ' rounds');
    if (f.resetAll) t.push('fires on planting');
    if (f.startRecharge) t.push('locked ' + f.startRecharge + ' rounds at start');
    return t;
  }
  function itemTags(it, config) {
    var t = ['target: ' + it.target];
    if (it.stockMax) t.push('stock ' + it.stockMax + ' · restock ' + it.restockEvery);
    if (it.id === 'mine') t.push((it.radius * 2 + 1) + '×' + (it.radius * 2 + 1) + ' · fuse ' + it.fuse + ' rounds');
    if (it.heal) t.push('+' + it.heal + ' HP');
    if (it.damage) t.push('dmg ' + it.damage);
    if (it.minSteps) t.push('move ' + it.minSteps + '–' + it.maxSteps);
    if (it.preRollOnly) t.push('before roll only');
    if (it.postRollOnly) t.push('after roll only');
    if (it.id === 'aegis') t.push('stack 2 to block damage');
    t.push(E.isSpammable(it, config) ? 'spammable' : '1 per turn');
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

  var mapTileIndexes = new WeakMap();
  function tileIndex(map) {
    var index = mapTileIndexes.get(map);
    if (!index) {
      index = {};
      map.tiles.forEach(function (tile) { index[tile.id] = tile; });
      mapTileIndexes.set(map, index);
    }
    return index;
  }
  function cLeft(map, x) { return (x - map.bounds.minX) * TS; }
  function cTop(map, y) { return (y - map.bounds.minY) * TS; }
  function cCx(map, x) { return cLeft(map, x) + TS / 2; }
  function cCy(map, y) { return cTop(map, y) + TS / 2; }

  // ===================================================================
  //  SETUP
  // ===================================================================
  var PLAY_CHOICES = [
    { id: 'local', label: 'Local hotseat', text: 'Pass one device around the table.' },
    { id: 'online', label: 'Online multiplayer', text: 'Create or join a room with a code.' },
    { id: 'campaign', label: 'Campaign', text: 'Explore stages, bosses and challenges.' }
  ];

  function ScreenHeader(props) {
    return html`<header class="screen-header">
      <h1 class="title" tabIndex="-1">${props.title}</h1>
      ${props.onBack ? html`<button class="btn-ghost" onClick=${props.onBack}>${props.back || 'Home'}</button>` : null}
    </header>`;
  }

  function PlayEntries(props) {
    return html`<div class="home-choices" role="group" aria-label="Choose how to play">
      ${PLAY_CHOICES.map(function (entry) {
        return html`<button key=${entry.id} class="play-entry" disabled=${props.disabled} aria-pressed=${props.choice == null ? null : props.choice === entry.id}
          onClick=${function () { props.onPick(entry.id); }}>
          <strong>${entry.label}</strong><span>${entry.text}</span>
        </button>`;
      })}
    </div>`;
  }

  function ModePicker(props) {
    return html`<fieldset class="match-fieldset">
      <legend>Game mode</legend>
      <div class="mode-options">
        ${GAME_MODES.map(function (mode) {
          return html`<label key=${mode[0]} class="pick-option">
            <input type="radio" name=${props.name} checked=${mode[0] === props.mode} disabled=${props.disabled}
              onChange=${function () { props.onChange(mode[0]); }} /> <span>${mode[1]}</span>
          </label>`;
        })}
      </div>
      <p class="field-note">${(GAME_MODES.find(function (mode) { return mode[0] === props.mode; }) || GAME_MODES[0])[2]}</p>
    </fieldset>`;
  }

  var MapThumbnail = React.memo(function MapThumbnail(props) {
    var map = props.map, byId = tileIndex(map), roads = boardRoads(map, byId);
    var bounds = map.tiles.reduce(function (b, tile) {
      var x = cCx(map, tile.x), y = cCy(map, tile.y);
      return { left: Math.min(b.left, x), top: Math.min(b.top, y), right: Math.max(b.right, x), bottom: Math.max(b.bottom, y) };
    }, { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    var view = [bounds.left - TS / 2, bounds.top - TS / 2, bounds.right - bounds.left + TS, bounds.bottom - bounds.top + TS].join(' ');
    return html`<svg class="map-thumb" viewBox=${view} aria-hidden="true">
      ${roads.map(function (edge) {
        return html`<line key=${edge.id} class="map-thumb-road" x1=${edge.x1} x2=${edge.x2} y1=${edge.y1} y2=${edge.y2} />`;
      })}
      ${roads.map(function (edge) { return html`<polygon key=${edge.id} class="map-thumb-arrow" points=${edge.arrow} />`; })}
      ${map.tiles.filter(function (tile) { return tile.kind !== 'path' || tile.out.length > 1; }).map(function (tile) {
        var x = cCx(map, tile.x), y = cCy(map, tile.y);
        if (tile.kind === 'start') return html`<rect key=${tile.id} class="map-thumb-start" x=${x - 14} y=${y - 14} width="28" height="28" />`;
        if (tile.kind === 'checkpoint') return html`<path key=${tile.id} class="map-thumb-checkpoint"
          d=${'M' + (x - 12) + ' ' + (y + 15) + 'V' + (y - 15) + 'h25l-8 10 8 10h-25'} />`;
        return html`<circle key=${tile.id} class="map-thumb-fork" cx=${x} cy=${y} r="10" />`;
      })}
    </svg>`;
  });

  function MapStats(props) {
    var map = props.map;
    var count = map.checkpoints.length, forks = map.tiles.filter(function (tile) { return tile.out.length > 1; }).length;
    return html`<span class="map-meta">${map.tiles.length} tiles · ${count} ${count === 1 ? 'checkpoint' : 'checkpoints'}
      ${forks ? ' · ' + forks + (forks === 1 ? ' fork' : ' forks') : ''}</span>`;
  }

  function MapPicker(props) {
    return html`<fieldset class="match-fieldset">
      <legend>Map</legend>
      <div class="map-cards map-choices">
        ${D.MAP_LIST.map(function (entry) {
          var map = D.MAPS[entry.id];
          return html`<label key=${entry.id} class="pick-option map-option">
            <span class="map-option-heading"><input type="radio" name=${props.name} checked=${entry.id === props.value}
              onChange=${function () { props.onChange(entry.id); }} aria-label=${entry.name} /> <strong>${entry.name}</strong></span>
            <${MapThumbnail} map=${map} /><${MapStats} map=${map} />
          </label>`;
        })}
      </div>
    </fieldset>`;
  }

  function MatchGoal(props) {
    if (props.mode === 'survival') return html`<div class="match-fieldset"><h2>Goal</h2><p class="field-note">Last player standing wins.</p></div>`;
    return html`<div class="match-fieldset match-goal-field">
      <label class="field"><span class="field-label">Laps to win</span>
        <select class="txt" value=${props.value} onChange=${function (e) { props.onChange(Number(e.target.value)); }}>
          ${Array.from({ length: 20 }, function (_, index) { return html`<option key=${index} value=${index + 1}>${index + 1}</option>`; })}
        </select>
      </label>
      <p class="field-note">${props.mode === '2v2' ? 'The first player to reach the goal wins for their team.' : 'The first player to reach the goal wins.'}</p>
    </div>`;
  }

  function botLabel(player){return player.profileId==='eris'?'Eris':difficultyName(player.aiLevel)+' AI';}
  function bossLabel(boss){return boss.profileId==='eris'?'Eris':difficultyName(boss.aiLevel);}
  function difficultyName(id) { return D.AI_LEVEL_LABELS[D.normalizeAiLevel(id, 'easy')]; }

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
    return html`<div class=${'cfg-body' + (ro ? ' read-only' : '')}>
      ${props.advancedOnly ? null : html`<${ModePicker} name="advanced-mode" mode=${gameMode} disabled=${ro} onChange=${function (mode) { setKey('gameMode', mode); }} />`}
      <div class="cfg-grid">
        ${CFG_NUM_FIELDS.filter(function (f) { return f.key !== 'defaultTargetLaps' || (!props.advancedOnly && gameMode !== 'survival'); }).map(function (f) {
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
              <span class="cfg-item-icon"><${Art} kind="items" id=${it.id} /></span>
              ${ro ? null : html`<button type="button" class="step" onClick=${function () { setItemCount(it.id, Math.max(0, n - 1)); }}>−</button>`}
              <span class="cfg-item-n">${n}</span>
              ${ro ? null : html`<button type="button" class="step" onClick=${function () { setItemCount(it.id, Math.min(9, n + 1)); }}>+</button>`}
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
              <button type="button" class=${'chip tiny' + (cfg.tileMix !== 'random' ? ' sel' : '')} disabled=${ro} onClick=${function () { setTileMix('balanced'); }}>Balanced</button>
              <button type="button" class=${'chip tiny' + (cfg.tileMix === 'random' ? ' sel' : '')} disabled=${ro} onClick=${function () { setTileMix('random'); }}>Random</button>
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
      ${ro ? null : html`<button type="button" class="btn-ghost small" onClick=${function () {
        var defaults = cfgDefaults();
        if (props.advancedOnly) {
          defaults.gameMode = cfg.gameMode;
          defaults.defaultTargetLaps = cfg.defaultTargetLaps;
        }
        onChange(defaults);
      }}>↺ Reset to defaults</button>`}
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
    var _map = useState(D.MAPS.medium ? 'medium' : D.MAP_LIST[0].id); var mapId = _map[0], setMapId = _map[1];
    var _n = useState(2); var count = _n[0], setCount = _n[1];
    var _names = useState(D.PLAYERS.map(function (p) { return p.name; })); var names = _names[0], setNames = _names[1];
    var _avatars = useState(D.PLAYERS.map(function (p) { return p.avatar; })); var avatars = _avatars[0], setAvatars = _avatars[1];
    // Every seat is human until an AI level is selected.
    var _seats = useState(D.PLAYERS.map(function () { return 'human'; })); var seats = _seats[0], setSeats = _seats[1];
    function setSeat(i, v) { var a = seats.slice(); a[i] = v; setSeats(a); if(v==='eris'&&names[i]===D.PLAYERS[i].name)setName(i,'Eris');else if(v!=='eris'&&names[i]==='Eris')setName(i,D.PLAYERS[i].name); }
    var fileRefs = useRef([]);
    // --- per-game settings (override CONFIG before starting) ---
    var _cfg = useState(loadSettings()); var cfg = _cfg[0], setCfg = _cfg[1];
    var _confirm = useState(loadConfirmPref()); var confirmActions = _confirm[0], setConfirmActions = _confirm[1];
    function toggleConfirm(v) { setConfirmActions(v); saveConfirmPref(v); }
    var mode = cfg.gameMode || 'race';
    var is2v2 = mode === '2v2';
    var _bots=useState({unlocked:[],available:D.AI_LEVELS.map(function(id){return 'builtin-'+id;}),loading:true,error:false}),bots=_bots[0],setBots=_bots[1];
    useEffect(function(){var live=true;Promise.all([api('GET','/campaign/progress'),api('GET','/campaign/catalog')]).then(function(values){if(values.some(function(v){return v.status!==200;}))throw Error('bots');if(live)setBots({unlocked:values[0].json.unlockedBots.map(function(b){return b.botId;}),available:values[1].json.runtime.profiles,loading:false,error:false});}).catch(function(){if(live)setBots({unlocked:[],available:D.AI_LEVELS.map(function(id){return 'builtin-'+id;}),loading:false,error:true});});return function(){live=false;};},[]);
    var erisSelectable=bots.unlocked.includes('eris')&&bots.available.includes('eris')&&mode!=='survival';
    var invalidBot=seats.slice(0,count).some(function(id){return id==='eris'&&!erisSelectable;});
    // 2v2 always needs exactly four players — lock the count while it's selected.
    useEffect(function () { if (is2v2 && count !== 4) setCount(4); }, [is2v2]);
    function teamTag(i) { return (i === 0 || i === 3) ? 'A' : 'B'; }
    function setName(i, v) { var n = names.slice(); n[i] = v; setNames(n); }
    function setAvatar(i, v) { var a = avatars.slice(); a[i] = v; setAvatars(a); }
    function onFile(i, file) { cropImageFile(file, function (url) { setAvatar(i, url); }); }
    function seatAvatar(i) {
      return isImgAvatar(avatars[i]) || seats[i] === 'human' ?
        (avatars[i] || D.PLAYERS[i].avatar) : seats[i]==='eris'?'profile:eris':Appearance.botAvatar(i);
    }
    function start() {
      if(invalidBot)return;
      var players = [];
      for (var i = 0; i < count; i++) players.push({
        name: names[i] || D.PLAYERS[i].name, color: D.PLAYERS[i].color, accent: D.PLAYERS[i].accent,
        avatar: seatAvatar(i),
        kind: seats[i] === 'human' ? 'human' : 'ai',
        aiLevel: seats[i] === 'human' ? 'easy' : seats[i]==='eris'?'hard':seats[i],
        ...(seats[i]==='human'?{}:{profileId:seats[i]==='eris'?'eris':'builtin-'+seats[i],profileVersion:1})
      });
      saveSettings(cfg);
      props.onStart(mapId, players, cfg.defaultTargetLaps, cfg);
    }
    function selectMode(value) {
      setCfg(Object.assign({}, cfg, { gameMode: value }));
      if (value === '2v2') setCount(4);
    }
    return html`<main class="setup match-setup">
        <${ScreenHeader} title="Local hotseat" onBack=${props.onBack} />
        <${ModePicker} name="local-mode" mode=${mode} onChange=${selectMode} />
        <${MapPicker} name="local-map" value=${mapId} onChange=${setMapId} />
        <section class="match-fieldset">
          <h2>Seats</h2>
          <div class="count-row" aria-label="Number of seats">${[2, 3, 4].map(function (c) {
            return html`<button key=${c} class="btn-ghost" aria-pressed=${count === c} disabled=${is2v2}
              onClick=${function () { setCount(c); }}>${c} players</button>`;
          })}</div>
          ${is2v2 ? html`<p class="field-note">2v2 needs four seats. Team A uses seats 1 and 4. Team B uses seats 2 and 3.</p>` : null}
          <div class="player-setup">
            ${D.PLAYERS.slice(0, count).map(function (p, i) {
              var custom = isImgAvatar(avatars[i]);
              return html`<div class=${'player-setup-row' + (is2v2 ? ' team-' + teamTag(i).toLowerCase() : '')} key=${i}>
                ${is2v2 ? html`<span class=${'team-tag t-' + teamTag(i).toLowerCase()} title=${'Team ' + teamTag(i)}>${teamTag(i)}</span>` : null}
                <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(seatAvatar(i))}</span>
                <input class="name-input" aria-label=${'Seat ' + (i + 1) + ' name'} value=${names[i]} maxLength="12" onInput=${function (e) { setName(i, e.target.value); }} />
                <input type="file" accept="image/*" style=${{ display: 'none' }}
                  ref=${function (el) { fileRefs.current[i] = el; }}
                  onChange=${function (e) { onFile(i, e.target.files && e.target.files[0]); e.target.value = ''; }} />
                <button class="btn-ghost small" aria-label=${'Upload photo for seat ' + (i + 1)} onClick=${function () { fileRefs.current[i] && fileRefs.current[i].click(); }}>⬆ Photo</button>
                ${custom ? html`<button class="btn-ghost small" aria-label=${'Reset avatar for seat ' + (i + 1)} title="Reset avatar" onClick=${function () { setAvatar(i, D.PLAYERS[i].avatar); }}>↺</button>` : null}
                <label class="field seat-pick">
                  <span class="field-label">${'Seat ' + (i + 1) + (is2v2 ? ' · Team ' + teamTag(i) : '')}</span>
                  <select class="txt" aria-label=${'Seat ' + (i + 1) + ' controller'} value=${seats[i]}
                    onChange=${function (e) { setSeat(i, e.target.value); }}>
                    <option value="human">Human</option>
                    ${bots.unlocked.includes('eris')||seats[i]==='eris'?html`<option value="eris" disabled=${!erisSelectable}>Eris${mode==='survival'?' · unavailable in Survival':!erisSelectable?' · unavailable':''}</option>`:null}
                    ${D.AI_LEVELS.map(function (id) {
                      return html`<option key=${id} value=${id}>${difficultyName(id)} AI${id === D.DEFAULT_AI_LEVEL ? ' (recommended)' : ''}</option>`;
                    })}
                  </select>
                </label>
              </div>`;
            })}
          </div>
        </section>
        <${MatchGoal} mode=${mode} value=${cfg.defaultTargetLaps} onChange=${function (value) { setCfg(Object.assign({}, cfg, { defaultTargetLaps: value })); }} />
        <details class="settings-disclosure">
          <summary>Customize advanced settings</summary>
          <${GameSettingsPanel} cfg=${cfg} mapId=${mapId} onChange=${setCfg} advancedOnly=${true} />
          <label class="cfg-toggle">
            <input type="checkbox" checked=${confirmActions} onChange=${function (e) { toggleConfirm(e.target.checked); }} />
            <span>Confirm actions before building, using items and ending turns</span>
          </label>
        </details>
        ${invalidBot?html`<p class="note warn" role="status">Eris cannot play Survival or is unavailable. Choose another controller before starting.</p>`:null}${bots.error?html`<p class="field-note">Could not load special bot unlocks. Reopen setup to retry.</p>`:null}<button class="btn-primary big" disabled=${invalidBot} onClick=${start}>Start game</button>
      </main>`;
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
        <span class="fam-icon">${artIcon(fam.icon)}</span>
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
        <button class="book-sechead" aria-expanded=${isOpen} onClick=${function () { toggleSec(key); }}>
          <span class="sec-caret">${isOpen ? '▾' : '▸'}</span>
          <h3>${title} ${note ? html`<span class="h3-note">${note}</span>` : null}</h3>
        </button>
        ${isOpen ? body : null}
      </div>`;
    }

    var giftTot = 0; D.GIFTS.forEach(function (g) { giftTot += g.family_w; });
    var hazTot = 0; D.DEBUFFS.forEach(function (d) { hazTot += d.family_w; });
    var metaTot = 0; D.META_EVENTS.forEach(function (m) { metaTot += m.family_w; });

    return html`<${Modal} label="Almanac" onClose=${props.onClose} restoreFocus=${props.restoreFocus}>
      <div class="book">
        <div class="book-head"><h2>Almanac</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">
          ${Section('forts', 'Fortress plants', null, html`<div class="book-grid">
            ${D.FORTRESSES.map(function (f) {
              return html`<div class="book-card" key=${f.id}>
                <div class="bc-head"><span class="bc-sprite"><${Art} kind="plants" id=${f.id} /></span><span class="bc-name">${f.name}</span><span class="bc-cost"><${Art} id="sun" /> ${f.cost}</span></div>
                <div class="bc-tags">
                  ${fortTags(f).map(function (t, i) { return html`<span class="tag" key=${i}>${sunText(t)}</span>`; })}
                </div>
                <div class="bc-desc">${f.desc}</div>
              </div>`;
            })}
          </div>`)}
          ${Section('items', 'Support items', null, html`<div class="book-grid">
            ${D.SUPPORT_ITEMS.map(function (it) {
              var odds = itemOdds(it);
              return html`<div class="book-card" key=${it.id}>
                <div class="bc-head"><span class="bc-sprite"><${Art} kind="items" id=${it.id} /></span><span class="bc-name">${it.name}</span></div>
                <div class="bc-tags">${itemTags(it).map(function (t, i) { return html`<span class="tag" key=${i}>${sunText(t)}</span>`; })}</div>
                <div class="bc-desc">${it.desc}</div>
                ${odds ? html`<div class="ic-odds">${odds.map(function (o) {
                  return html`<div class="odds-row" key=${o.id}><span class="odds-name"><${Art} kind="items" id=${o.id} /> ${o.name}</span><span class="odds-pct">${o.pct}%</span></div>`;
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
                <span class="br-eff"><span class=${'eff ' + (e.good ? 'good' : 'bad')}>${artIcon(e.icon)} ${e.name}</span></span>
                <span class="br-text">${e.desc}</span>
                <span class="br-odds">${e.good ? 'buff' : 'debuff'}</span>
              </div>`;
            })}
          </div>`)}
        </div>
      </div>
    <//>`;
  }

  // A short, static "How to Play" guide for new players. Teaches the objective and the turn
  // loop; points to the 📖 Almanac (Book) for the full plant/item/tile catalog. Reuses the
  // Shared dialog with the Almanac. Shown on the first visit and on demand.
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
    return html`<${Modal} label="How to Play" onClose=${props.onClose} restoreFocus=${props.restoreFocus}>
      <div class="book">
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
            <li>Spend <${Art} id="sun" /> <strong>sun</strong> to plant forts on the plots beside the road. <strong>Sunflowers</strong> earn you sun every round — your economy.</li>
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

          <p class="guide-foot">Tip: open the <strong>Almanac</strong> any time for every plant, item, tile and effect in detail.</p>
        </div>
      </div>
    <//>`;
  }

  // ===================================================================
  //  BOARD
  // ===================================================================
  function seatInk(p) {
    var paletteIndex = D.PLAYERS.findIndex(function (entry) { return entry.color === p.color; });
    return paletteIndex < 0 ? p.color : 'var(--player-' + (paletteIndex + 1) + ')';
  }

  function tileKind(game, tile) {
    if (tile.kind === 'start' || tile.kind === 'checkpoint') return tile.kind;
    return game.tileType[tile.id] || 'blank';
  }

  var TILE_LABELS = { start: 'Start', checkpoint: 'Checkpoint', blank: 'Path', gift: 'Gift', debuff: 'Hazard', mixed: 'Mixed', shop: 'Shop', meta: 'Meta event' };

  function positionLabel(cell) { return '(' + cell.x + ', ' + cell.y + ')'; }

  var BLOCK_REASONS = {
    profile: 'Unavailable for this bot', challenge: 'Unavailable under this challenge', unknown: 'Unavailable', frost: 'Blocked by Frost', survival: 'Unavailable in Survival',
    recharge: 'Recharging', sun: 'Not enough sun', shop_locked: 'Unlock the shop first', stock: 'Out of stock',
    phase: 'Wait until movement finishes', not_owned: 'No copies left', checkpoints: 'Requires a map with checkpoints',
    fog: 'Blocked by Fog', before_roll: 'Use before rolling', after_roll: 'Use after rolling',
    aegis_full: 'Aegis already at two stacks', item_spent: 'One-per-turn item already used',
    no_affliction: 'No harmful effects to cure'
  };

  function reasonText(code) { return code ? BLOCK_REASONS[code] || code : null; }
  function plantBlockReason(game, def) { return reasonText(E.plantBuildBlock(game, def.id)); }
  function itemUseReason(game, id) {
    var code = E.itemUseBlock(game, id), p = game.players[game.current];
    if (code || id !== 'antidote') return code;
    return p.effects.some(function (effect) { return !D.EFFECTS[effect.effect].good; }) ? null : 'no_affliction';
  }
  function itemBuyReason(game, id) {
    return id === 'swap' && !E.mapHasCheckpoints(game) ? 'checkpoints' : E.itemBuyBlock(game, id);
  }

  function opponents(game, other) {
    var current = game.players[game.current];
    return E.targetable(other) && !E.areAllies(game,current,other);
  }

  function readySniper(f, owner) {
    return f.owner === owner && E.fortDef(f.type).global && f.cooldownLeft === 0 && f.disabledTurns === 0;
  }

  function playerTargetAllowed(game, ui, other) {
    if (!opponents(game, other) || other.alive === false) return false;
    var p = game.players[game.current];
    if (ui.mode === 'sniper') {
      return game.phase === 'action' && !E.hasEffect(p, 'nosniper') && game.fortresses.some(function (f) {
        return f.id === ui.sniperFortId && readySniper(f, p.id);
      });
    }
    return ui.mode === 'item-player' && E.canUseItem(game, ui.itemId) &&
      (ui.itemId !== 'swap' || !E.pastLastCheckpoint(game, other));
  }

  function boardChoices(game, ui, canAct, index, occupied) {
    var fork = game.phase === 'fork' && game.pending;
    if (!canAct && !fork) return null;
    var mode = ui.mode, map = game.map, player = game.players[game.current];
    var targets, kind, label, verb;
    if (fork) {
      kind = 'fork'; label = 'Branch'; verb = 'Take branch';
      targets = game.pending.forkOptions.map(function (id, i) {
        var tile = index[id], letter = String.fromCharCode(65 + i);
        return { key: id, cell: tile, label: letter + ' · ' + TILE_LABELS[tileKind(game, tile)] + ' ' + positionLabel(tile), mark: letter };
      });
    } else if (mode === 'placing' && game.phase === 'action') {
      kind = 'plot'; label = 'Plot'; verb = 'Choose plot';
      var type = E.fortDef(ui.typeId), anchor = index[player.tile];
      targets = type && !plantBlockReason(game, type) ? map.plots.filter(function (plot) {
        return !occupied[plot.id];
      }).sort(function (a, b) {
        return Math.abs(a.x - anchor.x) + Math.abs(a.y - anchor.y) - Math.abs(b.x - anchor.x) - Math.abs(b.y - anchor.y);
      }).map(function (plot) {
        return { key: plot.id, cell: plot, label: 'Plot ' + positionLabel(plot) };
      }) : [];
    } else if (mode === 'sniper' || mode === 'item-player') {
      kind = 'player'; label = 'Opponent'; verb = 'Choose opponent';
      targets = game.players.filter(function (other) { return playerTargetAllowed(game, ui, other); }).map(function (other) {
        return { key: 'player-' + other.id, player: other.id, label: other.name + ' · ' + positionLabel(index[other.tile]) };
      });
    } else if (mode === 'shovel' || mode === 'item-fortress') {
      kind = mode; label = 'Plant'; verb = 'Choose plant';
      targets = game.fortresses.filter(function (f) {
        return mode === 'shovel' ? game.phase === 'action' && player.shovelOwned && f.owner === player.id
          : E.canUseItem(game, ui.itemId) && !E.areAllies(game,game.players[game.current],game.players[f.owner]);
      }).map(function (f) {
        return { key: f.id, cell: f, label: E.fortDef(f.type).name + ' · ' + game.players[f.owner].name + ' ' + positionLabel(f) };
      });
    } else if (mode === 'item-cell') {
      kind = 'cell'; label = 'Cell'; verb = 'Choose cell';
      // The board allows mines on road tiles and empty plots.
      targets = E.canUseItem(game, ui.itemId) ? map.tiles.concat(map.plots.filter(function (plot) {
        return !occupied[plot.id];
      })).map(function (cell) {
        return { key: cell.id, cell: cell, label: (cell.kind ? TILE_LABELS[tileKind(game, cell)] : 'Plot') + ' ' + positionLabel(cell) };
      }) : [];
    } else return null;

    return { kind: kind, label: label, verb: verb, targets: targets, interactive: canAct };
  }

  function occupiedPlots(game) {
    var plots = {};
    game.fortresses.forEach(function (fort) { plots[fort.plotId] = fort; });
    return plots;
  }

  function selectionChoices(game, ui, canAct) {
    var input = ui.mode === 'facing' ? Object.assign({}, ui, { mode: 'placing' }) : ui;
    return boardChoices(game, input, canAct, tileIndex(game.map), occupiedPlots(game));
  }

  function selectionIssue(game, ui, canAct) {
    if (ui.mode === 'idle') return null;
    if (game.turn !== ui.turn || game.phase !== ui.phase) return 'The turn or phase changed. Choose the action again.';
    if (!canAct) return 'Wait for the room to sync before choosing again.';
    if (ui.typeId) {
      var blocked = reasonText(E.plantBuildBlock(game, ui.typeId));
      if (blocked) return blocked + '.';
    }
    if (ui.itemId) {
      var itemBlocked = reasonText(itemUseReason(game, ui.itemId));
      if (itemBlocked) return itemBlocked + '.';
    }
    if (ui.mode === 'sniper' && !game.fortresses.some(function (f) {
      return f.id === ui.sniperFortId && readySniper(f, game.current) && !E.hasEffect(game.players[game.current], 'nosniper');
    })) return 'That sniper is no longer ready.';
    var choice = selectionChoices(game, ui, canAct);
    if (ui.targetKey && (!choice || !choice.targets.some(function (t) { return t.key === ui.targetKey; }))) {
      return 'That target is no longer available.';
    }
    return choice && choice.targets.length ? null : 'No available targets.';
  }

  function useBoardCamera(map, tile, activePlayer) {
    var viewport = useRef(null), canvas = useRef(null), size = useRef(null);
    var _camera = useState({ x: 0, y: 0, scale: window.innerWidth <= 840 ? .65 : .89, animate: false });
    var camera = _camera[0], setCamera = _camera[1], current = useRef(camera);
    var pointer = useRef(null);
    var width = (map.bounds.maxX - map.bounds.minX + 1) * TS;
    var height = (map.bounds.maxY - map.bounds.minY + 1) * TS;

    function update(x, y, scale, animate) {
      current.current = { x: x, y: y, scale: scale, animate: animate };
      setCamera(current.current);
    }
    function displayedPosition() {
      var pos = current.current;
      if (!pos.animate || !window.DOMMatrixReadOnly) return pos;
      var matrix = new DOMMatrixReadOnly(getComputedStyle(canvas.current).transform);
      return { x: matrix.e, y: matrix.f, scale: matrix.a };
    }
    function recenter(animate) {
      var vp = viewport.current, scale = current.current.scale;
      var w = vp.clientWidth, h = vp.clientHeight;
      size.current = { width: w, height: h };
      var forward = tile;
      for (var step = 0; step < 4 && forward.out && forward.out.length; step++) forward = map.tiles.find(function (cell) { return cell.id === forward.out[0]; }) || forward;
      var deltaX = forward.x - tile.x, deltaY = forward.y - tile.y;
      var directionX = Math.abs(deltaX) >= Math.abs(deltaY) ? Math.sign(deltaX) : 0;
      var directionY = directionX ? 0 : Math.sign(deltaY);
      var look = w >= 500 ? TS * scale * 2.1 : 0;
      update(w / 2 - cCx(map, tile.x) * scale - directionX * look, h / 2 - cCy(map, tile.y) * scale - directionY * look * .12, scale, animate);
    }
    function fitScale() {
      var vp = viewport.current;
      return Math.min(2.5, Math.max(1, vp.clientWidth - 32) / width, Math.max(1, vp.clientHeight - 32) / height);
    }
    function fitMap() {
      var vp = viewport.current, s = fitScale();
      update((vp.clientWidth - width * s) / 2, (vp.clientHeight - height * s) / 2, s, false);
    }
    function zoom(factor, x, y) {
      var old = displayedPosition(), next = Math.max(Math.min(.35, fitScale()), Math.min(2.5, old.scale * factor));
      if (next === old.scale) return;
      var ratio = next / old.scale;
      update(x - (x - old.x) * ratio, y - (y - old.y) * ratio, next, false);
    }
    function zoomAtCenter(factor) {
      var vp = viewport.current;
      zoom(factor, vp.clientWidth / 2, vp.clientHeight / 2);
    }

    React.useLayoutEffect(function () { if (!pointer.current) recenter(true); }, [map.id, tile.id, activePlayer]);
    React.useLayoutEffect(function () {
      var vp = viewport.current;
      if (!window.ResizeObserver) return;
      var observer = new ResizeObserver(function () {
        var next = { width: vp.clientWidth, height: vp.clientHeight };
        var dx = (next.width - size.current.width) / 2, dy = (next.height - size.current.height) / 2;
        if (!dx && !dy) return;
        size.current = next;
        var old = current.current;
        if (pointer.current) { pointer.current.x += dx; pointer.current.y += dy; }
        update(old.x + dx, old.y + dy, old.scale, false);
      });
      observer.observe(vp);
      return function () { observer.disconnect(); };
    }, []);
    useEffect(function () {
      var vp = viewport.current;
      // The native listener allows wheel zoom to consume scrolling over the board.
      function onWheel(e) {
        if (e.ctrlKey || !e.deltaY) return;
        e.preventDefault();
        if (pointer.current) return;
        var rect = vp.getBoundingClientRect();
        zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - rect.left, e.clientY - rect.top);
      }
      vp.addEventListener('wheel', onWheel, { passive: false });
      return function () { vp.removeEventListener('wheel', onWheel); };
    }, [width, height]);

    return { viewport: viewport, canvas: canvas, pointer: pointer, camera: camera, readPosition: displayedPosition, update: update,
      width: width, height: height, fit: fitMap, center: recenter, zoom: zoomAtCenter };
  }

  // Short gaps between cells contain one arrow for each directed edge. For a
  // two-way pair, offset the two markers so both arrowheads remain visible.
  function boardRoads(map, index) {
    var roads = [];
    map.tiles.forEach(function (tile) {
      tile.out.forEach(function (id) {
        var next = index[id], dx = Math.sign(next.x - tile.x), dy = Math.sign(next.y - tile.y);
        var x1 = cCx(map, tile.x), y1 = cCy(map, tile.y), x2 = cCx(map, next.x), y2 = cCy(map, next.y);
        var reverse = next.out.indexOf(tile.id) >= 0;
        var px = -dy, py = dx, x = (x1 + x2) / 2 + (reverse ? px * 6 : 0), y = (y1 + y2) / 2 + (reverse ? py * 6 : 0);
        roads.push({ id: tile.id + '>' + id, x1: x1, x2: x2, y1: y1, y2: y2,
          arrow: [ [x + dx * 5, y + dy * 5], [x - dx * 5 + px * 4, y - dy * 5 + py * 4],
            [x - dx * 5 - px * 4, y - dy * 5 - py * 4] ].map(function (point) { return point.join(','); }).join(' ') });
      });
    });
    return roads;
  }

  var BoardScene = React.memo(function BoardScene(props) {
    var game = props.game, map = game.map, choice = props.choice;
    var focus = props.focus, face = props.face, ui = props.ui;
    var player = game.players[game.current];
    var coverage = props.coverage;
    var beds = React.useMemo(function () {
      return map.plots.filter(function (plot) { return (plot.x + 30) % 7 === 3 && (plot.y + 30) % 6 === 4 && map.tiles.every(function (tile) { return Math.max(Math.abs(tile.x - plot.x), Math.abs(tile.y - plot.y)) >= 2; }); }).slice(0, 7);
    }, [map]);
    var routes = [];
    if (choice && choice.kind === 'fork') {
      choice.targets.forEach(function (option, branch) {
        var from = props.index[player.tile], next = option.cell, seen = new Set();
        for (var step = 0; next && step < 24 && !seen.has(next.id); step++) {
          seen.add(next.id); routes.push({ key: branch + '-' + step, branch: branch, selected: focus === option.key, x1: cCx(map, from.x), y1: cCy(map, from.y), x2: cCx(map, next.x), y2: cCy(map, next.y) });
          if (next.out.length !== 1 || map.tiles.filter(function (tile) { return tile.out.includes(next.id); }).length > 1) break;
          from = next; next = props.index[next.out[0]];
        }
      });
    }
    var byTile = {}, tokens = new Map();
    if (choice && choice.kind === 'player') choice.targets.forEach(function (t) { tokens.set(t.player, t); });
    game.players.forEach(function (p) { if (p.alive !== false) (byTile[p.tile] || (byTile[p.tile] = [])).push(p); });

    function box(cell, inset) {
      var size = TS - 2 * inset;
      return { left: cLeft(map, cell.x) + inset, top: cTop(map, cell.y) + inset, width: size, height: size };
    }
    return html`<svg class="track-layer" width=${props.width} height=${props.height}>
      <defs><pattern id="bed-hatch" width="12" height="16" patternUnits="userSpaceOnUse"><path d="M5 0V16M5 8L9 4" fill="none" stroke="#a3aa8c" stroke-width="1" /></pattern></defs>
      ${beds.map(function (bed) { return html`<g key=${bed.id}><rect x=${cCx(map, bed.x) - TS} y=${cCy(map, bed.y) - TS * .55} width=${TS * 2} height=${TS * 1.1} rx="4" fill="#d9dec3" stroke="#a7ae91" /><rect x=${cCx(map, bed.x) - TS + 12} y=${cCy(map, bed.y) - TS * .55 + 10} width=${TS * 2 - 24} height=${TS * 1.1 - 20} fill="url(#bed-hatch)" /></g>`; })}
      ${props.roads.map(function (r) { return html`<line key=${r.id} x1=${r.x1} y1=${r.y1} x2=${r.x2} y2=${r.y2} class="track-outline" />`; })}
      ${props.roads.map(function (r) { return html`<line key=${r.id} x1=${r.x1} y1=${r.y1} x2=${r.x2} y2=${r.y2} class="track-line" />`; })}
      ${routes.map(function (route) { return html`<line key=${route.key} x1=${route.x1} y1=${route.y1} x2=${route.x2} y2=${route.y2} class=${'branch-route branch-route-' + route.branch + (route.selected ? ' selected' : '')} />`; })}
      ${props.roads.map(function (r) { return html`<polygon key=${r.id} points=${r.arrow} class="track-arrow" />`; })}
    </svg>
    <div class="board-tiles">
      ${map.tiles.map(function (tile) {
        var kind = tileKind(game, tile), mark = kind === 'checkpoint' && player.cpVisited[tile.id] ? 'checkpoint-done' : kind;
        return html`<div key=${tile.id} class=${'tile k-' + kind} style=${box(tile, 6)} data-cell=${tile.id} title=${TILE_LABELS[kind] + ' ' + positionLabel(tile)}>
          ${kind === 'blank' ? null : html`<span class=${'tile-mark mark-' + mark}></span>`}
        </div>`;
      })}
    </div>
    <div class="board-plants" data-choosing=${!!choice}>
      ${game.fortresses.map(function (f) {
        var def = E.fortDef(f.type), owner = game.players[f.owner], shield = E.shieldLeftOf(f);
        return html`<div key=${f.id} class="plot built" style=${box(f, 10)} data-plant=${f.id}>
          <div class="fortress" style=${{ '--owner': seatInk(owner) }} title=${def.name + ' · ' + owner.name}>
            <span class="fort-sprite"><${Art} kind="plants" id=${def.id} facing=${def.directional ? f.facing : null} /></span>
            ${def.directional ? html`<span class="facing-arrow" title=${D.FACINGS[f.facing].label}>${D.FACINGS[f.facing].arrow}</span>` : null}
            ${f.cooldownLeft > 0 ? html`<span class="cd-badge">${f.cooldownLeft}</span>` : null}
            ${f.disabledTurns > 0 ? html`<span class="cd-badge off">✖</span>` : null}
            ${def.lifespan && f.lifeLeft > 0 ? html`<span class="cd-badge life" title=${'Withers in ' + f.lifeLeft + ' rounds'}>${f.lifeLeft}</span>` : null}
            ${def.shieldHp > 1 && shield > 0 ? html`<span class="cd-badge shield" title=${'Shield · ' + shield + ' hits'}>🛡${shield}</span>` : null}
          </div>
        </div>`;
      })}
      ${game.mines.map(function (mine, i) {
        return html`<div key=${i} class="mine" style=${{ left: cCx(map, mine.x) - 15, top: cCy(map, mine.y) - 15 }} title=${'Spore Mine · fuse ' + mine.fuse}>
          <${Art} kind="items" id="mine" /><span class="mine-fuse">${mine.fuse}</span>
        </div>`;
      })}
    </div>
    <div class="board-overlays">
      ${coverage.map(function (id) { return html`<span key=${id} class="coverage-mark" style=${box(props.index[id], 8)} data-coverage=${id}></span>`; })}
      ${face ? html`<div class="plant-preview" style=${box(face, 8)} data-preview-plot=${face.id}>
        <span><${Art} kind="plants" id=${ui.typeId} facing=${ui.facing} /></span><span>${D.FACINGS[ui.facing].arrow}</span>
      </div>` : null}
      ${choice && choice.kind !== 'player' ? choice.targets.map(function (t) {
        return html`<div key=${t.key} class=${'board-target board-target-' + choice.kind + (t.key === focus ? ' target-focus' : '')}
           style=${box(t.cell, t.mark ? 4 : 8)} data-board-target=${choice.interactive ? t.key : null} title=${t.label}>${t.mark ? html`<span>${t.mark}</span>` : null}</div>`;
      }) : null}
    </div>
    <div class="board-tokens" data-choosing=${!!choice}>
      ${Object.keys(byTile).map(function (id) {
        var tile = props.index[id], group = byTile[id];
        return group.map(function (p, i) {
          var target = tokens.get(p.id), active = p.id === game.current;
          var dx = group.length === 1 ? 0 : (i % 2 ? 15 : -15);
          var dy = group.length <= 2 ? 0 : (i < 2 ? -15 : 15);
          var label = 'Seat ' + (p.id + 1) + ' · ' + p.name + (active ? ' · current turn' : '');
          return html`<div key=${p.id} class=${'token' + (active ? ' active' : '') + (target ? ' targetable' : '') +
              (target && target.key === focus ? ' target-focus' : '')}
              style=${{ left: cCx(map, tile.x) + dx - 14, top: cCy(map, tile.y) + dy - 14, '--tkc': seatInk(p) }}
              data-token=${p.id} data-board-target=${target ? target.key : null} title=${label}>
            ${active ? html`<span class="token-caret"></span>` : null}
            ${avatarInner(p.avatar, p)}<span class="token-seat">${p.id + 1}</span>
          </div>`;
        });
      })}
    </div>
    ${props.boom ? html`<div class="boom" style=${{
      left: cCx(map, props.boom.x), top: cCy(map, props.boom.y),
      width: (props.boom.r * 2 + 1) * TS, height: (props.boom.r * 2 + 1) * TS }}></div>` : null}
    ${(props.floaters || []).map(function (f) { return html`<div key=${f.key} class=${'floater ' + f.cls} data-player=${f.player}
      style=${{ left: cCx(map, f.x), top: cCy(map, f.y) - 20 - f.slot * 20 }}>${f.text}</div>`; })}
    `;
  });

  function Board(props) {
    var game = props.game, ui = props.ui, map = game.map;
    var index = tileIndex(map);
    var roads = React.useMemo(function () { return boardRoads(map, index); }, [map, index]);
    var occupied = React.useMemo(function () { return occupiedPlots(game); }, [game.fortresses]);
    var choice = React.useMemo(function () { return boardChoices(game, ui, props.canAct, index, occupied); }, [game, ui, props.canAct, index, occupied]);
    var facingType = props.canAct && game.phase === 'action' && ui.mode === 'facing' && E.fortDef(ui.typeId);
    var face = facingType && !plantBlockReason(game, facingType) && !occupied[ui.plotId]
      ? map.plots.find(function (plot) { return plot.id === ui.plotId; }) : null;

    var coverage = React.useMemo(function () {
      return face ? E.previewCoverage(game, face, ui.typeId, ui.facing, game.current) : [];
    }, [game, face, ui.typeId, ui.facing]);

    var camera = useBoardCamera(map, index[game.players[game.current].tile], game.current);
    var _focus = useState(null), requested = _focus[0], setFocus = _focus[1];
    var target = choice && choice.interactive && (choice.targets.find(function (t) { return requested && requested.kind === choice.kind && requested.id === ui.id && t.key === requested.key; }) || choice.targets[0]);
    var controls = useRef(null);
    var _drag = useState(false), dragging = _drag[0], setDragging = _drag[1];
    var _boom = useState(null), boom = _boom[0], setBoom = _boom[1];

    useEffect(function () {
      if (game.lastBoom) {
        setBoom(game.lastBoom);
        var timer = setTimeout(function () { setBoom(null); }, 950);
        return function () { clearTimeout(timer); };
      }
    }, [game.lastBoom ? game.lastBoom.key : 0]);

    useEffect(function () {
      var panel = controls.current;
      if (!panel) return;
      var input = panel.querySelector('[aria-pressed="true"]') || panel.querySelector('select, button');
      if (input) input.focus({ preventScroll: true });
    }, [choice && choice.kind, !!target, face && face.id, props.controlsHost]);

    useEffect(function () {
      if (choice && choice.interactive && choice.kind !== 'fork' && requested &&
          requested.kind === choice.kind && requested.id === ui.id && !choice.targets.some(function (t) { return t.key === requested.key; })) {
        props.onUnavailable('That target is no longer available.');
      }
    }, [choice, requested, ui.id]);

    function choose(t) {
      if (!t || !choice || !choice.interactive) return;
      setFocus({ kind: choice.kind, id: ui.id, key: t.key });
      if (choice.kind === 'fork') props.onForkClick(t.key);
      else props.onTarget(t.key);
    }
    function keyAt(node) {
      var marker = node && node.closest('[data-board-target]');
      return marker && marker.dataset.boardTarget;
    }
    function pointerDown(e) {
      if (camera.pointer.current || !e.isPrimary || e.button !== 0) return;
      var pos = camera.readPosition();
      camera.update(pos.x, pos.y, pos.scale, false);
      camera.pointer.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: pos.x, y: pos.y, key: keyAt(e.target), choice: choice, moved: false };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    function pointerMove(e) {
      var gesture = camera.pointer.current;
      if (!gesture || gesture.id !== e.pointerId) return;
      var dx = e.clientX - gesture.sx, dy = e.clientY - gesture.sy;
      if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
      if (!gesture.moved) { gesture.moved = true; setDragging(true); }
      camera.update(gesture.x + dx, gesture.y + dy, camera.camera.scale, false);
    }
    function releasePointer(e) {
      var gesture = camera.pointer.current;
      if (!gesture || gesture.id !== e.pointerId) return null;
      camera.pointer.current = null;
      setDragging(false);
      return gesture;
    }
    function pointerUp(e) {
      var gesture = releasePointer(e);
      if (!choice || !gesture || gesture.choice !== choice || gesture.moved || !gesture.key ||
          Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy) >= 8) return;
      if (keyAt(document.elementFromPoint(e.clientX, e.clientY)) !== gesture.key) return;
      var picked = choice.targets.find(function (t) { return t.key === gesture.key; });
      if (choice.kind === 'fork') setFocus({ kind: choice.kind, id: ui.id, key: gesture.key });
      else choose(picked);
    }
    function branchKeys(event) {
      if (!choice || choice.kind !== 'fork' || !['ArrowDown','ArrowRight','ArrowUp','ArrowLeft','Home','End'].includes(event.key)) return;
      event.preventDefault();
      var at = target ? choice.targets.indexOf(target) : 0;
      var next = event.key === 'Home' ? 0 : event.key === 'End' ? choice.targets.length - 1 : (at + (['ArrowDown','ArrowRight'].includes(event.key) ? 1 : -1) + choice.targets.length) % choice.targets.length;
      var option = choice.targets[next];
      setFocus({ kind: choice.kind, id: ui.id, key: option.key });
      requestAnimationFrame(function () { var button = controls.current && controls.current.querySelector('[data-branch="' + option.mark + '"]'); if (button) { button.focus({ preventScroll: true }); button.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } });
    }
    function leavePicker(e) {
      if (e.key === 'Escape' && choice.kind === 'fork') {
        e.stopPropagation();
        e.preventDefault();
        camera.viewport.current.focus({ preventScroll: true });
      }
    }

    var fields = face ? html`<section class="board-selection facing-pop" aria-label="Aim plant" ref=${controls}>
      <div class="board-selection-title"><strong>${facingType.name}</strong>
        <span>${positionLabel(face)} · <span data-aim-facing>${D.FACINGS[ui.facing].label}</span> · ${coverage.length ? coverage.length + (coverage.length === 1 ? ' road tile in range' : ' road tiles in range') : 'No road tiles in range'}</span></div>
      <div class="facing-options" role="group" aria-label="Facing">
        ${D.FACING_ORDER.map(function (direction) { return html`<button key=${direction} class="btn-ghost icon fp-arrow" aria-pressed=${ui.facing === direction} aria-label=${D.FACINGS[direction].label}
          onClick=${function () { props.onFacing(direction); }}>${D.FACINGS[direction].arrow}</button>`; })}
      </div>
    </section>` : choice && choice.interactive ? html`<section class="board-selection target-picker" aria-label="Choose a board target" ref=${controls} onKeyDown=${leavePicker}>
      ${choice.kind === 'fork' ? html`<div class="fork-options" role="group" aria-label="Branch choices" onKeyDown=${branchKeys}>
        ${choice.targets.map(function (option) { var kind = tileKind(game, option.cell); return html`<button key=${option.key} class="branch-choice" data-branch=${option.mark} aria-pressed=${!!target && target.key === option.key}
          onClick=${function () { setFocus({ kind: choice.kind, id: ui.id, key: option.key }); }}>
          <span class="choice-letter">${option.mark}</span><span class="choice-text"><strong>${choice.targets.length === 2 ? (option.mark === 'A' ? 'Upper lane' : 'Lower lane') : 'Branch ' + option.mark}</strong><small>${TILE_LABELS[kind]} tile · ${positionLabel(option.cell)}</small></span>
          ${kind === 'blank' ? null : html`<span class=${'tile-mark mark-' + kind} aria-hidden="true"></span>`}
        </button>`; })}
      </div>` : target ? html`<label class="board-target-field"><span>${choice.label}</span>
        <select value=${target.key} onChange=${function (e) { setFocus({ kind: choice.kind, id: ui.id, key: e.target.value }); }}>
          ${choice.targets.map(function (option) { return html`<option key=${option.key} value=${option.key}>${option.label}</option>`; })}
        </select></label>` : html`<p class="note">No available targets.</p>`}
    </section>` : props.canAct && ui.mode === 'facing' ? html`<section class="board-selection" aria-label="Aim plant" ref=${controls}><p class="note">This plot is unavailable.</p></section>` : null;
    var actions = face ? html`<div class="selection-actions"><button class="btn-primary big" onClick=${props.onConfirmBuild}>Plant</button><button class="btn-ghost" onClick=${props.onCancel}>Cancel</button></div>`
      : choice && choice.interactive ? html`<div class="selection-actions">
        ${target ? html`<button class="btn-primary big" onClick=${function () { choose(target); }}>${choice.verb}${target.mark ? ' ' + target.mark : ''}</button>` : null}
        ${choice.kind === 'fork' ? null : html`<button class="btn-ghost" onClick=${props.onCancel}>Cancel</button>`}
      </div>` : props.canAct && ui.mode === 'facing' ? html`<button class="btn-ghost" onClick=${props.onCancel}>Cancel</button>` : null;
    var view = camera.camera;
    return html`<section class="board-area" aria-labelledby="board-title">
      <div class="board-heading"><div><h1 id="board-title">${map.name}</h1><p>${game.gameMode === '2v2' ? '2v2' : game.gameMode === 'survival' ? 'Survival' : 'Race'} · Turn ${game.turn}</p></div>
        <div class="board-camera" role="group" aria-label="Board camera">
          <button class="btn-ghost icon" aria-label="Zoom out" onClick=${function () { camera.zoom(1 / 1.25); }}>−</button>
          <span class="camera-scale" aria-label="Zoom level">${Math.round(view.scale * 100)}%</span>
          <button class="btn-ghost icon" aria-label="Zoom in" onClick=${function () { camera.zoom(1.25); }}>+</button>
          <button class="btn-ghost icon" aria-label="Center turn" title="Center turn" onClick=${function () { camera.center(false); }}>↺</button>
          <button class="btn-ghost fit-control" aria-label="Fit map" onClick=${camera.fit}>Fit</button>
        </div>
      </div>
      <div class="board-surface">
        <div class="board-viewport" role="region" aria-label="Game board" tabIndex="-1" ref=${camera.viewport}
             data-dragging=${dragging} onPointerDown=${pointerDown} onPointerMove=${pointerMove} onPointerUp=${pointerUp}
             onPointerCancel=${releasePointer} onLostPointerCapture=${releasePointer}>
          <div class="board-canvas" aria-hidden="true" ref=${camera.canvas} data-animate=${view.animate}
               style=${{ '--camera-scale': view.scale, width: camera.width, height: camera.height, transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')' }}>
            <${BoardScene} game=${game} ui=${ui} index=${index} roads=${roads} choice=${choice} face=${face} coverage=${coverage}
              focus=${target && target.key} width=${camera.width} height=${camera.height} boom=${boom} floaters=${props.floaters} />
          </div>
        </div>
        <div class="board-messages">${props.notice ? html`<div class="board-notice note warn" role="alert">${props.notice}</div>` : null}${props.result ? html`<${EventReveal} result=${props.result} />` : null}</div>
      </div>
      <div class="board-footer">
        <ul class="board-legend" aria-label="Map legend"><li><span class="tile-mark mark-gift"></span>Gift</li><li><span class="tile-mark mark-debuff"></span>Hazard</li><li><span class="tile-mark mark-checkpoint"></span>Checkpoint</li><li><span class="legend-plot"></span>Build plot</li></ul>
        <label class="cfg-toggle mini board-confirm" title="Only affects your device">
          <input type="checkbox" checked=${props.confirmActions} onChange=${props.onToggleConfirm} />
          <span>Confirm actions</span>
        </label>
      </div>
      ${props.controlsHost ? ReactDOM.createPortal(fields, props.controlsHost) : null}
      ${props.actionsHost ? ReactDOM.createPortal(actions, props.actionsHost) : null}
    </section>`;
  }

  // Sun a player will collect at the START of their next turn: the passive baseline plus
  // every income plant they own. Mirrors runUpkeep's income step — disable ticks down first,
  // so a plant with one round of jam left (disabledTurns <= 1) still pays next upkeep.
  function nextIncome(game, p) {
    return E.incomeOf(game,p,true);
  }

  // ===================================================================
  //  SIDEBAR PIECES
  // ===================================================================
  function PlayerCard(props) {
    var p = props.p, target = props.targetable, mode = props.mode || 'race';
    var eliminated = mode === 'survival' && p.alive === false;
    var team = mode === '2v2' && p.team != null ? (p.team === 0 ? 'A' : 'B') : null;
    var stat = props.stat || (mode === 'survival' ? 'hp' : 'sun');
    var score = stat === 'hp' ? p.hp + ' HP' : stat === 'sun' ? p.gold + ' (+' + props.income + ')' :
      mode === 'survival' ? p.laps + ' laps' : p.laps + '/' + props.targetLaps;
    var scoreLabel = eliminated ? 'Eliminated' : stat === 'hp' ? 'HP: ' + p.hp + ' of ' + p.maxHp :
      stat === 'sun' ? 'Sun: ' + p.gold + ', next turn income: ' + props.income : 'Laps: ' + p.laps + (mode === 'survival' ? '' : ' of ' + props.targetLaps);
    return html`<details class=${'pcard' + (target ? ' targetable' : '') + (eliminated ? ' eliminated' : '')} open=${target || props.expanded || undefined} style=${{ '--pc': seatInk(p) }}>
      <summary class="pcard-head" onClick=${target ? function (event) { event.preventDefault(); props.onTarget(p.id); } : null}>
        <span class="avatar-wrap"><span class="avatar-badge">${avatarInner(p.avatar, p)}</span>${p.kind === 'ai' ? html`<span class=${'ai-dot ' + p.aiLevel} aria-hidden="true">${p.profileId==='eris'?'E':p.aiLevel === 'hard' ? 'IV' : p.aiLevel === 'medium' ? 'III' : p.aiLevel === 'easy' ? 'II' : 'I'}</span>` : null}</span>
        <span class="pname">${p.name}<small class="seat-number">${p.kind === 'ai' ? botLabel(p) + ' · ' : ''}${p.petrified ? 'Petrified · plants active · ' : ''}${p.campaignSide ? (p.campaignSide === 'boss' ? 'Boss · ' : 'Players · ') : ''}${team ? 'Team ' + team + ' · ' : ''}Seat ${p.id + 1}</small></span>
        <span class="rival-score" aria-label=${scoreLabel} title=${scoreLabel}>${eliminated ? 'Out' : score}</span>
      </summary>
      <div class="rival-data"><span>HP <b>${p.hp}/${p.maxHp}</b></span><span>Sun <b>${p.gold}</b> (+${props.income})</span>
        ${p.rerolls ? html`<span><${Art} id="clover" />${p.rerolls}</span>` : null}
        ${p.aegisStacks ? html`<span><${Art} kind="items" id="aegis" />${p.aegisStacks}</span>` : null}
        ${p.effects.map(function (effect) { var definition = D.EFFECTS[effect.effect]; return html`<span title=${definition.desc}>${artIcon(definition.icon)} ${definition.name} ${definition.forkBased ? effect.power || 1 : effect.turns}</span>`; })}
      </div>
    </details>`;
  }

  function ToolDetails(props) {
    var f = props.info;
    return html`<details class="tool-details">
      <summary class="btn-ghost" aria-label=${'Details for ' + f.name} onFocus=${function (e) {
        if (e.currentTarget.matches(':focus-visible')) e.currentTarget.parentNode.open = true;
      }}>Details</summary>
      <div class="tool-detail-body">
        <div class="ic-tags">${f.tags.map(function (tag) { return html`<span class="tag" key=${tag}>${tag}</span>`; })}</div>
        <p>${f.desc}</p>
        ${f.odds ? html`<div class="ic-odds">${f.odds.map(function (o) {
          return html`<div class="odds-row" key=${o.id}><span><${Art} kind="items" id=${o.id} /> ${o.name}</span><span>${o.pct}%</span></div>`;
        })}</div>` : null}
      </div>
    </details>`;
  }

  function ItemsPanel(props) {
    var game = props.game, ui = props.ui, cfg = game.config, p = game.players[game.current];
    var owned = D.SUPPORT_ITEMS.filter(function (it) { return p.items[it.id] > 0; });
    return html`<div class="items-panel">
      <section class="ip-sec">
        <h3 class="ip-head">Your items</h3>
        ${owned.length === 0 ? html`<p class="note small">No items yet. Find them on gift or shop tiles, or buy them below.</p>` : html`<div class="item-list">
          ${owned.map(function (it) {
            var blocked = reasonText(itemUseReason(game, it.id));
            return html`<div key=${it.id} class="tool-row">
              <button class="item-btn" aria-pressed=${ui.itemId === it.id} aria-disabled=${!!blocked}
                onClick=${blocked ? null : function () { props.onUseItem(it); }}>
                <span class="ib-icon"><${Art} kind="items" id=${it.id} /></span><span class="ib-name">${it.name}
                  ${blocked ? html`<small class="row-state">${blocked}</small>` : null}
                </span><span class="ib-count" title="Owned">×${p.items[it.id]}</span>
              </button>
              <${ToolDetails} info=${{ name: it.name, tags: itemTags(it, cfg), desc: it.desc, odds: itemOdds(it) }} />
            </div>`;
          })}
        </div>`}
      </section>
      <section class="ip-sec ip-shop">
        <h3 class="ip-head">Item shop</h3>
        ${!p.shopOwned ? html`<button class="btn-ghost shop-buy" disabled=${!!E.shopUnlockBlock(game)} onClick=${props.onBuy}>
          ${p.campaignRules && p.campaignRules.bans.shopUnlock ? 'Shop forbidden by challenge' : 'Unlock shop'} · <${Art} id="sun" /> ${cfg.shopUnlockCost}
        </button>
        ${p.gold < cfg.shopUnlockCost ? html`<p class="note small">Need ${cfg.shopUnlockCost - p.gold} more sun to unlock the shop.</p>` : null}`
        : html`<div class="shop-list">
          ${D.SUPPORT_ITEMS.map(function (it) {
            var stock = E.shopStockOf(p, it.id), restockIn = E.shopRestockIn(p, it.id);
            var blocked = reasonText(itemBuyReason(game, it.id));
            return html`<div key=${it.id} class="tool-row">
              <button class="shop-item" aria-disabled=${!!blocked}
                onClick=${blocked ? null : function () { props.onBuyItem(it.id); }}>
                <span class="ib-icon"><${Art} kind="items" id=${it.id} /></span>
                <span class="ib-name">${it.name}${blocked ? html`<small class="row-state">${blocked}</small>` : null}</span>
                <span class="shop-right">
                  <span class="shop-price"><${Art} id="sun" /> ${it.cost}</span>
                  <span class="shop-stock">${stock}/${it.stockMax} in stock</span>
                  ${restockIn ? html`<span class="shop-stock out">Restock in ${restockIn} ${restockIn === 1 ? 'round' : 'rounds'}</span>` : null}
                </span>
              </button>
              <${ToolDetails} info=${{ name: it.name, tags: itemTags(it, cfg), desc: it.desc, odds: itemOdds(it) }} />
            </div>`;
          })}
        </div>`}
      </section>
    </div>`;
  }

  function BuildPanel(props) {
    var game = props.game, ui = props.ui, p = game.players[game.current];
    return html`<div class="build-panel">
      <h3>Build a fortress</h3>
      <div class="fort-list">
        ${D.FORTRESSES.map(function (def) {
          var cost = E.fortressCost(game, p.id, def.id);
          var rl = E.rechargeLeft(p, def.id), blocked = plantBlockReason(game, def);
          var selected = ui.typeId === def.id && (ui.mode === 'placing' || ui.mode === 'facing');
          var liveStats = { owner: p.id, type: def.id };
          var rangeEffect = E.hasEffect(p, 'rangeboost');
          var stats = Object.assign({}, def, { damage: E.effDamage(game, liveStats),
            range: def.range ? def.range + (rangeEffect ? rangeEffect.power || 1 : 0) : def.range });
          return html`<div key=${def.id} class="tool-row">
            <button class="fort-btn" aria-pressed=${selected} aria-disabled=${!!blocked}
              onClick=${blocked ? null : function () { props.onPickType(def.id); }}>
              <span class="fb-sprite"><${Art} kind="plants" id=${def.id} /></span>
              <span class="fb-main"><span class="fb-name">${def.name}</span>
                ${blocked ? html`<small class="row-state">${blocked}</small>` : null}
              </span>
              <span class="fb-right">
                <span class=${'fb-cost' + (E.hasEffect(p, 'discount') ? ' disc' : '')}><${Art} id="sun" /> ${cost}</span>
                ${rl > 0 ? html`<span class="fb-recharge"><${Art} id="recharge" /> ${rl} ${rl === 1 ? 'round' : 'rounds'}</span>` : null}
              </span>
            </button>
            <${ToolDetails} info=${{ name: def.name, tags: fortTags(stats), desc: def.desc }} />
          </div>`;
        })}
      </div>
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
          <${Art} id="shovel" /> Buy Shovel — <${Art} id="sun" /> ${cfg.shovelCost}
        </button>
        <div class="note small">Dig up your own plants for a partial refund. Upgrade it to refund up to ${maxPct}%.</div>
      </div>`;
    }
    var upCost = lvl < maxLvl ? E.shovelUpgradeCost(game, lvl) : 0;
    var canUp = lvl < maxLvl && p.gold >= upCost;
    return html`<div class="shovel-box">
      <div class="shovel-head"><${Art} id="shovel" /> Shovel <span class="shovel-lv">Lv ${lvl}/${maxLvl}</span> <span class="shovel-ref">refund ${refundPct}%</span></div>
      <div class="shovel-actions">
        <button class=${'btn-ghost small' + (ownPlants && ui.mode !== 'shovel' ? '' : ' disabled')} disabled=${!ownPlants} onClick=${ui.mode === 'shovel' ? props.onCancel : props.onDig}>
          ${ui.mode === 'shovel' ? 'Cancel' : 'Dig up (' + refundPct + '%)'}
        </button>
        ${lvl < maxLvl ? html`<button class=${'btn-ghost small' + (canUp ? '' : ' disabled')} disabled=${!canUp} onClick=${props.onUpgrade}>
          Upgrade — <${Art} id="sun" /> ${upCost}
        </button>` : html`<span class="note small">Max level — ${maxPct}% refund.</span>`}
      </div>
    </div>`;
  }

  function LogPanel(props) {
    var ref = useRef(null);
    var atEnd = useRef(true), wasShown = useRef(false);
    var latest = props.log[props.log.length - 1];
    React.useLayoutEffect(function () {
      if (ref.current && (atEnd.current || (props.shown && !wasShown.current))) ref.current.scrollTop = ref.current.scrollHeight;
      wasShown.current = props.shown;
    }, [latest && latest.seq, props.shown]);
    function rememberPosition(e) {
      var log = e.currentTarget;
      atEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    }
    return html`<div class="log" aria-label="Turn history" role="region" tabIndex=${props.log.length ? 0 : -1} ref=${ref} onScroll=${rememberPosition}>
      ${props.log.length ? props.log.map(function (l, i) { return html`<div key=${l.seq == null ? i : l.seq} class=${'logline lk-' + l.kind}>${l.text}</div>`; })
        : html`<div class="note small">No turn events yet.</div>`}
    </div>`;
  }

  // ===================================================================
  var KIND_ICON = { gift: '🎁', debuff: '☣️', mixed: '🎭', shop: '🛒', meta: '🌐' };
  var KIND_LABEL = { gift: 'Gift', debuff: 'Hazard', mixed: 'Mixed tile', shop: 'Merchant', meta: 'Meta event' };
  var BOARD_LOG_KINDS = ['reset', 'hit', 'boom', 'lap', 'shield'];

  function EventReveal(props) {
    var result = props.result;
    return html`<div class=${'reveal ' + result.kind} data-result=${result.kind}>
      <strong>${result.title}</strong>
      ${result.lines.length ? html`<ul class="reveal-lines">${result.lines.slice(0, 2).map(function (line, i) {
        return html`<li key=${i}>${line}</li>`;
      })}</ul>` : null}
      ${result.lines.length > 2 ? html`<small>More in Turn history</small>` : null}
    </div>`;
  }

  function signedDelta(value) { return (value > 0 ? '+' : '−') + Math.abs(value); }

  function useBoardFeedback(game, synced) {
    var before = useRef(null), key = useRef(0);
    var _batch = useState([]), batch = _batch[0], setBatch = _batch[1];
    var _result = useState(null), result = _result[0], setResult = _result[1];
    var _announcement = useState(''), announcement = _announcement[0], setAnnouncement = _announcement[1];

    useEffect(function () {
      var prev = before.current;
      before.current = synced ? game : null;
      if (!synced) { setBatch([]); setResult(null); setAnnouncement(''); return; }
      if (!prev || prev === game) return;
      var lines = game.log.filter(function (line) { return line.seq > prev.logSeq; });
      var event = game.lastEvent, eventChanged = event && (!prev.lastEvent || prev.lastEvent.key !== event.key);

      if (eventChanged) {
        setResult({ kind: event.kind, title: KIND_LABEL[event.kind] || 'Tile result', lines: event.lines.map(function (line) {
          // The full log records when a Curse reduced the nominal reward.
          var logged = lines.find(function (entry) { return entry.text.includes(line.text + ' (cursed'); });
          return logged ? logged.text : line.text;
        }) });
      } else {
        var relevant = lines.filter(function (line) { return BOARD_LOG_KINDS.includes(line.kind); });
        var reset = relevant.find(function (line) { return line.kind === 'reset'; });
        var latest = reset || relevant[relevant.length - 1];
        if (latest) setResult({ kind: latest.kind, title: latest.text, lines: [] });
      }

      var index = tileIndex(game.map), entries = [], stacks = {};
      game.players.forEach(function (p) {
        var prior = prev.players[p.id], tile = index[p.tile];
        if (!prior || !tile) return;
        var hp = p.hp - prior.hp, sun = p.gold - prior.gold;
        var eliminated = prior.alive !== false && p.alive === false;
        var respawned = p.maxHp > prior.maxHp || (p.hp === p.maxHp &&
          (hp || p.tile !== prior.tile) && lines.some(function (line) {
            return line.kind === 'reset' && line.text.startsWith(p.name + ' was wiped out and falls back to a checkpoint');
          }));
        function add(cls, text) {
          var slot = stacks[p.tile] || 0;
          stacks[p.tile] = slot + 1;
          var shared = game.players.some(function (other) { return other.id !== p.id && other.tile === p.tile; });
          entries.push({ key: ++key.current, player: p.name, x: tile.x, y: tile.y, slot: slot, cls: cls,
            text: (shared ? 'Seat ' + (p.id + 1) + ' · ' : '') + text });
        }
        if (eliminated) add('dmg', 'Eliminated · 0 HP');
        else if (respawned) add('heal', 'Respawned · ' + p.hp + '/' + p.maxHp + ' HP');
        else if (hp) add(hp > 0 ? 'heal' : 'dmg', signedDelta(hp) + ' HP · ' + p.hp + '/' + p.maxHp);
        if (sun) add(sun > 0 ? 'goldup' : 'golddn', signedDelta(sun) + ' sun · ' + p.gold);
      });
      if (entries.length) setBatch(entries);
      if (eventChanged || latest || entries.length) {
        var outcome = eventChanged ? KIND_LABEL[event.kind] + '. ' + (event.lines.length ? event.lines[0].text + '.' : '')
          : latest ? latest.text : '';
        var first = entries[0];
        setAnnouncement([outcome, first ? first.player + ', ' + first.text + '.' : '',
          entries.length > 1 ? 'More in Turn history.' : ''].filter(Boolean).join(' '));
      }
    }, [game, synced]);

    useEffect(function () {
      if (!batch.length) return;
      var timeout = setTimeout(function () { setBatch([]); }, 1800);
      return function () { clearTimeout(timeout); };
    }, [batch]);
    useEffect(function () {
      if (!result) return;
      var timeout = setTimeout(function () { setResult(null); }, 3200);
      return function () { clearTimeout(timeout); };
    }, [result]);

    return { floaters: batch, result: result, announcement: announcement };
  }

  function Modal(props) {
    var ref = useRef(null);
    React.useLayoutEffect(function () {
      var dialog = ref.current, opener = document.activeElement;
      dialog.showModal();
      var first = dialog.querySelector('button:not(:disabled)');
      if (first) first.focus({ preventScroll: true });
      return function () {
        dialog.close();
        // Wait for the next render to remove hidden or obsolete controls.
        queueMicrotask(function () {
          if (document.querySelector('dialog[open]')) return;
          if (opener !== document.body && opener.isConnected && opener.getClientRects().length && !opener.disabled) {
            opener.focus({ preventScroll: true });
          } else if (props.restoreFocus) props.restoreFocus();
        });
      };
    }, []);

    function onKey(e) {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
      if (e.key !== 'Tab') return;
      var controls = Array.from(ref.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'))
        .filter(function (control) { return control.getClientRects().length; });
      var first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && e.target === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus(); }
    }
    function close(e) {
      e.preventDefault();
      props.onClose();
    }

    return html`<dialog class=${'match-dialog ' + (props.className || '')} aria-label=${props.label}
      aria-labelledby=${props.labelledBy} ref=${ref} onKeyDown=${onKey} onCancel=${close}
      onClick=${function (e) { if (e.target === ref.current) props.onClose(); }}>
      ${props.children}
    </dialog>`;
  }

  // Doubles as a chooser: with `choices` it lists them and passes the picked key to run().
  function ConfirmDialog(props) {
    var c = props.confirm;
    return html`<${Modal} className="confirm-overlay" labelledBy="confirm-message" onClose=${props.onCancel} restoreFocus=${props.restoreFocus}>
      <div class="confirm-card">
        <div class="confirm-icon">${artIcon(c.icon || '❓')}</div>
        <div class="confirm-text" id="confirm-message">${sunText(c.text)}</div>
        ${c.choices ? html`<div class="confirm-choices">
          ${c.choices.map(function (ch) {
            return html`<button key=${ch.key} class="choice-row" onClick=${function () { props.onPick(ch.key); }}>
              <span class="choice-icon">${artIcon(ch.icon)}</span>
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
    <//>`;
  }

  // ===================================================================
  //  GAME
  // ===================================================================
  function matchStatus(room, game, connection, spectator, myTurn, sending) {
    if (connection === 'offline' || connection === 'connecting') return 'Reconnecting to the room…';
    if (connection === 'syncing') return 'Syncing the board…';
    if (sending) return 'Waiting for the server…';
    if (game.winner !== null) return '';
    var seat = room && room.seats.find(function (candidate) { return candidate.playerId === game.current; });
    if (room && !room.seats.some(function (candidate) { return candidate.connected; })) return 'Waiting for a player to reconnect';
    if (seat && seat.kind === 'human' && !seat.connected) {
      if (!room.aiTakeover) return 'Waiting for this player to reconnect';
      return (room.aiLevelVersion ? difficultyName(D.DEFAULT_AI_LEVEL) + ' ' : '') + 'AI covering the disconnected seat';
    }
    var active = game.players[game.current];
    if (active.kind === 'ai') {
      var storedHard = room && room.aiLevelVersion && active.aiLevel === 'hard' && room.aiLevels && !room.aiLevels.includes('hard');
      return 'Bot playing · ' + (active.profileId==='eris'?'Eris':storedHard ? 'Hard AI using Medium policy' : difficultyName(active.aiLevel) + ' AI');
    }
    return room && !myTurn && !spectator ? 'Opponent’s turn' : '';
  }

  function TurnHUD(props) {
    var game = props.game, p = game.players[game.current], phase = game.phase;
    var survival = game.gameMode === 'survival', teams = game.gameMode === '2v2';
    var totalCheckpoints = game.map.checkpoints.length;
    var checked = game.map.checkpoints.filter(function (id) { return p.cpVisited[id]; }).length;
    var phaseLabel = { roll: 'Roll', rolled: 'Rolled', move: 'Moving', fork: 'Choose a branch', action: 'Action', gameover: 'Game over' }[phase];
    var lapGoal = game.targetLaps + (game.targetLaps === 1 ? ' lap' : ' laps');
    var goal = survival ? 'Last player standing' : teams ? 'First player to ' + lapGoal + ' wins for their team' : 'First to ' + lapGoal + ' wins';
    var dice = props.rolling ? props.face : phase === 'rolled' ? game.dice : null;
    var steps = game.pending && (phase === 'move' || phase === 'fork') ? game.pending.stepsLeft : null;
    return html`<header class="game-hud" aria-label="Current turn">
      <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
        ${p.name}. ${props.myTurn && props.online ? 'Your turn. ' : ''}${props.rolling ? 'Rolling.' : phaseLabel + '.'}
        ${phase === 'fork' && steps != null ? steps + (steps === 1 ? ' step left.' : ' steps left.') : ''}
        ${props.status || ''}
      </div>
      <div class="turn-banner" style=${{ '--pc': seatInk(p) }}>
        <div class="turn-identity">
          <span class="avatar-badge">${avatarInner(p.avatar, p)}</span>
          <div class="turn-heading">
            <strong class="tb-turn">${p.name}</strong>
            ${p.kind === 'ai' ? html`<span class="current-controller">${botLabel(p)} · Seat ${p.id + 1}</span>` : null}
            <span class="turn-phase">${props.online && props.myTurn ? 'Your turn · ' : ''}${props.rolling ? 'Rolling…' : phaseLabel}
              ${dice != null ? html`<strong class=${'turn-dice' + (props.rolling ? ' rolling' : '')} aria-label=${'Dice ' + dice}> · 🎲 ${dice}</strong>` : null}
              ${steps != null ? html`<strong class="steps-left"> · ${steps} ${steps === 1 ? 'step' : 'steps'} left</strong>` : null}
            </span>
          </div>
        </div>
        <dl class="turn-resources">
          <div><dt>HP</dt><dd>${p.hp}/${p.maxHp}</dd></div>
          <div class="tb-gold"><dt>Sun</dt><dd>${p.gold}</dd></div>
          ${survival ? html`<div><dt>Alive</dt><dd>${game.players.filter(function (pl) { return pl.alive !== false; }).length}/${game.players.length}</dd></div>`
            : html`<div><dt>Laps</dt><dd>${p.laps}/${game.targetLaps}</dd></div>
              ${totalCheckpoints ? html`<div><dt>Checkpoints</dt><dd>${checked}/${totalCheckpoints}</dd></div>` : null}
              ${teams ? html`<div><dt>Team</dt><dd>${p.team === 0 ? 'A' : 'B'}</dd></div>` : null}`}
        </dl>
        <div class="turn-statuses" aria-label="Current player effects">
          ${p.effects.map(function (effect) { var definition = D.EFFECTS[effect.effect]; return html`<span title=${definition.name + ' · ' + definition.desc}>${artIcon(definition.icon)}<span>${definition.forkBased ? effect.power || 1 : effect.turns}</span></span>`; })}
          ${p.aegisStacks ? html`<span title=${'Aegis · ' + p.aegisStacks + ' stacks'}><${Art} kind="items" id="aegis" />${p.aegisStacks}</span>` : null}
        </div>
        <span class="sr-only">${goal}</span>
        ${props.spectator || props.status ? html`<div class="turn-goal">
          ${props.spectator ? html`<span class="spectating">Spectating${props.spectators > 1 ? ' · ' + props.spectators + ' watching' : ''}</span>` : null}
          ${props.status ? html`<strong class="match-status" data-connection=${props.connection}>${props.status}</strong>` : null}
        </div>` : null}
      </div>
    </header>`;
  }

  function Game(props) {
    // Local hotseat owns the game state and mutates it through the engine directly. Online, the
    // authoritative state comes from the server (props.game) and actions are sent as intents —
    // setGame becomes a no-op so nothing local ever fights the broadcast.
    var online = !!props.net;
    var youId = (props.youPlayerId != null) ? props.youPlayerId : null;
    var _g = useState(props.initial); var localGame = _g[0], setLocalGame = _g[1];
    var game = online ? props.game : localGame;
    var latestGame = useRef(game); latestGame.current = game;
    var pending = useRef(false), rollingNow = useRef(false), rollTimer = useRef(null), selectionId = useRef(0);
    var _sending = useState(false), sending = _sending[0], setSending = _sending[1];
    var _notice = useState(null), notice = _notice[0], setNotice = _notice[1];
    useEffect(function () { return function () { clearInterval(rollTimer.current); }; }, []);
    var recording = useRef(null);
    if (!online && !recording.current) recording.current = Replay.create(game, {
      runtime: 'local', aiLevelVersion: D.AI_LEVEL_VERSION, rulesAtStart: window.GGReplayRules,
      catalog: Replay.catalog(D)
    });
    function setGame(g, captured, info) {
      if (online) return;
      var before = latestGame.current;
      Replay.record(recording.current, before, g, Object.assign({}, info, captured && { logs: captured.logs, combat: captured.combat }));
      latestGame.current = g;
      setLocalGame(g);
    }
    function applyLocal(action, apply, source, extra) {
      var before = latestGame.current;
      var captured = Replay.capture(E, function () { return apply(before); });
      if (captured.state !== before) setGame(captured.state, captured, Object.assign({ action: action, source: source || 'automatic' }, extra));
      return captured.state;
    }
    var exportPending = useRef(false), exportTimer = useRef(null);
    var _exportBusy = useState(false), exportBusy = _exportBusy[0], setExportBusy = _exportBusy[1];
    var _exportNote = useState(null), exportNote = _exportNote[0], setExportNote = _exportNote[1];
    function saveMatch(data) {
      var blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      var url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url;
      link.download = 'garden-gauntlet-' + (data.finalState.gameMode || 'race') + '-' + data.startedAt.replace(/[^0-9TZ]/g, '-') + '.json';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      setExportNote(data.complete ? 'JSON downloaded.' : 'JSON downloaded. Earlier turns are unavailable for this match.');
    }
    function finishExport(message) {
      exportPending.current = false; clearTimeout(exportTimer.current); setExportBusy(false);
      if (message) setExportNote(message);
    }
    function downloadMatch() {
      if (exportPending.current || latestGame.current.winner === null && !(props.room && props.room.campaign && props.room.campaign.result)) return;
      setExportNote(null);
      if (!online) {
        try { saveMatch(Replay.exportMatch(recording.current, latestGame.current, { rulesAtExport: window.GGReplayRules })); }
        catch (error) { setExportNote('Could not prepare JSON. Please try again.'); }
        return;
      }
      exportPending.current = true; setExportBusy(true);
      if (!props.net.exportMatch()) { finishExport('Connection lost. Reconnect and try again.'); return; }
      exportTimer.current = setTimeout(function () { finishExport('Download timed out. Please try again.'); }, 30000);
    }
    useEffect(function () {
      if (!online) return;
      var off = props.net.on(function (msg) {
        if (!exportPending.current) return;
        if (msg.t === 'match_export') {
          finishExport();
          try { saveMatch(msg.data); } catch (error) { setExportNote('Could not save JSON. Please try again.'); }
        } else if (msg.t === 'match_export_error') finishExport(msg.msg);
        else if (msg.t === '_closed' || msg.t === '_error') finishExport('Connection lost. Reconnect and try again.');
      });
      return function () { off(); clearTimeout(exportTimer.current); };
    }, []);
    var _ui = useState({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null });
    var ui = _ui[0], setUi = _ui[1];
    var _tab = useState('build'); var tab = _tab[0], setTab = _tab[1];
    var lastActionTab = useRef('build');
    var _sheet = useState(null); var sheet = _sheet[0], setSheet = _sheet[1];
    var gameRef = useRef(null), sheetOpener = useRef(null), lastGameFocus = useRef(null);
    var _narrow = useState(function () { return window.matchMedia('(max-width: 840px)').matches; });
    var narrow = _narrow[0], setNarrow = _narrow[1];
    var _toolHost = useState(null), toolHost = _toolHost[0], setToolHost = _toolHost[1];
    var _dockHost = useState(null), dockHost = _dockHost[0], setDockHost = _dockHost[1];
    var _actionsHost = useState(null), actionsHost = _actionsHost[0], setActionsHost = _actionsHost[1];
    useEffect(function () { var media = window.matchMedia('(max-width: 840px)'); var changed = function () { setNarrow(media.matches); }; media.addEventListener('change', changed); return function () { media.removeEventListener('change', changed); }; }, []);

    var _rolling = useState(false); var rolling = _rolling[0], setRolling = _rolling[1];
    var _face = useState(1); var face = _face[0], setFace = _face[1];
    var _book = useState(false); var book = _book[0], setBook = _book[1];
    var _guide = useState(false); var guide = _guide[0], setGuide = _guide[1];
    var _resultView = useState('first'), resultView = _resultView[0], setResultView = _resultView[1];
    var feedback = useBoardFeedback(game, !online || props.connection === 'online');
    var _confirm = useState(null); var confirm = _confirm[0], setConfirm = _confirm[1];
    // per-player preference (see loadConfirmPref) — each device decides for itself
    var _cpref = useState(loadConfirmPref()); var confirmActions = _cpref[0], setConfirmActions = _cpref[1];
    function toggleConfirm() { var v = !confirmActions; setConfirmActions(v); saveConfirmPref(v); }
    var _statPrefs = useState(function () {
      return { race: loadPlayerStatPref('race'), '2v2': loadPlayerStatPref('2v2'), survival: loadPlayerStatPref('survival') };
    });
    var statPrefs = _statPrefs[0], setStatPrefs = _statPrefs[1];
    var playerStat = statPrefs[game.gameMode] || 'sun';
    function changePlayerStat(event) {
      var value = event.target.value;
      if (['hp', 'sun', 'laps'].indexOf(value) < 0) return;
      var next = Object.assign({}, statPrefs); next[game.gameMode] = value; setStatPrefs(next);
      try { window.localStorage.setItem('gg_player_stat_' + game.gameMode, value); } catch (e) {}
    }
    var aiActs = useRef(0);    // actions the AI has taken this turn
    var aiTurn = useRef(-1);   // which turn that budget belongs to
    var STEP_DELAY = 360;
    var resetUi = function () { setUi({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); };
    // switching tabs cancels any in-progress board selection (placing / targeting / etc.)
    var selectTab = function (t) {
      resetUi(); setTab(t);
      if (t !== 'history') lastActionTab.current = t;
    };

    function focusGame(selector) {
      var control = gameRef.current && gameRef.current.querySelector(selector);
      if (control && control.getClientRects().length) { control.focus({ preventScroll: true }); return true; }
      return false;
    }
    function restoreDockFocus() {
      var opener = sheetOpener.current;
      if (opener && opener.getClientRects().length) opener.focus({ preventScroll: true });
      else if (!focusGame('.game-dock .btn-primary') && !focusGame('.game-dock [aria-controls="match-info"]')) focusGame('.board-viewport');
    }
    function focusBoard() { focusGame('.board-viewport'); }
    function leaveResults() { setResultView('board'); }
    function closeSheet() { setSheet(null); restoreDockFocus(); }
    function openSheet(next, opener, tool) {
      var sameTool = next === 'tools' && activeTab === tool;
      if (sheet === next && (next === 'info' || sameTool)) { closeSheet(); return; }
      if (tool && !sameTool) selectTab(tool);
      sheetOpener.current = opener;
      setSheet(next);
      if (sheet === next) focusGame('#match-tools .sheet-close');
    }
    function aimOnBoard(next) {
      var selection = Object.assign({ turn: game.turn, phase: game.phase, id: ++selectionId.current }, next);
      var issue = selectionIssue(game, selection, canAct);
      if (issue) { rejectSelection(issue); return; }
      setNotice(null);
      setUi(selection);
      if (sheet) { setSheet(null); focusGame('.board-viewport'); }
    }

    function exitBoardChoice() {
      resetUi();
      if (!focusGame('.game-dock .btn-primary')) focusGame('.board-viewport');
    }
    function rejectSelection(text) {
      if (gameRef.current && gameRef.current.querySelector('.board-selection:focus-within')) focusBoard();
      setConfirm(null);
      resetUi();
      setNotice(text);
    }
    function askConfirm(opts) {
      if (!canAct) return;
      if (!confirmActions) { opts.run(); return; }
      askChoice(opts);
    }
    function askChoice(opts) { if (canAct) setConfirm(Object.assign({ turn: game.turn, phase: game.phase }, opts)); }
    function confirmNo() {
      setConfirm(null);
      if (confirm && confirm.targeting && ui.mode !== 'facing') setUi(Object.assign({}, ui, { targetKey: null }));
    }
    function confirmPick(key) {
      if (!confirm) return;
      if (invalidSelection || invalidChoice) { rejectSelection(invalidSelection || invalidChoice); return; }
      setConfirm(null);
      confirm.run(key);
    }
    function leaveMatch() {
      props.onQuit();
      requestAnimationFrame(function () {
        var heading = document.querySelector('.setup .title');
        if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
      });
    }
    function askQuit() {
      setConfirm({ icon: '🚪', yes: props.spectator ? 'Stop watching' : 'Leave', no: 'Stay',
        text: props.spectator ? 'Stop watching and return to the menu?' : 'Leave the game and return to the menu?',
        run: leaveMatch });
    }

    // Release the pending action when the room responds or the connection closes.
    useEffect(function () {
      if (!online) return;
      return props.net.on(function (msg) {
        var wasPending = pending.current;
        if ((wasPending && (msg.t === 'state' || msg.t === 'step' || msg.t === 'error')) || msg.t === '_closed') {
          pending.current = false;
          setSending(false);
        }
        if (wasPending && msg.t === '_closed') rejectSelection('Connection lost. Check the refreshed board before trying again.');
        if (wasPending && msg.t === 'error') rejectSelection(msg.msg || msg.code);
      });
    }, []);

    // walk one tile at a time so the move is watchable (LOCAL only — online, the server pumps
    // the walk and we just render the {t:'step'} broadcasts it sends).
    useEffect(function () {
      if (online) return;
      if (game.phase !== 'move') return;
      var t = setTimeout(function () { applyLocal({ type: 'advanceMove' }, function (g) { return E.advanceMove(g, null); }); }, STEP_DELAY);
      return function () { clearTimeout(t); };
    }, [game]);

    // No reroll to decide? Skip the "Move" button — auto-commit shortly after the
    // dice settles (brief pause so the player still sees the number).
    useEffect(function () {
      if (online) return;   // online: the current player presses Move (or the server-side AI does)
      if (game.phase === 'rolled' && !rolling && game.winner === null &&
          (game.players[game.current].rerolls <= 0 || game.chosenRoll)) {
        var t = setTimeout(function () { applyLocal({ type: 'move' }, E.commitMove); }, 550);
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
      if (rolling || confirm) return;
      if (game.phase === 'move') return;
      if (game.phase === 'rolled' && (p.rerolls <= 0 || game.chosenRoll)) return; // auto-commit effect has it
      if (aiTurn.current !== game.turn) { aiTurn.current = game.turn; aiActs.current = 0; resetUi(); }
      var t = setTimeout(function () {
        if (aiActs.current >= AI_MAX_ACTIONS) { applyLocal({ type: 'endTurn' }, E.endTurn, 'ai', { reason: 'turn-cap' }); return; }
        aiActs.current += 1;
        var act = AI.decide(game);
        if (act.type === 'roll') { doRoll(act); return; }      // keep the dice animation and AI turn memory
        var next = applyLocal(act, function (g) { return AI.apply(g, act); }, 'ai');
        // Keep the accepted fallback distinct from the attempted action.
        if (next === game && act.type !== 'endTurn') applyLocal({ type: 'endTurn' }, E.endTurn, 'ai', { reason: 'engine-rejected', attemptedAction: act });
      }, AI_DELAY);
      return function () { clearTimeout(t); };
    }, [game, rolling, confirm]);

    var p = game.players[game.current];
    var readySnipers = game.fortresses.filter(function (f) { return readySniper(f, p.id); });
    var noSniper = E.hasEffect(p, 'nosniper');

    // Online actions are never replayed after a reconnect. Keep one pending intent
    // until the room accepts it or returns a rejection.
    function act(intent, localFn) {
      setNotice(null);
      if (!online) {
        var before = latestGame.current, next = applyLocal(intent, localFn, 'human');
        if (next === before) rejectSelection('That action is no longer available.');
        return;
      }
      if (pending.current) return;
      if (props.connection !== 'online' || !props.net.intent(intent)) {
        rejectSelection('Connection lost. Your action was not sent.');
        return;
      }
      pending.current = true;
      setSending(true);
    }

    function doRoll(aiAction) {
      if (rollingNow.current || latestGame.current.phase !== 'roll') return;
      if (online) { act({ a: 'roll' }); return; }
      var isAI = aiAction && aiAction.type === 'roll';
      var captured = Replay.capture(E, function () { return isAI ? AI.apply(latestGame.current, aiAction) : E.rollDice(latestGame.current); });
      var next = captured.state, info = { action: isAI ? aiAction : { type: 'roll' }, source: isAI ? 'ai' : 'human' };
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setGame(next, captured, info); return; }
      rollingNow.current = true;
      setRolling(true);
      var spins = 0;
      rollTimer.current = setInterval(function () {
        setFace(1 + Math.floor(Math.random() * 6)); spins++;
        if (spins > 9) {
          clearInterval(rollTimer.current);
          rollingNow.current = false;
          setRolling(false);
          setFace(next.dice);
          setGame(next, captured, info);
        }
      }, 65);
    }
    function doReroll() { act({ a: 'reroll' }, E.useReroll); }
    function doMove() { resetUi(); act({ a: 'move' }, E.commitMove); }
    function onForkClick(tid) {
      if (!canAct || phase !== 'fork' || !game.pending.forkOptions.includes(tid)) return;
      act({ a: 'advance', tile: tid }, function (state) { return E.advanceMove(state, tid); });
    }

    function onPickType(typeId) { aimOnBoard({ mode: 'placing', typeId: typeId, facing: 'N' }); }
    function startSnipe(fid) { aimOnBoard({ mode: 'sniper', sniperFortId: fid }); }
    function startDig() { aimOnBoard({ mode: 'shovel' }); }
    function onFacing(direction) { setUi(Object.assign({}, ui, { facing: direction })); }

    function useItem(id, target) {
      act({ a: 'useItem', itemId: id, target: target }, function (state) { return E.useItem(state, id, target); });
    }

    function onBoardTarget(key) {
      var choice = selectionChoices(game, ui, canAct);
      var target = choice && choice.targets.find(function (t) { return t.key === key; });
      if (!target) { rejectSelection('That target is no longer available.'); return; }
      var next = Object.assign({}, ui, { targetKey: key });
      if (choice.kind === 'plot') {
        var def = E.fortDef(ui.typeId);
        next.plotId = target.cell.id;
        if (def.directional && ui.mode !== 'facing') {
          setUi(Object.assign(next, { mode: 'facing' }));
          return;
        }
        var facing = ui.facing || 'N';
        var cost = E.fortressCost(game, p.id, def.id);
        confirmTarget(next, { kind: 'plants', id: def.id }, 'Plant it',
          'Plant ' + def.name + (def.directional ? ' facing ' + D.FACINGS[facing].label : '') + ' for ☀️ ' + cost + '?',
          function () {
            act({ a: 'build', plotId: key, typeId: def.id, facing: facing },
              function (state) { return E.buildFortress(state, key, def.id, facing); });
          });
        return;
      }
      if (choice.kind === 'shovel') {
        confirmTarget(next, '🪏', 'Dig up', 'Dig up ' + target.label + '?',
          function () { act({ a: 'shovel', fortressId: key }, function (state) { return E.shovelFortress(state, key); }); });
        return;
      }
      if (ui.mode === 'sniper') {
        var fid = ui.sniperFortId;
        var sniper = E.fortDef(game.fortresses.find(function (f) { return f.id === fid; }).type);
        confirmTarget(next, { kind: 'plants', id: sniper.id }, 'Fire', 'Fire ' + sniper.name + ' at ' + target.label + '?', function () {
          act({ a: 'fireSniper', fortressId: fid, targetPlayerId: target.player },
            function (state) { return E.fireSniper(state, fid, target.player); });
        });
        return;
      }
      var item = E.itemDef(ui.itemId);
      var args = choice.kind === 'player' ? { playerId: target.player } : choice.kind === 'item-fortress' ?
        { fortressId: key } : { x: target.cell.x, y: target.cell.y };
      confirmTarget(next, { kind: 'items', id: item.id }, 'Use', 'Use ' + item.name + ' on ' + target.label + '?',
        function () { useItem(item.id, args); });
    }

    function confirmTarget(selection, icon, yes, text, apply) {
      setUi(selection);
      askConfirm({ icon: icon, yes: yes, text: text, targeting: true, run: function () { resetUi(); apply(); } });
    }

    function onUseItem(it) {
      var block = itemUseReason(game, it.id);
      if (block) { rejectSelection(reasonText(block)); return; }
      function validate(state) { return reasonText(itemUseReason(state, it.id)); }
      if (it.target === 'steps') {
        var opts = [];
        for (var n = it.minSteps; n <= it.maxSteps; n++) opts.push(n);
        askChoice({ icon: { kind: 'items', id: it.id }, text: 'Name your next move. This replaces your roll.', validate: validate,
          choices: opts.map(function (steps) { return { key: steps, icon: { kind: 'ui', id: 'dice' }, label: 'Move ' + steps }; }),
          run: function (steps) { useItem(it.id, { steps: steps }); } });
      } else if (it.target === 'effect') {
        var effects = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
        askChoice({ icon: { kind: 'items', id: it.id }, text: 'Cure which effect?', validate: function (state) {
          return validate(state) || (effects.some(function (e) {
            return !E.hasEffect(state.players[state.current], e.effect);
          }) ? 'The available effects changed. Choose again.' : null);
        },
          choices: effects.map(function (e) {
            var d = D.EFFECTS[e.effect];
            return { key: e.effect, icon: d.icon, label: d.name, sub: d.desc };
          }),
          run: function (effect) { useItem(it.id, { effect: effect }); } });
      } else if (it.target === 'none') {
        askConfirm({ icon: { kind: 'items', id: it.id }, yes: 'Use', text: 'Use ' + it.name + '?', validate: validate,
          run: function () { useItem(it.id, null); } });
      } else {
        aimOnBoard({ mode: 'item-' + it.target, itemId: it.id });
      }
    }

    function buyShovel() { act({ a: 'buyShovel' }, E.buyShovel); }
    function upgradeShovel() { act({ a: 'upgradeShovel' }, E.upgradeShovel); }
    function buyShop() { act({ a: 'buyShop' }, E.buyShop); }
    function buyItem(itemId) {
      var it = E.itemDef(itemId);
      askConfirm({ icon: { kind: 'items', id: it.id }, yes: 'Buy', text: 'Buy ' + it.name + ' for ☀️ ' + it.cost + '?',
        validate: function (state) { return reasonText(itemBuyReason(state, itemId)); },
        run: function () { act({ a: 'buyItem', itemId: itemId }, function (state) { return E.buyItem(state, itemId); }); } });
    }

    function endTurn() {
      if (!canAct) return;
      askConfirm({ icon: '↵', yes: 'End turn', text: 'End ' + p.name + "'s turn?",
        run: function () { resetUi(); act({ a: 'endTurn' }, E.endTurn); } });
    }

    var phase = game.phase;
    // Local hotseat: whoever's turn it is sits at the same screen, so controls are always live.
    // Online: only the seat that matches this client (youId) may act.
    var myTurn = online ? !props.spectator && game.current === youId : p.kind !== 'ai';
    var readyToPlay = !online || props.connection === 'online' && !(props.room && props.room.campaign && (props.room.campaign.paused || E.skipsTurn(game)));
    var canAct = myTurn && readyToPlay && game.winner === null && !sending;
    var myTurnActive = myTurn && readyToPlay && game.winner === null && ['roll', 'rolled', 'action'].includes(phase);
    var invalidSelection = selectionIssue(game, ui, myTurn && readyToPlay && game.winner === null);
    var invalidChoice = confirm && confirm.turn != null ?
      (!readyToPlay ? 'Connection lost. Wait for the room to sync.' :
        !myTurn || confirm.turn !== game.turn || confirm.phase !== phase ? 'The turn or phase changed. Choose the action again.' :
        confirm.validate ? confirm.validate(game) : null) : null;

    useEffect(function () {
      var issue = invalidSelection || invalidChoice;
      if (issue) rejectSelection(issue);
    }, [invalidSelection, invalidChoice]);

    useEffect(function () {
      if (sheet) focusGame(sheet === 'tools' ? '#match-tools .sheet-close' : '#match-info .sheet-close');
    }, [sheet]);

    useEffect(function () {
      if (sheet === 'tools' && myTurn && !myTurnActive && tab !== 'history') closeSheet();
    }, [myTurnActive, myTurn, tab]);

    // Follow other players in History, then return to the player's last action tab.
    // Hotseat treats each human turn as playable; AI turns and spectators follow History.
    useEffect(function () {
      if (myTurn) {
        setTab(lastActionTab.current);
        if (sheet === 'tools') closeSheet();
      } else {
        setTab('history');
        if (narrow && game.winner === null) setSheet('tools');
      }
    }, [myTurn, game.current]);

    // CSS and the media query below share the same breakpoint. Only move focus
    // when its control is hidden by the new layout.
    useEffect(function () {
      var layout = window.matchMedia('(max-width: 840px)');
      function onLayout(e) {
        var previous = lastGameFocus.current;
        if (!e.matches) setSheet(null);
        if (!previous || previous.getClientRects().length) return;
        if (e.matches) {
          var tool = previous.closest('[data-tool]');
          if (tool && focusGame('.sheet-switch[data-tool="' + tool.dataset.tool + '"]')) return;
          if (focusGame('.header-players')) return;
        } else {
          if (previous.closest('#match-info, [data-info]') && focusGame('#match-info .pcard summary')) return;
          if (focusGame('#match-tools [aria-pressed="true"]') || focusGame('#match-info .pcard summary')) return;
        }
        focusGame('.board-viewport');
      }
      layout.addEventListener('change', onLayout);
      return function () { layout.removeEventListener('change', onLayout); };
    }, []);

    // keyboard shortcuts: R roll · Enter move/end · Esc cancel/close · Space skip a step
    useEffect(function () {
      function onKey(e) {
        if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        if (confirm || book || guide || game.winner !== null) return;
        var element = e.target && e.target.closest ? e.target : null;
        if (element && element.closest('textarea, input:not([type="checkbox"]):not([type="radio"]), [contenteditable]:not([contenteditable="false"])')) return;
        var control = element && element.closest('button, a, select, summary, input');
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return; }
        if (e.key === 'Escape') {
          if (sheet) { e.preventDefault(); closeSheet(); }
          else if (ui.mode !== 'idle') { e.preventDefault(); exitBoardChoice(); }
          return;
        }
        if (control || e.repeat) return;
        if (!canAct) return;
        if (e.key === ' ' || e.key === 'Spacebar') { if (!online && phase === 'move') { e.preventDefault(); applyLocal({ type: 'advanceMove' }, function (g) { return E.advanceMove(g, null); }); } return; }
        if (e.key === 'Enter') {
          if (phase === 'action' && ui.mode === 'idle') { e.preventDefault(); endTurn(); }
          else if (phase === 'rolled' && (online || (p.rerolls > 0 && !game.chosenRoll))) { e.preventDefault(); doMove(); }
          return;
        }
        if ((e.key === 'r' || e.key === 'R') && phase === 'roll' && !rolling) { e.preventDefault(); doRoll(); }
      }
      window.addEventListener('keydown', onKey);
      return function () { window.removeEventListener('keydown', onKey); };
    }, [game, ui, confirm, book, guide, rolling, phase, sheet, canAct]);

    // ---- action-phase tab model (Build / Items / Shovel / Snipe) ----
    var ownedGlobals = game.fortresses.filter(function (f) { return f.owner === game.current && E.fortDef(f.type).global; });
    var buildDot = D.FORTRESSES.some(function (def) { return !plantBlockReason(game, def); });
    var ownedItemCount = D.SUPPORT_ITEMS.reduce(function (a, it) { return a + (p.items[it.id] || 0); }, 0);
    var itemsDot = (!p.usedItemThisTurn && ownedItemCount > 0) ||
      (p.shopOwned ? D.SUPPORT_ITEMS.some(function (it) { return p.gold >= it.cost && E.shopStockOf(p, it.id) > 0; }) : p.gold >= game.config.shopUnlockCost);
    var ownPlants = game.fortresses.filter(function (f) { return f.owner === game.current; }).length;
    var shovelDot = p.shovelOwned
      ? (ownPlants > 0 || (p.shovelLevel < E.SHOVEL_MAX_LEVEL && p.gold >= E.shovelUpgradeCost(game, p.shovelLevel)))
      : p.gold >= game.config.shovelCost;
    var snipeDot = readySnipers.length > 0 && !noSniper;
    var tabDefs = [];
    if (myTurnActive) {
      if (phase === 'action') tabDefs.push({ id: 'build', icon: '🔨', label: 'Build', dot: buildDot });
      tabDefs.push({ id: 'items', icon: '🎒', label: 'Items', dot: itemsDot });
      if (phase === 'action') tabDefs.push({ id: 'shovel', icon: '🪏', label: 'Shovel', dot: shovelDot });
      if (phase === 'action' && ownedGlobals.length) tabDefs.push({ id: 'snipe', icon: '🏹', label: 'Snipe', dot: snipeDot });
    }
    tabDefs.push({ id: 'history', label: 'Turn history' });
    var visibleTabIds = tabDefs.map(function (t) { return t.id; });
    var activeTab = !myTurn ? 'history' : visibleTabIds.indexOf(tab) >= 0 ? tab : visibleTabIds[0];

    // primary bottom-bar action for the current phase (online: only on your own turn)
    var primaryAction = null;
    if (!canAct) primaryAction = null;
    else if (!rolling && phase === 'roll') primaryAction = html`<button class="btn-primary big" onClick=${doRoll}><${Art} id="dice" /> Roll</button>`;
    else if (!rolling && phase === 'rolled' && p.rerolls > 0 && !game.chosenRoll) primaryAction = html`<div class="bar-roll">
        <button class="btn-primary" onClick=${doMove}>Move ${game.dice}</button>
        <button class="btn-ghost" onClick=${doReroll}><${Art} id="clover" /> Reroll (${p.rerolls})</button>
      </div>`;
    // online has no auto-commit effect, so the mover always needs an explicit Move button
    else if (online && !rolling && phase === 'rolled') primaryAction = html`<button class="btn-primary big" onClick=${doMove}>Move ${game.dice}</button>`;
    else if (phase === 'action') primaryAction = html`<button class="btn-primary big" onClick=${endTurn}>End turn ↵</button>`;

    var status = matchStatus(props.room, game, props.connection, props.spectator, myTurn, sending);
    var selecting = phase === 'fork' || ui.mode !== 'idle';
    var phaseTitle = phase === 'fork' ? 'Choose a branch' : ui.mode === 'facing' ? 'Aim ' + D.FACINGS[ui.facing].label.toLowerCase() : ui.mode === 'placing' ? 'Pick a plot' : phase === 'roll' ? 'Your next move' : phase === 'rolled' ? 'Ready to move' : phase === 'move' ? 'Moving through the garden' : phase === 'gameover' ? 'The garden is settled' : canAct ? 'Plan your turn' : 'Turn in progress';
    var phaseNote = phase === 'fork' ? game.pending.stepsLeft + (game.pending.stepsLeft === 1 ? ' step left. Pick the tile you’ll land on.' : ' steps left. Choose your route.') : ui.mode === 'placing' ? 'Choose a marked plot beside the road.' : ui.mode === 'facing' ? 'Choose a direction, then plant.' : !myTurnActive ? status || 'Follow the current turn on the board.' : 'Build, use items, or keep moving.';

    return html`
      <div class="game" data-phase=${phase} data-selecting=${selecting} ref=${gameRef} onFocusCapture=${function (e) { lastGameFocus.current = e.target; }}>
        <header class="game-header"><button class="game-brand" onClick=${askQuit}><${Art} kind="plants" id="sunbud" /><span>Garden <b>Gauntlet</b></span></button>
          ${online && props.roomCode ? html`<div class="header-room">${props.room && props.room.campaign ? props.room.campaign.stageName + (props.room.campaign.runType === 'coop' ? ' · Co-op' : ' · Solo') : 'Room'} <${CopyCode} code=${props.roomCode} /></div>` : null}
          <nav aria-label="Game references"><button class="btn-ghost header-players" data-info="true" aria-controls="match-info" aria-expanded=${sheet === 'info'} onClick=${function (e) { openSheet('info', e.currentTarget); }}>Players</button><button class="btn-ghost" aria-label="How to play" onClick=${function () { setGuide(true); }}><${Art} id="help" /><span class="header-guide-label">Guide</span></button><button class="btn-ghost" onClick=${function () { setBook(true); }}>Almanac</button></nav>
        ${props.room && props.room.campaign ? html`<details class="campaign-active-rules"><summary aria-label=${props.room.campaign.stageName + ' · Active challenges: ' + props.room.campaign.challengeIds.length + '/4'}><span class="campaign-rules-label">Active challenges: </span>${props.room.campaign.challengeIds.length}/4</summary><div class="campaign-rules-popup"><b>${props.room.campaign.stageName} · ${props.room.campaign.runType === 'coop' ? 'Co-op' : 'Solo'} · ${bossLabel(props.room.campaign.boss)} boss</b>${props.room.campaign.challengeIds.length ? html`<ul>${(props.room.campaign.challenges || []).map(function (c) { return html`<li key=${c.id}><b>${c.title}</b> — ${c.description}</li>`; })}</ul>` : html`<p>No active challenges.</p>`}</div></details>` : null}
        </header>
        <${TurnHUD} game=${game} myTurn=${myTurn} online=${online} rolling=${rolling} face=${face}
          spectator=${props.spectator} spectators=${props.spectators} status=${status} connection=${props.connection} />

        <aside class="sidebar match-info" id="match-info" aria-label="Match information" data-open=${sheet === 'info'}>
          <div class="sheet-head">
            <h2>Match information</h2>
            <button class="btn-ghost icon sheet-close" aria-label="Close match information" onClick=${closeSheet}>×</button>
          </div>
          <div class="mobile-turn-details"><h3>Current turn</h3><${PlayerCard} p=${p} expanded=${true} mode=${game.gameMode} stat=${playerStat} targetLaps=${game.targetLaps} income=${nextIncome(game, p)} /></div>
          <label class="player-stat-setting"><span>Show stat</span>
            <select aria-label="Player summary stat" value=${playerStat} onChange=${changePlayerStat}>
              <option value="hp">HP</option><option value="sun">Sun</option><option value="laps">Laps</option>
            </select>
          </label>
          <h2 class="sr-only">Other players</h2>
          <div class="players">
            ${game.players.filter(function (pl) { return pl.id !== game.current; }).map(function (pl) {
              return html`<${PlayerCard} key=${pl.id} p=${pl} active=${pl.id === game.current} mode=${game.gameMode} stat=${playerStat}
                targetLaps=${game.targetLaps} income=${nextIncome(game, pl)}
                targetable=${canAct && playerTargetAllowed(game, ui, pl)} onTarget=${function (pid) { onBoardTarget('player-' + pid); }} />`;
            })}
          </div>
          ${props.spectator ? html`<button class="btn-ghost small quit" onClick=${askQuit}>Stop watching</button>` : null}
        </aside>

        <${Board} game=${game} ui=${invalidSelection ? { mode: 'idle' } : ui} canAct=${canAct} floaters=${feedback.floaters} result=${feedback.result}
          onForkClick=${onForkClick} onTarget=${onBoardTarget} onUnavailable=${rejectSelection} notice=${notice}
          controlsHost=${narrow ? dockHost : toolHost} actionsHost=${actionsHost} confirmActions=${confirmActions} onToggleConfirm=${toggleConfirm}
          onFacing=${onFacing} onConfirmBuild=${function () { onBoardTarget(ui.plotId); }} onCancel=${exitBoardChoice} />

        <section class="sidebar match-tools" id="match-tools" aria-label="Match tools" data-open=${sheet === 'tools'}>
          <div class="phase-heading"><h2>${activeTab === 'history' ? 'Turn history' : phaseTitle}</h2><p>${phaseNote}</p></div>
          <div class="phase-controls-host" ref=${setToolHost}></div>
          <div class="sheet-head">
            <h2>${tabDefs.find(function (t) { return t.id === activeTab; }).label}</h2>
            <button class="btn-ghost icon sheet-close" aria-label="Close tools" onClick=${closeSheet}>×</button>
          </div>
          <div class="tabbar" aria-label="Tools" role="group">
            ${tabDefs.map(function (t) {
              return html`<button key=${t.id} class=${'tab' + (t.id === activeTab ? ' sel' : '')} data-tool=${t.id} aria-pressed=${t.id === activeTab} onClick=${function () { selectTab(t.id); }}>
                ${t.icon ? html`<span class="tab-icon">${artIcon(t.icon)}</span>` : null}<span class="tab-label">${t.label}</span>${t.dot ? html`<span class="tab-dot" title="Action available" aria-hidden="true"></span>` : null}
              </button>`;
            })}
          </div>

          <div class="tab-body" data-tool=${activeTab}>
            ${activeTab === 'history' ? html`<${LogPanel} log=${game.log} shown=${!narrow || sheet === 'tools'} />` : null}
            ${activeTab === 'build' ? html`<${BuildPanel} game=${game} ui=${ui} onPickType=${onPickType} />` : null}
            ${activeTab === 'items' ? html`<${ItemsPanel} game=${game} ui=${ui} onUseItem=${onUseItem} onBuy=${buyShop} onBuyItem=${buyItem} />` : null}
            ${activeTab === 'shovel' ? html`<${ShovelPanel} game=${game} ui=${ui} onBuy=${buyShovel} onUpgrade=${upgradeShovel} onDig=${startDig} onCancel=${resetUi} />` : null}
            ${activeTab === 'snipe' ? html`<div class="snipe-panel">
              ${noSniper ? html`<div class="note small">🌫️ Fog blocks your snipers this turn.</div>` : null}
              ${!noSniper && readySnipers.length ? html`<div class="snipe-box">${readySnipers.map(function (f) { return html`<button key=${f.id} class="btn-warn" onClick=${function () { startSnipe(f.id); }}><${Art} kind="plants" id="cactus" /> Fire ${E.fortDef(f.type).name}</button>`; })}</div>` : null}
              ${!noSniper && !readySnipers.length ? html`<div class="note small">Your snipers are recharging.</div>` : null}
            </div>` : null}
          </div>

        </section>

        <footer class="game-dock" aria-label="Turn actions">
          ${phase === 'fork' ? html`<div class="dock-phase-heading"><h2>${phaseTitle}</h2><p>${phaseNote}</p></div>` : null}
          <div class="dock-selection-host" ref=${setDockHost}></div>
          <div class="selection-actions-host" ref=${setActionsHost}></div>
          ${primaryAction && !selecting ? html`<div class="action-bar">${primaryAction}</div>` : null}
          ${game.winner !== null && resultView !== 'first' ? html`<button class="btn-ghost result-trigger" onClick=${function () { setResultView('reopened'); }}>Match result</button>` : null}
          <nav class="sheet-switches" aria-label="Match panels">
            ${tabDefs.map(function (t) {
              var expanded = sheet === 'tools' && activeTab === t.id;
              return html`<button key=${t.id} class="btn-ghost sheet-switch" data-tool=${t.id}
                aria-controls="match-tools" aria-expanded=${expanded}
                onClick=${function (e) { openSheet('tools', e.currentTarget, t.id); }}>${t.label}</button>`;
            })}

          </nav>
        </footer>

        ${confirm ? html`<${ConfirmDialog} confirm=${confirm} onYes=${function () { confirmPick(); }} onPick=${confirmPick} onCancel=${confirmNo}
          restoreFocus=${restoreDockFocus} />` : null}
        <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">${feedback.announcement}</div>
        ${book ? html`<${Book} onClose=${function () { setBook(false); }} restoreFocus=${restoreDockFocus} />` : null}
        ${guide ? html`<${HowToPlay} onClose=${function () { setGuide(false); }} restoreFocus=${restoreDockFocus} />` : null}

        ${game.winner !== null && resultView !== 'board' && !book && !guide && !confirm ? (function () {
          var champ = game.players[game.winner];
          var is2v2 = game.gameMode === '2v2' && game.winnerTeam != null;
          var teamMates = is2v2 ? game.players.filter(function (pl) { return pl.team === game.winnerTeam; }) : [champ];
          var title = game.campaign ? (champ.campaignSide === 'humans' ? (props.spectator ? 'Players win!' : game.campaign.runType === 'coop' ? 'Your team wins!' : 'Stage cleared!') : 'The boss wins!') : is2v2 ? ('Team ' + (game.winnerTeam === 0 ? 'A' : 'B') + ' wins!')
            : game.gameMode === 'survival' ? (champ.name + ' survives!')
            : (champ.name + ' wins!');
          var sub = is2v2 ? ('First team home on ' + game.map.name + '.')
            : game.gameMode === 'survival' ? ('Last plant standing on ' + game.map.name + '.')
            : ('Completed ' + game.targetLaps + ' laps of ' + game.map.name + '.');
          return html`<${Modal} labelledBy="match-result-title" onClose=${leaveResults} restoreFocus=${focusBoard}>
          <div class="win-card" style=${{ '--pc': seatInk(champ) }}>
            <div class="win-avatar">${teamMates.map(function (m) { return html`<span key=${m.id} class="win-av-one" style=${{ background: seatInk(m) }}>${avatarInner(m.avatar, m)}</span>`; })}</div>
            <h2 id="match-result-title">${title}</h2>
            <p>${sub}</p>
            ${props.room && props.room.campaign ? html`<${CampaignAward} campaign=${props.room.campaign} spectator=${props.spectator} onRetry=${props.onRetrySave} />` : null}
            ${props.onRestart ? html`<${CampaignResultActions} room=${props.room} connection=${props.connection} onRestart=${props.onRestart} onChange=${props.onChangeChallenges} onBack=${leaveMatch} error=${props.campaignError} />` : html`<button class="btn-primary big" onClick=${leaveMatch}>${props.spectator ? 'Back to menu' : 'Play again'}</button>`}
            <button class="btn-ghost" onClick=${downloadMatch} disabled=${exportBusy}>${exportBusy ? 'Preparing JSON…' : 'Download match JSON'}</button>
            ${exportNote ? html`<p role="status">${exportNote}</p>` : null}
            <button class="btn-ghost" onClick=${leaveResults}>View final board</button>
          </div>
        <//>`;
        })() : null}
        ${game.winner === null && props.room && props.room.campaign && props.room.campaign.result ? html`<${Modal} labelledBy="campaign-result-title" onClose=${leaveMatch}>
          <div class="win-card"><h2 id="campaign-result-title">${props.room.campaign.result.outcome === 'interrupted' ? 'Stage interrupted' : 'Stage abandoned'}</h2>
          <p>${({ 'boss-unavailable': 'The selected boss is unavailable. This run cannot award stars.', 'policy-error': 'The boss could not continue with its selected policy. This run cannot award stars.', 'engine-rejected': 'The boss selected an invalid action. This run cannot award stars.', 'turn-cap': 'The boss exceeded its action limit. This run cannot award stars.' })[props.room.campaign.result.reason] || 'This run ended without stars.'}</p><${CampaignAward} campaign=${props.room.campaign} spectator=${props.spectator} onRetry=${props.onRetrySave} />
          ${props.spectator ? html`<button class="btn-ghost" onClick=${leaveMatch}>Back to menu</button>` : html`<${CampaignResultActions} room=${props.room} connection=${props.connection} onRestart=${props.onRestart} onChange=${props.onChangeChallenges} onBack=${leaveMatch} error=${props.campaignError} />`}
          <button class="btn-ghost" onClick=${downloadMatch} disabled=${exportBusy}>${exportBusy ? 'Preparing JSON…' : 'Download match JSON'}</button>${exportNote ? html`<p role="status">${exportNote}</p>` : null}</div>
        <//>` : null}
      </div>`;
  }

  function CampaignAward(props) {
    var c = props.campaign, player = c.receipt && c.receipt.players[0];
    if(props.spectator)return html`<section class="campaign-award"><p role="status">${c.saveStatus==='saved'?'Stage result saved.':c.saveStatus==='error'?'The stage result is waiting to be saved.':'Saving stage result…'}</p><p>Stars belong to the original players of this run.</p></section>`;
    if (!c.receipt) return html`<div role="status"><p>${c.saveStatus === 'error' ? 'Could not save the result. Retrying…' : 'Saving result…'}</p>${c.saveStatus === 'error' ? html`<button class="btn-ghost" onClick=${props.onRetry}>Retry save</button>` : null}</div>`;
    var before = player && player.previous, after = player && player.progress;
    var upgrades = before && Math.max(0, Math.min(before.coopBest, after.soloBest) - before.soloBest);
    var improved = before && (after.soloBest > before.soloBest || after.coopBest > before.coopBest);
    return html`<section class="campaign-award" aria-label="Saved campaign result"><p role="status">Result saved.</p>${player ? html`<p>${player.summary.matchText}</p>
      <div class="campaign-record-change"><div><span>Previous record</span><${CampaignStars} solo=${before.soloBest} coop=${before.coopBest} /></div><span aria-hidden="true">→</span><div><span>Current record</span><${CampaignStars} solo=${after.soloBest} coop=${after.coopBest} /></div></div>
      <p>${player.summary.recordText}</p><p>${improved ? 'New personal best.' : 'Your previous best is preserved.'}${upgrades ? ' '+upgrades+' Co-op '+(upgrades===1?'star upgraded':'stars upgraded')+' to Solo blue.' : ''}</p>
      ${player.unlockBotId ? html`<p role="status">Bot unlocked: ${(Profiles.get(player.unlockBotId)||{}).name||player.unlockBotId}</p>` : null}` : null}</section>`;
  }

  function CampaignResultActions(props) {
    var c=props.room.campaign,host=c.runType!=='coop'||props.room.youSlot===props.room.hostSlot;
    return html`<div class="campaign-result-actions"><button class="btn-primary big" disabled=${!c.receipt||props.connection!=='online'||!host} onClick=${props.onRestart}>Restart stage</button>
      ${!host ? html`<p class="field-note">The host can restart the group. You can also choose another stage.</p>` : null}
      <button class="btn-ghost" onClick=${props.onChange}>Change challenges</button><button class="btn-ghost" onClick=${props.onBack}>Back to stages</button>
      ${props.error ? html`<p class="note error" role="alert">${props.error}</p>` : null}</div>`;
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
    var _tab = useState('login'), tab = _tab[0], setTab = _tab[1];
    var _email = useState(''), email = _email[0], setEmail = _email[1];
    var _pass = useState(''), pass = _pass[0], setPass = _pass[1];
    var _name = useState(''), name = _name[0], setName = _name[1];
    var _error = useState(null), error = _error[0], setError = _error[1];
    var _busy = useState(false), busy = _busy[0], setBusy = _busy[1];
    var _show = useState(false), showPass = _show[0], setShowPass = _show[1];
    var _play = useState(''), play = _play[0], setPlay = _play[1];
    var inFlight = useRef(false);
    var registering = tab === 'register';
    var submitTitle = registering ? 'Create account' : 'Log in';

    function submit(e) {
      e.preventDefault();
      if (inFlight.current || !email.trim() || !pass) return;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      var body = { email: email.trim(), password: pass };
      if (registering) body.displayName = name;
      api('POST', registering ? '/auth/register' : '/auth/login', body).then(function (response) {
        if (response.status >= 200 && response.status < 300 && response.json.accessToken) {
          saveAuth({ accessToken: response.json.accessToken, refreshToken: response.json.refreshToken, user: response.json.user });
          props.onAuthed(play || 'home');
        } else setError(authErr(response.json.error));
      }).catch(function () { setError('Could not reach the server. Try again.'); }).finally(function () {
        inFlight.current = false;
        setBusy(false);
      });
    }
    function switchMode(value) { setTab(value); setError(null); setShowPass(false); }

    return html`<main class="setup authgate">
      <${ScreenHeader} title="Garden Gauntlet" />
      <${PlayEntries} choice=${play} disabled=${busy} onPick=${setPlay} />
      <form class="op-panel auth-card" onSubmit=${submit} aria-busy=${busy} aria-describedby=${error ? 'auth-error' : null}>
        <div class="acc-tabs" role="group" aria-label="Account action">
          <button type="button" class="btn-ghost" aria-pressed=${!registering} disabled=${busy} onClick=${function () { switchMode('login'); }}>Log in</button>
          <button type="button" class="btn-ghost" aria-pressed=${registering} disabled=${busy} onClick=${function () { switchMode('register'); }}>Create account</button>
        </div>
        <label class="field"><span class="field-label">Email</span>
          <input class="txt" type="email" autocomplete="username" required value=${email}
            onInput=${function (e) { setEmail(e.target.value); }} />
        </label>
        <div class="field">
          <label class="field-label" htmlFor="auth-password">Password</label>
          <div class="field-pass">
            <input id="auth-password" class="txt" type=${showPass ? 'text' : 'password'} required
              autocomplete=${registering ? 'new-password' : 'current-password'} value=${pass}
              onInput=${function (e) { setPass(e.target.value); }} />
            <button type="button" class="btn-ghost pass-toggle" onClick=${function () { setShowPass(!showPass); }}
              aria-label=${showPass ? 'Hide password' : 'Show password'}>${showPass ? 'Hide' : 'Show'}</button>
          </div>
        </div>
        ${registering ? html`<label class="field"><span class="field-label">Display name <small>(optional)</small></span>
          <input class="txt" maxlength="24" autocomplete="nickname" value=${name} onInput=${function (e) { setName(e.target.value); }} />
        </label>` : null}
        ${error ? html`<p id="auth-error" class="note error" role="alert">${error}</p>` : null}
        ${busy ? html`<p role="status" class="field-note">${registering ? 'Creating your account…' : 'Signing in…'}</p>` : null}
        <button class="btn-primary big" type="submit" disabled=${busy}>${submitTitle}</button>
      </form>
    </main>`;
  }

  // Personal account page (§8): edit display name + avatar (persisted to the DB), see match
  // history, log out. Reached from the home menu.
  function AccountPage(props) {
    var auth = loadAuth(), user = (auth && auth.user) || {};
    var _name = useState(user.displayName || ''), name = _name[0], setName = _name[1];
    var _avatar = useState(user.avatar || '🌱'), avatar = _avatar[0], setAvatar = _avatar[1];
    var _busy = useState(false), busy = _busy[0], setBusy = _busy[1];
    var _processing = useState(false), processing = _processing[0], setProcessing = _processing[1];
    var _message = useState(null), message = _message[0], setMessage = _message[1];
    var fileRef = useRef(null), request = useRef(false);
    var dirty = name.trim() !== (user.displayName || '') || avatar !== (user.avatar || '🌱');
    function save(e) {
      e.preventDefault();
      if (request.current || processing || !dirty) return;
      if (!name.trim()) { setMessage({ error: true, text: 'Enter a display name.' }); return; }
      request.current = true;
      setBusy(true);
      setMessage(null);
      api('PATCH', '/me', { displayName: name.trim(), avatar: avatar }).then(function (response) {
        if (response.status !== 200) throw new Error();
        updateAuthUser(response.json.user);
        setMessage({ text: 'Profile saved.' });
        if (props.onChanged) props.onChanged();
      }).catch(function () { setMessage({ error: true, text: 'Could not save your profile. Try again.' }); })
        .finally(function () { request.current = false; setBusy(false); });
    }
    function uploadAvatar(e) {
      var file = e.target.files && e.target.files[0]; e.target.value = '';
      if (!file) return;
      setProcessing(true);
      setMessage(null);
      cropImageFile(file, function (url) {
        setAvatar(url);
        setProcessing(false);
      }, function () {
        setProcessing(false);
        setMessage({ error: true, text: 'Could not read this image. Choose another photo.' });
      });
    }
    function logout() { api('POST', '/auth/logout').catch(function () {}); clearAuth(); props.onLogout(); }

    return html`<main class="setup account-page">
      <${ScreenHeader} title="Your account" onBack=${props.onBack} />
      <form class="op-panel account-profile" aria-busy=${busy || processing} onSubmit=${save}>
        <div class="acc-head">
          <span class="acc-avatar" role="img" aria-label="Avatar preview">${avatarInner(avatar)}</span>
          <div><strong class="acc-dn">${user.displayName}</strong><p class="field-note">${user.email}</p></div>
        </div>
        <label class="field"><span class="field-label">Display name</span>
          <input class="txt" value=${name} maxlength="24" required disabled=${busy} onInput=${function (e) { setName(e.target.value); }} />
        </label>
        <fieldset class="account-avatars" disabled=${busy || processing}>
          <legend>Avatar</legend>
          <div class="avatar-grid">
            ${AVATAR_EMOJI.map(function (emoji) {
              return html`<button key=${emoji} type="button" class="av-pick" aria-pressed=${avatar === emoji}
                onClick=${function () { setAvatar(emoji); }}>${emoji}</button>`;
            })}
          </div>
          <input type="file" accept="image/*" hidden ref=${fileRef} onChange=${uploadAvatar} />
          <div class="acc-avatar-actions">
            <button type="button" class="btn-ghost" onClick=${function () { fileRef.current.click(); }}>Upload photo</button>
            ${isImgAvatar(avatar) ? html`<button type="button" class="btn-ghost" onClick=${function () { setAvatar('🌱'); }}>Use emoji</button>` : null}
          </div>
        </fieldset>
        ${processing ? html`<p class="field-note" role="status">Preparing the photo…</p>` : null}
        ${message ? html`<p class=${'note ' + (message.error ? 'error' : '')} role=${message.error ? 'alert' : 'status'}>${message.text}</p>` : null}
        <button class="btn-primary" type="submit" disabled=${busy || processing || !dirty}>${busy ? 'Saving…' : 'Save changes'}</button>
      </form>
      <section class="op-panel">
        <h2>Recent games</h2>
        <${MatchHistory} userId=${user.id} />
      </section>
      <button class="btn-ghost danger" onClick=${logout}>Log out</button>
    </main>`;
  }

  function MatchHistory(props) {
    var _matches = useState(null), matches = _matches[0], setMatches = _matches[1];
    var _error = useState(false), error = _error[0], setError = _error[1];
    var _retry = useState(0), retry = _retry[0], setRetry = _retry[1];
    useEffect(function () {
      var live = true;
      setError(false); setMatches(null);
      api('GET', '/matches').then(function (response) {
        if (response.status !== 200 || !Array.isArray(response.json.matches)) throw new Error();
        if (live) setMatches(response.json.matches);
      }).catch(function () { if (live) setError(true); });
      return function () { live = false; };
    }, [props.userId, retry]);

    if (error) return html`<div class="history-error">
      <p class="note error" role="alert">Could not load your match history.</p>
      <button class="btn-ghost" onClick=${function () { setRetry(retry + 1); }}>Retry history</button>
    </div>`;
    if (matches === null) return html`<p class="note" role="status">Loading history…</p>`;
    if (!matches.length) return html`<p class="note">No games recorded yet.</p>`;
    return html`<ul class="history">
      ${matches.slice(0, 8).map(function (match) {
        var players = match.players || [];
        var me = players.find(function (player) { return player.userId === props.userId; });
        var won = me && me.result === 'win';
        var map = match.mapName || (D.MAPS[match.mapId] || {}).name ||
          (/^(custom|upload):/.test(match.mapId || '') ? 'Custom map' : (match.mapId || 'Unknown map'));
        var date = new Date(match.createdAt || match.at);
        return html`<li key=${match.id} class=${'hist-row' + (won ? ' win' : '')}>
          <strong class="hr-map">${map}</strong>
          <span class="hr-res">${won ? 'Win' : me ? 'Loss' : 'Recorded'}</span>
          <span class="hr-meta">${players.length} players · ${match.turns} turns
            ${players.filter(function (player) { return player.kind === 'ai' && player.aiLevel; }).map(function (player) {
              return player.profileId==='eris'?html` · Eris`:html` · ${difficultyName(D.migrateAiLevel(player.aiLevel, match.aiLevelVersion))} AI`;
            })}
            ${Number.isFinite(date.getTime()) ? html`· <time dateTime=${date.toISOString()}>${date.toLocaleDateString()}</time>` : null}
          </span>
        </li>`;
      })}
    </ul>`;
  }

  // Room snapshots repeat the immutable map. Keep the reference until a new
  // match so board geometry and tile indexes stay cached through move steps.
  function roomGame(previous, next, seq) {
    if (!previous || seq === 0 || previous.mapId !== next.mapId || previous.map.id !== next.map.id) return next;
    return Object.assign({}, next, { map: previous.map });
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
    var _copy = useState(''), copy = _copy[0], setCopy = _copy[1], timer = useRef(null);
    useEffect(function () { return function () { clearTimeout(timer.current); }; }, []);
    function done(message) {
      setCopy(message); clearTimeout(timer.current);
      timer.current = setTimeout(function () { setCopy(''); }, 1800);
    }
    function fallback() {
      var field = document.createElement('textarea'), previous = document.activeElement, success = false;
      field.value = props.code;
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(field);
      try { field.select(); success = document.execCommand('copy'); }
      catch (error) { success = false; }
      finally { field.remove(); if (previous) previous.focus(); }
      done(success ? 'Copied' : 'Select the code to copy it.');
    }
    function doCopy() {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(props.code).then(function () { done('Copied'); }, fallback);
      else fallback();
    }
    return html`<span class=${'copy-code ' + (props.className || '')}>
      <strong class="cc-code">${props.code}</strong><button class="btn-ghost small copy-btn" aria-label="Copy room code" onClick=${doCopy}>Copy</button>
      <span class="copy-result" role="status">${copy}</span>
    </span>`;
  }

  function OnlineSetup(props) {
    var auth = loadAuth(), me = (auth && auth.user) || {};
    var _code = useState(''), code = _code[0], setCode = _code[1];
    var _map = useState(D.MAPS.medium ? 'medium' : D.MAP_LIST[0].id), mapId = _map[0], setMapId = _map[1];
    var _cfg = useState(cfgDefaults), cfg = _cfg[0], setCfg = _cfg[1];
    var _action = useState('create'), action = _action[0], setAction = _action[1];
    var waiting = props.conn !== 'online' || props.pending;
    var mode = cfg.gameMode || 'race';
    function create(e) {
      e.preventDefault();
      if (!waiting) props.onCreate({ name: me.displayName, mapId: mapId,
        config: Object.assign({}, cfg, { targetLaps: cfg.defaultTargetLaps }) });
    }
    function join(e) {
      e.preventDefault();
      if (!waiting && code.length === 5) props.onJoin({ name: me.displayName, code: code });
    }

    return html`<main class="setup online-setup">
      <${ScreenHeader} title="Online multiplayer" onBack=${props.onBack} />
      <div class="room-entry-meta">
        <span class="playing-as"><span class="acc-avatar small">${avatarInner(me.avatar || '🌱')}</span> <strong>${me.displayName}</strong></span>
        <span role="status" class=${'conn-status ' + (props.conn === 'online' ? 'on' : 'wait')}>
          ${props.conn === 'online' ? 'Connected' : props.conn === 'syncing' ? 'Syncing the room…'
            : props.conn === 'offline' ? 'Reconnecting…' : 'Connecting…'}
        </span>
      </div>
      <div class="acc-tabs" role="group" aria-label="Room setup">
        <button class="btn-ghost" type="button" aria-pressed=${action === 'create'} disabled=${props.pending}
          onClick=${function () { setAction('create'); }}>Create a room</button>
        <button class="btn-ghost" type="button" aria-pressed=${action === 'join'} disabled=${props.pending}
          onClick=${function () { setAction('join'); }}>Join a room</button>
      </div>
      ${props.error ? html`<p class="note error" role="alert">${props.error}</p>` : null}
      ${action === 'create' ? html`<form class="online-create" noValidate onSubmit=${create} aria-busy=${props.pending}>
        <${ModePicker} name="online-mode" mode=${mode}
          onChange=${function (value) { setCfg(Object.assign({}, cfg, { gameMode: value })); }} />
        <${MapPicker} name="online-map" value=${mapId} onChange=${setMapId} />
        <div class="match-fieldset"><h2>Seats</h2>
          <p class="field-note">${mode === '2v2' ? '2v2 needs four seats. Team A uses seats 1 and 4. Team B uses seats 2 and 3.' :
            'Invite friends or add AI to fill two to four seats in the lobby.'}</p>
        </div>
        <${MatchGoal} mode=${mode} value=${cfg.defaultTargetLaps}
          onChange=${function (value) { setCfg(Object.assign({}, cfg, { defaultTargetLaps: value })); }} />
        <details class="settings-disclosure"><summary>Customize advanced settings</summary>
          <${GameSettingsPanel} cfg=${cfg} mapId=${mapId} onChange=${setCfg} advancedOnly=${true} />
        </details>
        <button class="btn-primary big" type="submit" disabled=${waiting}>${props.pending ? 'Creating room…' : 'Create room'}</button>
      </form>` : html`<form class="op-panel" onSubmit=${join} aria-busy=${props.pending}>
        <label class="field"><span class="field-label">Room code</span>
          <input class="txt code-input" value=${code} maxlength="5" pattern="[A-Z0-9]{5}" required
            placeholder="ABCDE" autocapitalize="characters" autocomplete="off"
            onInput=${function (e) { setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '')); }} />
        </label>
        <button class="btn-primary big" type="submit" disabled=${waiting || code.length !== 5}>${props.pending ? 'Joining room…' : 'Join room'}</button>
      </form>`}
    </main>`;
  }

  function Lobby(props) {
    var room = props.room, net = props.net;
    var isHost = room.youSlot != null && room.youSlot === room.hostSlot;
    var uploadRef = useRef(null);
    var _uploadError = useState(''), uploadError = _uploadError[0], setUploadError = _uploadError[1];
    var mySeat = room.seats[room.youSlot];
    var _showCfg = useState(false); var showCfg = _showCfg[0], setShowCfg = _showCfg[1];
    // Host owns the shared game config locally and pushes changes to the server; it is not
    // reset from broadcasts (the host is the source of truth for settings).
    var _cfg = useState(function () { return Object.assign(cfgDefaults(), room.config || {}, { defaultTargetLaps: room.targetLaps }); });
    var cfg = _cfg[0], setCfg = _cfg[1];
    useEffect(function () {
      if (isHost && props.conn === 'online') setCfg(Object.assign(cfgDefaults(), room.config, { defaultTargetLaps: room.targetLaps }));
    }, [isHost, props.conn]);
    function pushCfg(next) { if (props.conn !== 'online') return; setCfg(next); net.lobbyConfig({ config: Object.assign({}, next, { targetLaps: next.defaultTargetLaps }) }); }
    var _cp = useState(loadConfirmPref()); var confirmActions = _cp[0], setConfirmActions = _cp[1];
    function toggleConfirm(v) { setConfirmActions(v); saveConfirmPref(v); }
    // config presets (§9) — host only, saved to the signed-in account
    var authed = !!(loadAuth() && loadAuth().user);
    var _presets = useState(null); var presets = _presets[0], setPresets = _presets[1];
    function refreshPresets() { api('GET', '/presets').then(function (r) { if (r.status === 200) setPresets(r.json.presets); }).catch(function () { setPresets([]); }); }
    // custom maps the host can pick (own + public) — §15.1
    var _maps = useState({ mine: [], public: [] }); var customMaps = _maps[0], setCustomMaps = _maps[1];
    useEffect(function () { if (isHost && authed) { refreshPresets(); api('GET', '/maps').then(function (r) { if (r.status === 200) setCustomMaps({ mine: r.json.mine, public: r.json.public }); }).catch(function () {}); } }, [isHost, authed]);
    // Host uploads a map .json file to use just for this room (validated server-side) — §15.1.
    function onUploadMap(e) {
      var f = e.target.files && e.target.files[0]; e.target.value = '';
      if (!f) return;
      setUploadError('');
      f.text().then(function (text) {
        var json = JSON.parse(text), validation = window.GGMaps.validateMap(json);
        if (!validation.ok) { setUploadError(validation.error); return; }
        net.lobbyConfig({ mapJson: json });
      }).catch(function () { setUploadError('Could not read a valid map JSON file.'); });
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
    var active = room.seats.filter(function (seat) { return seat.kind !== 'open'; });
    var notReady = active.filter(function (seat) { return seat.kind === 'human' && (!seat.ready || !seat.connected); });
    var lobbyMode = roomCfg.gameMode || 'race';
    var levels = room.aiLevels || ['easy', 'hard'];
    var connected = props.conn === 'online', canEdit = isHost && connected;
    var requirements = [];
    if (!connected) requirements.push('Wait for the room to reconnect.');
    if (lobbyMode === '2v2' && active.length !== 4) requirements.push('2v2 needs four occupied seats.');
    else if (active.length < 2) requirements.push('Fill at least two seats.');
    if (notReady.length) requirements.push('Waiting for Ready from ' + notReady.map(function (seat) { return seat.name; }).join(', ') + '.');
    if(room.seats.some(function(s){return s.kind==='ai'&&s.profileId==='eris';})&&!(room.botProfiles||[]).some(function(p){return p.id==='eris';}))requirements.push('Eris is unavailable in this mode or this host has not unlocked her. Choose another bot.');
    var canStart = canEdit && !requirements.length;
    return html`<main class="setup lobby">
      <header class="lobby-header">
        <h1 class="title" tabIndex="-1">Room lobby</h1>
        <div class="room-code"><span>Room code</span><${CopyCode} code=${room.code} /></div>
      </header>
      ${!connected ? html`<p class="note warn" role="status">Reconnecting to the room…</p>` : null}
      ${props.error ? html`<p class="note error" role="alert">${props.error}</p>` : null}
      <section class="match-fieldset">
        <h2>Seats</h2>
        <div class="lobby-seats">
          ${room.seats.map(function (seat) {
            var you = seat.slot === room.youSlot, host = seat.slot === room.hostSlot;
            var human = seat.kind === 'human', bot = seat.kind === 'ai', open = seat.kind === 'open';
            var team = lobbyMode === '2v2' ? (seat.slot === 0 || seat.slot === 3 ? 'A' : 'B') : null;
            var label = 'Seat ' + (seat.slot + 1);
            var slotName = open ? 'Open seat' : seat.name;
            return html`<div key=${seat.slot} class="lobby-seat" style=${{ '--pc': open ? 'var(--line)' : seatInk(seat) }}>
              ${open ? null : html`<span class="ls-av" style=${{ background: seatInk(seat) }}>${avatarInner(seat.avatar)}</span>`}
              <div class="ls-identity">
                <strong class="ls-name">${slotName}${you ? ' (you)' : ''}</strong>
                <span class="ls-details">${label}${host ? ' · Host' : ''}${team ? ' · Team ' + team : ''}
                  ${human ? ' · ' + (seat.connected ? 'Connected' : 'Disconnected') : ''}
                  ${bot ? ' · ' + botLabel(seat) : ''}</span>
              </div>
              ${human ? html`<span class=${'ls-tag' + (seat.ready ? ' ok' : ' wait')}>${seat.ready ? 'Ready' : 'Not ready'}</span>` : null}
              ${isHost ? html`<div class="seat-controls">
                ${open || bot ? html`<label class="field seat-level">
                  <span class="sr-only">${label} controller</span>
                  <select class="txt" disabled=${!canEdit} value=${open ? 'open' : seat.profileId==='eris'?'eris':seat.aiLevel}
                    onChange=${function (e) {
                      var id = e.target.value;
                      var update = { targetSlot: seat.slot, seatKind: id === 'open' ? 'open' : 'ai', aiLevelVersion: D.AI_LEVEL_VERSION, clientAiLevelVersion: D.AI_LEVEL_VERSION };
                      if (id !== 'open') update.slot = { aiLevel: id==='eris'?'hard':id,profileId:id==='eris'?'eris':'builtin-'+id,profileVersion:1 };
                      net.lobbySet(update);
                    }}>
                    <option value="open">Open seat</option>
                    ${bot && seat.profileId==='eris'&&!(room.botProfiles||[]).some(function(p){return p.id==='eris';})?html`<option value="eris" disabled>Eris · unavailable for this mode/host</option>`:null}
                    ${(room.botProfiles||[]).some(function(p){return p.id==='eris';})?html`<option value="eris">Eris</option>`:null}
                    ${bot && seat.profileId!=='eris' && !levels.includes(seat.aiLevel) ? html`<option value=${seat.aiLevel} disabled>${difficultyName(seat.aiLevel)} AI · unavailable</option>` : null}
                    ${levels.map(function (id) { return html`<option key=${id} value=${id}>${difficultyName(id)} AI</option>`; })}
                  </select>
                </label>` : null}
                ${!open ? html`<div class="ls-reorder">
                  <button class="btn-ghost small icon" type="button" aria-label=${'Move ' + label.toLowerCase() + ' up'}
                    disabled=${!canEdit || seat.slot === 0}
                    onClick=${function () { net.reorder({ fromSlot: seat.slot, toSlot: seat.slot - 1 }); }}>↑</button>
                  <button class="btn-ghost small icon" type="button" aria-label=${'Move ' + label.toLowerCase() + ' down'}
                    disabled=${!canEdit || seat.slot === room.seats.length - 1}
                    onClick=${function () { net.reorder({ fromSlot: seat.slot, toSlot: seat.slot + 1 }); }}>↓</button>
                </div>` : null}
                ${human && !you ? html`<button class="btn-ghost small danger" disabled=${!canEdit}
                  aria-label=${'Remove ' + seat.name} onClick=${function () {
                    if (window.confirm('Remove ' + seat.name + ' from the room?')) net.kick({ targetSlot: seat.slot });
                  }}>Kick</button>` : null}
              </div>` : null}
            </div>`;
          })}
        </div>
      </section>
      <div class="lobby-config op-panel">
        <label class="op-label" htmlFor="room-map">Map</label>
        ${isHost
          ? html`<div class="map-pick-row">
            <select id="room-map" class="txt" disabled=${!canEdit} value=${room.mapId} onChange=${function (e) { net.lobbyConfig({ mapId: e.target.value }); }}>
              ${uploaded ? html`<option value=${room.mapId}>${room.mapName} (uploaded)</option>` : null}
              <optgroup label="Built-in">
                ${D.MAP_LIST.map(function (m) { return html`<option key=${m.id} value=${m.id}>${m.name}</option>`; })}
              </optgroup>
              ${customMaps.mine.length ? html`<optgroup label="My maps">${customMaps.mine.map(function (m) { return html`<option key=${m.id} value=${'custom:' + m.id}>${m.name}${m.isPublic ? ' 🌍' : ''}</option>`; })}</optgroup>` : null}
              ${customMaps.public.length ? html`<optgroup label="Community">${customMaps.public.map(function (m) { return html`<option key=${m.id} value=${'custom:' + m.id}>${m.name}${m.ownerName ? ' · ' + m.ownerName : ''}</option>`; })}</optgroup>` : null}
            </select>
            <input type="file" hidden accept=".json,application/json" ref=${uploadRef} onChange=${onUploadMap} />
            <button class="btn-ghost small" disabled=${!canEdit} onClick=${function () { uploadRef.current.click(); }}>Upload map file</button>
            ${uploadError ? html`<p class="note error" role="alert">${uploadError}</p>` : null}
          </div>`
          : html`<div class="txt ro-field">${room.mapName || (D.MAPS[room.mapId] || {}).name || room.mapId}</div>`}
        <div class="cfg-header">
          <span class="op-label">Game settings${isHost ? '' : ' (host controls these)'}</span>
          <button class="btn-ghost small" onClick=${function () { setShowCfg(!showCfg); }}>${showCfg ? 'Hide ▲' : (isHost ? 'Customize ▼' : 'View ▼')}</button>
        </div>
        ${showCfg
          ? html`<${GameSettingsPanel} cfg=${viewCfg} mapId=${room.mapId} readOnly=${!canEdit} onChange=${isHost ? pushCfg : function () {}} />`
          : html`<div class="note small">${cfgSummary(viewCfg)}.${isHost ? ' Click Customize to change.' : ''}</div>`}
        ${isHost && authed ? html`<div class="preset-row">
          <select class="txt" value="" onChange=${function (e) { if (e.target.value) loadPreset(e.target.value); }}>
            <option value="">${(presets && presets.length) ? 'Load a preset…' : 'No saved presets'}</option>
            ${(presets || []).map(function (p) { return html`<option key=${p.id} value=${p.id}>${p.name}</option>`; })}
          </select>
          <button class="btn-ghost small" onClick=${savePreset}>💾 Save preset</button>
        </div>` : null}
        <label class="cfg-toggle ai-takeover">
          <input type="checkbox" checked=${aiTakeover} disabled=${!canEdit}
            onChange=${isHost ? function (e) { net.lobbyConfig({ aiTakeover: e.target.checked }); } : null} />
          <span>If a player disconnects, let the AI take over their turns${aiTakeover ? '' : ' (otherwise the game waits for them)'}</span>
        </label>
        <label class="cfg-toggle allow-spectators">
          <input type="checkbox" checked=${allowSpectators} disabled=${!canEdit}
            onChange=${isHost ? function (e) { net.lobbyConfig({ allowSpectators: e.target.checked }); } : null} />
          <span>Let anyone with the room code watch the game${allowSpectators ? '' : ' (spectators are turned off)'}</span>
        </label>
      </div>
      <label class="cfg-toggle">
        <input type="checkbox" checked=${confirmActions} onChange=${function (e) { toggleConfirm(e.target.checked); }} />
        <span>Ask to confirm my actions (this device only)</span>
      </label>
      <div class="lobby-actions">
        ${mySeat && mySeat.kind === 'human' ? html`<button class=${isHost ? 'btn-ghost' : 'btn-primary'} aria-pressed=${mySeat.ready} disabled=${!connected} onClick=${function () { net.lobbySet({ slot: { ready: !mySeat.ready } }); }}>${mySeat.ready ? '✅ Ready' : 'Ready up'}</button>` : null}
        ${isHost ? html`<button class="btn-primary big" disabled=${!canStart} onClick=${function () { net.start(); }}>Start game</button>` : html`<span class="note small">Waiting for the host to start…</span>`}
        ${requirements.length ? html`<ul class="start-requirements" aria-label="Before starting">${requirements.map(function (reason) {
          return html`<li key=${reason}>${reason}</li>`;
        })}</ul>` : null}
        <button class="btn-ghost small" onClick=${props.onLeave}>Leave</button>
      </div>
    </main>`;
  }

  function OnlineGame(props) {
    var netRef = useRef(null);
    var _conn = useState('connecting'); var conn = _conn[0], setConn = _conn[1];
    var _room = useState(null); var room = _room[0], setRoom = _room[1];
    var _game = useState(null); var game = _game[0], setGame = _game[1];
    var _err = useState(null); var err = _err[0], setErr = _err[1];
    var _pending = useState(false), pending = _pending[0], setPending = _pending[1];
    var request = useRef(false);
    var campaignSent = useRef(false);
    function finishRequest() { request.current = false; setPending(false); }

    useEffect(function () {
      var net = new window.GGNet();
      netRef.current = net;
      var leaving = false, retry = null, refreshedAuth = false;
      function retryConnection() {
        if (leaving || retry !== null) return;
        setConn('offline');
        retry = setTimeout(function () { retry = null; tryConnect(); }, 1200);
      }
      function tryConnect() { net.connect().catch(retryConnection); }
      var off = net.on(function (msg) {
        if (msg.t === '_open') {
          refreshedAuth = false;
          var acc = loadAuth();                          // re-authenticate the socket if signed in
          if (acc && acc.accessToken) net.send({ t: 'auth', token: acc.accessToken });
          setConn('syncing');
          if (!acc || !acc.accessToken) setConn('online');
          return;
        }
        if (msg.t === 'authed') {
          var s = loadSession(), matches = s && (props.campaign ? s.mode === 'campaign' : s.mode !== 'campaign');
          if (props.campaign && props.campaign.request && !campaignSent.current) {
            campaignSent.current = true; net.createCampaign(props.campaign.request);
          } else if (props.campaign && props.campaign.joinCode && !campaignSent.current) { campaignSent.current = true; net.joinRoom({code:props.campaign.joinCode});          } else if (matches && s.code && s.token) net.joinRoom({ code: s.code, resumeToken: s.token });
          else if (props.campaign) net.send({ t: 'resume_campaign' });
          else setConn('online');
          return;
        }
        if (msg.t === '_closed') { finishRequest(); retryConnection(); return; }
        if (msg.t === 'room') { if(msg.campaign && new URLSearchParams(location.search).has('campaign')){var locationUrl=new URL(location.href);locationUrl.searchParams.delete('campaign');history.replaceState(null,'',locationUrl);} finishRequest(); setRoom(msg); setErr(null); if (msg.status === 'lobby') setConn('online'); if (msg.youToken) saveSession({ code: msg.code, token: msg.youToken, mode: msg.campaign ? 'campaign' : 'online', attemptId: msg.campaign && msg.campaign.attemptId }); return; }
        if (msg.t === 'state' || msg.t === 'step') { setGame(function (previous) { return roomGame(previous, msg.game, msg.seq); }); setConn('online'); return; }
        if (msg.t === 'ended') { return; }              // winner is already in the game state
        if (msg.t === 'error') {
          finishRequest();
          if (msg.code === 'bad_token' && !refreshedAuth) {
            refreshedAuth = true;
            api('GET', '/me').then(function (res) { var auth = loadAuth(); if (res.status === 200 && auth && net.status === 'open') net.send({ t: 'auth', token: auth.accessToken }); else { setErr('Sign in again to resume your stage.'); setConn('online'); } }).catch(function(){setErr('Could not reconnect. Check your connection and try again.');setConn('online');});
            return;
          }
          setErr(msg.code === 'kicked' ? 'The host removed you from the room.' : (msg.msg || msg.code));
          if (props.campaign && msg.code === 'campaign_active' && msg.roomCode) { net.joinRoom({ code: msg.roomCode }); return; }
          if (msg.code === 'cannot_resume' || msg.code === 'no_such_room' || msg.code === 'kicked') { clearSession(); setRoom(null); setGame(null); setConn('online'); }
          return;
        }
      });
      tryConnect();
      return function () { leaving = true; if (retry) clearTimeout(retry); off(); net.close(); };
    }, []);

    function startRequest(method, opts) {
      if (request.current || conn !== 'online') return;
      request.current = true;
      setPending(true);
      setErr(null);
      netRef.current[method](opts);
    }
    function onCreate(opts) { startRequest('createRoom', opts); }
    function onJoin(opts) { startRequest('joinRoom', opts); }
    function leaveToMenu(focusChallenges) { clearSession(); if(new URLSearchParams(location.search).has('campaign')){var url=new URL(location.href);url.searchParams.delete('campaign');history.replaceState(null,'',url);} if (netRef.current) { netRef.current.leave(); netRef.current.close(); } props.onQuit(room && room.campaign && room.campaign.stageId, focusChallenges === true); }

    // playing (or ended): hand the authoritative game to the shared Game view
    if (room && room.status !== 'lobby' && game) {
      var mySeat = room.seats[room.youSlot];
      var youPlayerId = mySeat ? mySeat.playerId : null;
      return html`<${Game} key=${room.campaign ? room.campaign.attemptId : room.code} net=${netRef.current} connection=${conn} room=${room} game=${hydrateAvatars(game, room)} youPlayerId=${youPlayerId} roomCode=${room.code} onQuit=${leaveToMenu}
        onRestart=${room.campaign ? function () { setErr(null); netRef.current.restartCampaign(); } : null} onRetrySave=${function () { netRef.current.retryCampaignResult(); }} onChangeChallenges=${function(){leaveToMenu(true);}} campaignError=${err} />`;
    }
    if (room && room.status === 'lobby' && room.campaign) return html`<${CampaignLobby} room=${room} net=${netRef.current} conn=${conn} error=${err} onLeave=${leaveToMenu} />`;
    if (room && room.status === 'lobby') {
      return html`<${Lobby} room=${room} net=${netRef.current} conn=${conn} error=${err} onLeave=${leaveToMenu} />`;
    }
    if (props.campaign) return html`<main class="setup"><${ScreenHeader} title="Campaign" onBack=${leaveToMenu} /><p role="status">${err || (conn === 'offline' ? 'Reconnecting…' : 'Preparing your stage…')}</p><button class="btn-ghost" onClick=${leaveToMenu}>Back to stages</button></main>`;
    return html`<${OnlineSetup} conn=${conn} pending=${pending} error=${err} onCreate=${onCreate} onJoin=${onJoin} onBack=${props.onQuit} />`;
  }

  // ===================================================================
  //  MAP MAKER (§15.1) — draw a board, validate it live, save/load/share, test-play locally.
  // ===================================================================
  var EDITOR_SIZE = 27;
  var EDITOR_TOOLS = [
    ['path', 'Draw road', 'Add points in the same row or column. The road follows the order you draw.'],
    ['start', 'Start', 'Choose the cell where each lap begins.'],
    ['checkpoint', 'Checkpoint', 'Choose a road cell to add or remove a checkpoint.'],
    ['erase', 'Erase', 'Remove a start, checkpoint or point in the current road.']
  ];
  function keyXY(x, y) { return x + ',' + y; }
  function slugId() { return 'draft-' + Math.random().toString(36).slice(2, 8); }
  function emptyRoad() { return { waypoints: [], closed: false }; }
  function grids(origin) { return Array.from({ length: EDITOR_SIZE }, function (_, i) { return origin + i; }); }

  function MapMaker(props) {
    var _paths = useState([emptyRoad()]), paths = _paths[0], setPaths = _paths[1];
    var _active = useState(0), active = _active[0], setActive = _active[1];
    var _start = useState(null), start = _start[0], setStart = _start[1];
    var _cps = useState([]), cps = _cps[0], setCps = _cps[1];
    var _name = useState('My Garden'), name = _name[0], setName = _name[1];
    var _blurb = useState(''), blurb = _blurb[0], setBlurb = _blurb[1];
    var _require = useState(true), requireCheckpoints = _require[0], setRequire = _require[1];
    var _mode = useState('path'), mode = _mode[0], setMode = _mode[1];
    var _id = useState(null), editId = _id[0], setEditId = _id[1];
    var draftId = useRef(slugId());
    var _public = useState(false), isPublic = _public[0], setPublic = _public[1];
    var _records = useState(null), records = _records[0], setRecords = _records[1];
    var _listError = useState(''), listError = _listError[0], setListError = _listError[1];
    var _feedback = useState(null), feedback = _feedback[0], setFeedback = _feedback[1];
    var _json = useState(null), draftJson = _json[0], setDraftJson = _json[1];
    var _cell = useState([0, 0]), cursor = _cell[0], setCursor = _cell[1];
    var _origin = useState([-3, -3]), origin = _origin[0], setOrigin = _origin[1];
    var _jump = useState(['0', '0']), jump = _jump[0], setJump = _jump[1];
    var _saving = useState(false), saving = _saving[0], setSaving = _saving[1];
    var board = useRef(null), wanted = useRef(null), upload = useRef(null), busy = useRef(false);
    var road = paths[active];

    function refresh() {
      setListError('');
      api('GET', '/maps').then(function (response) {
        if (response.status !== 200) throw new Error();
        setRecords(response.json);
      }).catch(function () { setListError('Could not load saved maps.'); });
    }
    useEffect(refresh, []);

    var json = React.useMemo(function () {
      return { id: editId || draftId.current, name: name.trim(), blurb: blurb, requireCheckpoints: requireCheckpoints,
        start: start, checkpoints: cps, paths: paths.filter(function (path) { return path.waypoints.length; }) };
    }, [editId, name, blurb, requireCheckpoints, start, cps, paths]);

    var validation = React.useMemo(function () {
      if (!start) return { ok: false, error: 'Choose Start and place it on the grid.' };
      if (!json.paths.length) return { ok: false, error: 'Draw a road with at least two points.' };
      return window.GGMaps.validateMap(json);
    }, [json, start]);
    var built = validation.built;
    var shape = React.useMemo(function () {
      var c = new Set(cps.map(function (point) { return keyXY(point[0], point[1]); })), routes = {}, points = {};
      var plots = new Set(built ? built.plots.map(function (plot) { return keyXY(plot.x, plot.y); }) : []);
      road.waypoints.forEach(function (point, i) { points[keyXY(point[0], point[1])] = i + 1; });
      paths.forEach(function (path) {
        if (path.waypoints.length < 2) return;
        try {
          var cells = window.GGMaps.expandWaypoints(path.waypoints, path.closed);
          cells.forEach(function (point, i) {
            var key = keyXY(point[0], point[1]), next = cells[i + 1] || (path.closed ? cells[0] : null);
            if (!routes[key]) routes[key] = new Set();
            if (next && next[0] !== point[0]) routes[key].add(next[0] > point[0] ? '→' : '←');
            else if (next && next[1] !== point[1]) routes[key].add(next[1] > point[1] ? '↓' : '↑');
          });
        } catch (error) { /* The validation message is shown next to the editor actions. */ }
      });
      return { checkpoints: c, routes: routes, points: points, plots: plots };
    }, [built, paths, road, cps]);

    function flash(text, error) { setFeedback({ text: text, error: !!error }); }
    function changeRoad(update) {
      setPaths(function (all) { return all.map(function (path, i) { return i === active ? update(path) : path; }); });
    }
    function moveCursor(x, y, center) {
      wanted.current = keyXY(x, y);
      setCursor([x, y]);
      setOrigin(function (old) {
        function limit(value, offset) {
          if (center) return value - Math.floor(EDITOR_SIZE / 2);
          if (value < offset) return value;
          return Math.max(offset, value - EDITOR_SIZE + 1);
        }
        return [limit(x, old[0]), limit(y, old[1])];
      });
    }
    React.useLayoutEffect(function () {
      if (wanted.current == null) return;
      var cell = board.current.querySelector('[data-cell="' + wanted.current + '"]');
      wanted.current = null;
      if (!cell) return;
      cell.focus({ preventScroll: true });
      var cellRect = cell.getBoundingClientRect(), boardRect = board.current.getBoundingClientRect();
      if (cellRect.x < boardRect.x || cellRect.right > boardRect.right) board.current.scrollLeft += cellRect.x - boardRect.x - boardRect.width / 2;
      if (cellRect.y < boardRect.y || cellRect.bottom > boardRect.bottom) board.current.scrollTop += cellRect.y - boardRect.y - boardRect.height / 2;
    }, [cursor, origin]);

    function onGridKey(e) {
      var speed = e.shiftKey ? 5 : 1;
      var delta = { ArrowUp: [0, -speed], ArrowDown: [0, speed], ArrowLeft: [-speed, 0], ArrowRight: [speed, 0] }[e.key];
      if (!delta) return;
      e.preventDefault();
      moveCursor(cursor[0] + delta[0], cursor[1] + delta[1]);
    }

    function onCell(x, y) {
      if (busy.current) return;
      setFeedback(null);
      var key = keyXY(x, y);
      if (mode === 'start') { setStart([x, y]); return; }
      if (mode === 'checkpoint') {
        setCps(shape.checkpoints.has(key) ? cps.filter(function (point) { return keyXY(point[0], point[1]) !== key; }) : cps.concat([[x, y]]));
        return;
      }
      if (mode === 'erase') {
        if (start && keyXY(start[0], start[1]) === key) setStart(null);
        else if (shape.checkpoints.has(key)) setCps(cps.filter(function (point) { return keyXY(point[0], point[1]) !== key; }));
        else changeRoad(function (path) { return Object.assign({}, path, {
          waypoints: path.waypoints.filter(function (point) { return keyXY(point[0], point[1]) !== key; })
        }); });
        return;
      }
      var last = road.waypoints[road.waypoints.length - 1];
      if (last && last[0] === x && last[1] === y) return;
      if (last && last[0] !== x && last[1] !== y) { flash('The new point must share a row or column with the last point.', true); return; }
      changeRoad(function (path) { return Object.assign({}, path, { waypoints: path.waypoints.concat([[x, y]]) }); });
    }
    function newRoad() {
      if (busy.current) return;
      setActive(paths.length);
      setPaths(paths.concat([emptyRoad()]));
      setMode('path');
    }
    function removeRoad() {
      if (busy.current) return;
      var kept = paths.filter(function (_, i) { return i !== active; });
      setPaths(kept.length ? kept : [emptyRoad()]);
      setActive(Math.max(0, active - 1));
    }

    function applyMap(record, owned, source) {
      if (busy.current) return;
      var map = record.json, imported = source === 'import';
      function cell(value) {
        if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isSafeInteger)) {
          throw new Error('Map coordinates must be integer [x, y] cells.');
        }
        return [value[0], value[1]];
      }
      if (!map || typeof map !== 'object' || Array.isArray(map) || (map.paths != null && !Array.isArray(map.paths))) {
        throw new Error('Choose a map JSON object with a paths array.');
      }
      var nextStart = map.start == null ? null : cell(map.start);
      var checkpoints = (map.checkpoints || []).map(cell);
      var mapped = (map.paths || []).map(function (path) {
        return { closed: !!path.closed, waypoints: (path.waypoints || []).map(cell) };
      });
      var mapName = record.name || map.name || 'Imported garden';
      setPaths(mapped.length ? mapped : [emptyRoad()]);
      setActive(0);
      setStart(nextStart);
      setCps(checkpoints);
      setName((owned || imported ? String(mapName) : mapName + ' (copy)').slice(0, 60));
      setBlurb(typeof map.blurb === 'string' ? map.blurb.slice(0, 120) : '');
      setRequire(map.requireCheckpoints !== false);
      setEditId(owned ? record.id : null);
      setPublic(owned && !!record.isPublic);
      setDestination(nextStart || (mapped[0] && mapped[0].waypoints[0]) || [0, 0]);
      setMode('path');
      flash(imported ? 'Imported map.' : 'Opened ' + mapName + '.');
    }
    function setDestination(point) {
      setJump(point.map(String));
      moveCursor(point[0], point[1], true);
    }
    function openSaved(e) {
      var id = e.target.value;
      e.target.value = '';
      if (!id || busy.current) return;
      var mine = records.mine.find(function (item) { return item.id === id; });
      var record = mine || records.public.find(function (item) { return item.id === id; });
      if (record) {
        try { applyMap(record, !!mine); } catch (error) { flash(error.message, true); }
      }
    }
    function newMap() {
      if (busy.current) return;
      draftId.current = slugId();
      applyMap({ json: { name: 'My Garden', paths: [] } }, false, 'import');
      setFeedback(null);
      setDraftJson(null);
    }
    function runSave(method, url, body, onSuccess) {
      if (busy.current) return;
      busy.current = true; setSaving(true); setFeedback(null);
      api(method, url, body).then(function (response) {
        if (response.status >= 200 && response.status < 300) onSuccess(response.json);
        else flash(response.json.msg || 'Could not save the map.', true);
      }).catch(function () { flash('Could not reach the map library. Try again.', true); }).finally(function () {
        busy.current = false; setSaving(false);
      });
    }
    function save() {
      if (!validation.ok) return;
      var body = { name: name.trim(), json: json, isPublic: isPublic };
      runSave(editId ? 'PATCH' : 'POST', editId ? '/maps/' + editId : '/maps', body, function (data) {
        setEditId(data.map.id);
        flash('Saved ' + data.map.name + '.');
        refresh();
      });
    }
    function deleteMap() {
      if (!editId || !window.confirm('Delete "' + name + '" from your maps?')) return;
      runSave('DELETE', '/maps/' + editId, null, function () {
        busy.current = false;
        newMap();
        flash('Map deleted.');
        refresh();
      });
    }
    function importJson(text) {
      try { applyMap({ json: JSON.parse(text) }, false, 'import'); }
      catch (error) { flash(error instanceof SyntaxError ? 'That file is not valid JSON.' : error.message, true); }
    }
    function uploadFile(e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      file.text().then(importJson).catch(function () { flash('Could not read that map file.', true); });
    }
    function downloadJson() {
      var filename = (name || 'map').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'map';
      var url = URL.createObjectURL(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }));
      var a = document.createElement('a'); a.href = url; a.download = filename + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 0);
      flash('Downloaded ' + filename + '.json');
    }

    return html`<main class="setup mapmaker">
      <${ScreenHeader} title="Map Maker" onBack=${props.onBack} />
      <div class="editor-layout">
        <section class="editor-board" aria-label="Track editor">
          <div class="editor-toolbar" role="group" aria-label="Map tools">
            ${EDITOR_TOOLS.map(function (option) {
              return html`<button key=${option[0]} class="btn-ghost" disabled=${saving} aria-pressed=${mode === option[0]}
                onClick=${function () { setMode(option[0]); setFeedback(null); }}>${option[1]}</button>`;
            })}
          </div>
          <div class="editor-caption">
            <span>${EDITOR_TOOLS.find(function (option) { return option[0] === mode; })[2]}</span>
            <output aria-label="Current cell">(${cursor[0]}, ${cursor[1]})</output>
          </div>
          <div class="mm-grid-wrap" ref=${board}>
            <div role="group" aria-label="Map cells" class="mm-grid" onKeyDown=${onGridKey}>
              ${grids(origin[1]).flatMap(function (y) { return grids(origin[0]).map(function (x) {
                var key = keyXY(x, y), directions = shape.routes[key];
                var isStart = !!start && keyXY(start[0], start[1]) === key, isCheckpoint = shape.checkpoints.has(key);
                var plot = shape.plots.has(key), point = shape.points[key];
                var cls = 'mm-cell' + (x === 0 || y === 0 ? ' mm-axis' : '') + (plot ? ' mm-plot' : '') +
                  (directions ? ' mm-road' : '') + (isStart ? ' mm-start' : isCheckpoint ? ' mm-cp' : '') + (point ? ' mm-wp' : '');
                var arrows = directions ? Array.from(directions).join('') : '';
                var label = isStart ? 'Start' : isCheckpoint ? 'Checkpoint' : point ? 'Waypoint ' + point : directions ? 'Road' : plot ? 'Plot' : 'Empty';
                return html`<button type="button" key=${key} class=${cls} data-cell=${key} aria-label=${'Cell ' + x + ', ' + y + ' · ' + label}
                  tabIndex=${x === cursor[0] && y === cursor[1] ? 0 : -1}
                  onFocus=${function () { if (x !== cursor[0] || y !== cursor[1]) setCursor([x, y]); }}
                  onClick=${function () { onCell(x, y); }}>
                  <span aria-hidden="true">${isStart ? '🏁' : isCheckpoint ? '⚑' : point || arrows}</span>
                  ${directions && directions.size > 1 ? html`<small class="mm-branch" title=${'Fork ' + arrows}>${arrows}</small>` : null}
                </button>`;
              }); })}
            </div>
          </div>
          <div class="editor-actions">
            <div id="editor-validation" role="status" class=${'note ' + (validation.ok ? '' : 'warn')}>
              ${validation.ok ? html`Ready to play · <${MapStats} map=${built} />` : validation.error}
            </div>
            ${feedback ? html`<p class=${'note ' + (feedback.error ? 'error' : '')} role=${feedback.error ? 'alert' : 'status'}>${feedback.text}</p>` : null}
            <div class="editor-toolbar">
              <button class="btn-primary" disabled=${!validation.ok || saving} aria-describedby="editor-validation" onClick=${save}>
                ${saving ? 'Saving…' : editId ? 'Save map' : 'Save new map'}</button>
              <button class="btn-ghost" disabled=${!validation.ok || saving} aria-describedby="editor-validation"
                onClick=${function () { props.onTestPlay(json); }}>Test play</button>
            </div>
          </div>
          <div class="editor-road-settings">
            <label class="field"><span class="field-label">Current road</span>
              <select class="txt" value=${active} disabled=${saving} onChange=${function (e) { setActive(Number(e.target.value)); setMode('path'); }}>
                ${paths.map(function (path, i) { return html`<option key=${i} value=${i}>Road ${i + 1} · ${path.waypoints.length} points</option>`; })}
              </select>
            </label>
            <div class="editor-toolbar">
              <button class="btn-ghost" onClick=${newRoad} disabled=${saving}>New road</button>
              <button class="btn-ghost" disabled=${saving || !road.waypoints.length} onClick=${function () {
                changeRoad(function (path) { return Object.assign({}, path, { waypoints: path.waypoints.slice(0, -1) }); });
              }}>Undo point</button>
              <button class="btn-ghost" onClick=${removeRoad} disabled=${saving || (!road.waypoints.length && paths.length === 1)}>Remove road</button>
            </div>
            <label class="cfg-toggle"><input type="checkbox" checked=${road.closed} disabled=${saving}
              onChange=${function () { changeRoad(function (path) { return Object.assign({}, path, { closed: !path.closed }); }); }} />Loop back to first point</label>
            <details class="settings-disclosure"><summary>Jump to coordinates</summary>
              <form class="editor-jump" onSubmit=${function (e) {
                e.preventDefault();
                var point = jump.map(Number);
                if (point.every(Number.isSafeInteger)) setDestination(point);
              }}>
                ${['X', 'Y'].map(function (label, i) {
                  return html`<label class="field" key=${label}>${label}<input class="txt" type="number" value=${jump[i]} required
                    onInput=${function (e) { setJump(jump.map(function (value, j) { return i === j ? e.target.value : value; })); }} /></label>`;
                })}
                <button class="btn-ghost" type="submit">Go to cell</button>
              </form>
            </details>
          </div>
        </section>

        <aside class="editor-controls">
          <section class="op-panel editor-map-settings">
            <h2>Map details</h2>
            <label class="field"><span class="field-label">Name</span><input class="txt" value=${name} maxlength="60" disabled=${saving}
              onInput=${function (e) { setName(e.target.value); }} /></label>
            <label class="field"><span class="field-label">Description (optional)</span><textarea class="txt" rows="2" value=${blurb} maxlength="120" disabled=${saving}
              onInput=${function (e) { setBlurb(e.target.value); }}></textarea></label>
            <label class="cfg-toggle"><input type="checkbox" checked=${requireCheckpoints} disabled=${saving}
              onChange=${function (e) { setRequire(e.target.checked); }} /> Require every checkpoint to complete a lap</label>
            <label class="cfg-toggle"><input type="checkbox" checked=${isPublic} disabled=${saving}
              onChange=${function (e) { setPublic(e.target.checked); }} /> Share in Community</label>

          </section>
          <section class="op-panel editor-library">
            <h2>Map library</h2>
            ${!records && !listError ? html`<p class="field-note" role="status">Loading maps…</p>` : null}
            ${listError ? html`<p class="note error" role="alert">${listError}</p><button class="btn-ghost" onClick=${refresh}>Retry</button>` : null}
            ${records ? html`<label class="field"><span class="field-label">Open saved map</span>
              <select class="txt" disabled=${saving} onChange=${openSaved}>
                <option value="">Choose a saved map</option>
                <optgroup label="My maps">${records.mine.map(function (map) {
                  return html`<option key=${map.id} value=${map.id}>${map.name}</option>`;
                })}</optgroup>
                <optgroup label="Community">${records.public.map(function (map) {
                  return html`<option key=${map.id} value=${map.id}>${map.name} · ${map.ownerName || 'Community'}</option>`;
                })}</optgroup>
              </select>
            </label>` : null}
            <div class="editor-toolbar">
              <button class="btn-ghost" onClick=${newMap} disabled=${saving}>New map</button>
              ${editId ? html`<button class="btn-ghost danger" onClick=${deleteMap} disabled=${saving}>Delete map</button>` : null}
              <input type="file" hidden accept=".json,application/json" ref=${upload} onChange=${uploadFile} />
              <button class="btn-ghost" disabled=${saving} onClick=${function () { upload.current.click(); }}>Upload JSON</button>
              <button class="btn-ghost" onClick=${downloadJson}>Download JSON</button>
            </div>
            <details class="settings-disclosure" onToggle=${function (e) {
              if (e.currentTarget.open) setDraftJson(JSON.stringify(json, null, 2));
            }}>
              <summary>Edit JSON</summary>
              <textarea class="txt mm-json" aria-label="Map JSON" spellcheck="false" value=${draftJson == null ? '' : draftJson}
                onInput=${function (e) { setDraftJson(e.target.value); }}></textarea>
              <button class="btn-ghost" onClick=${function () { importJson(draftJson); }} disabled=${saving}>Apply JSON</button>
            </details>
          </section>
        </aside>
      </div>
    </main>`;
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
      function retryConnection() {
        if (leaving || retry !== null) return;
        setConn('offline');
        retry = setTimeout(function () { retry = null; tryConnect(); }, 1200);
      }
      function tryConnect() { net.connect().catch(retryConnection); }
      var off = net.on(function (msg) {
        if (msg.t === '_open') {
          setConn(watchRef.current.watching ? 'syncing' : 'online');
          var acc = loadAuth(); if (acc && acc.accessToken) net.send({ t: 'auth', token: acc.accessToken });
          if (watchRef.current.watching && watchRef.current.code) net.spectate({ code: watchRef.current.code });
          return;
        }
        if (msg.t === '_closed') { retryConnection(); return; }
        if (msg.t === 'room') { setRoom(msg); setErr(null); if (msg.status === 'lobby') setConn('online'); return; }
        if (msg.t === 'state' || msg.t === 'step') { setGame(function (previous) { return roomGame(previous, msg.game, msg.seq); }); setConn('online'); return; }
        if (msg.t === 'ended') { return; }
        if (msg.t === 'error') {
          setErr(msg.msg || msg.code);
          if (['no_such_room', 'not_watchable', 'spectate_disabled', 'room_closed'].indexOf(msg.code) >= 0) {
            watchRef.current = { watching: false, code: watchRef.current.code }; setWatching(false); setRoom(null); setGame(null); setConn('online');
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
      setConn('syncing');
      netRef.current.spectate({ code: c });
    }
    function stop() { if (netRef.current) netRef.current.unspectate(); watchRef.current = { watching: false, code: '' }; props.onQuit(); }

    if (watching && room && room.status !== 'lobby' && game) {
      return html`<${Game} net=${netRef.current} connection=${conn} room=${room} game=${hydrateAvatars(game, room)} youPlayerId=${null} spectator=${true} spectators=${room.spectators} roomCode=${room.code} onQuit=${stop} />`;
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

  // The catalogue and running games use the same resolved Campaign rules.
  function CampaignStars(props) {
    var d = window.GGCampaignProgress.display(props.solo || 0, props.coop || 0);
    return html`<span class="campaign-stars" role="img" aria-label=${d.blue + ' Solo blue stars, ' + d.gold + ' Co-op gold stars, ' + d.empty + ' Not earned'}>
      ${d.slots.map(function (kind, i) { var label = kind === 'blue' ? 'Solo' : kind === 'gold' ? 'Co-op' : 'Not earned'; return html`<span key=${i} class=${'campaign-star ' + kind} title=${'Star ' + (i + 1) + ': ' + label} aria-hidden="true">${kind === 'blue' ? '★' : kind === 'gold' ? '✦' : '☆'}</span>`; })}
    </span>`;
  }

  function CampaignLobby(props) {
    var room=props.room,c=room.campaign,net=props.net,isHost=room.youSlot===room.hostSlot,mine=room.seats[room.youSlot];
    var _copy=useState(''),copyNote=_copy[0],setCopyNote=_copy[1];
    var humans=room.seats.filter(function(s){return s.kind==='human';}),connected=props.conn==='online';
    var reasons=[];if(humans.length<2)reasons.push('Invite at least one friend (2–3 human accounts).');
    if(humans.some(function(s){return !s.connected;}))reasons.push('All players must be connected.');
    if(humans.some(function(s){return !s.ready;}))reasons.push('Every player must review the rules and ready.');
    if(!c.hostQualified)reasons.push('This host must complete the prerequisite stages.');
    if(!connected)reasons.push('Wait for the connection to sync.');
    var link=location.origin+location.pathname+'?campaign='+room.code;
    function toggle(id,checked){net.campaignConfig(c.stageId,checked?c.challengeIds.concat(id):c.challengeIds.filter(function(x){return x!==id;}));}
    return html`<main class="setup campaign-lobby"><${ScreenHeader} title="Campaign group" onBack=${props.onLeave} />
      <p>Invite friends to beat one boss. A win earns ${c.challengeIds.length+1} gold ${c.challengeIds.length?'stars':'star'} for every original teammate.</p>
      <div class="campaign-invite"><span>Room <${CopyCode} code=${room.code} /></span><button class="btn-ghost" onClick=${function(){if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(link).then(function(){setCopyNote('Invite link copied.');}).catch(function(){setCopyNote('Select the invite link to copy it.');});else setCopyNote('Select the invite link to copy it.');}}>Copy invite link</button></div>
      <label class="field-note">Invite link<input class="txt" readOnly value=${link} onFocus=${function(e){e.target.select();}} /></label><p class="field-note" role="status">${copyNote}</p>
      <section class="match-fieldset"><h2>Stage and challenges</h2>
        <label>Stage<select value=${c.stageId} disabled=${!isHost||!connected} onChange=${function(e){net.campaignConfig(e.target.value,[]);}}>${c.stageOptions.map(function(s){return html`<option key=${s.id} value=${s.id}>${s.name}</option>`;})}</select></label>
        <p>${c.mapName} · ${room.targetLaps} laps · ${bossLabel(c.boss)} boss</p>
        <fieldset class="campaign-challenges"><legend>${c.challengeIds.length}/4 challenges · ${c.challengeIds.length+1} stars on a win</legend>
          ${c.challengeOptions.map(function(ch){return html`<label class="campaign-challenge" key=${ch.id}><input type="checkbox" checked=${c.challengeIds.indexOf(ch.id)>=0} disabled=${!isHost||!connected} onChange=${function(e){toggle(ch.id,e.target.checked);}} /><span><strong>${ch.title}</strong><small>${ch.description}</small><small>Applies to ${Array.from(new Set(ch.modifiers.map(function(m){return m.target==='boss'?'the boss':'all human players';}))).join(' and ')}.</small></span></label>`;})}
        </fieldset>
      </section>
      <section class="campaign-group" aria-label="Campaign players">
        ${room.seats.filter(function(s){return s.kind==='human'||s.kind==='ai';}).map(function(s){var index=humans.indexOf(s);return html`<div class="campaign-member" key=${s.slot}><span class="avatar-badge">${avatarInner(s.avatar,s)}</span><span><strong>${s.name}</strong><small>${s.kind==='ai'?'Fixed boss':s.connected?(s.ready?'Ready':'Not ready'):'Disconnected'}${s.slot===room.hostSlot?' · Host':''}${s.slot===room.youSlot?' · You':''}</small></span>
          ${isHost&&s.kind==='human'?html`<span class="campaign-order"><button class="btn-ghost" aria-label=${'Move '+s.name+' earlier'} disabled=${index===0||!connected} onClick=${function(){net.campaignReorder(s.slot,humans[index-1].slot);}}>↑</button><button class="btn-ghost" aria-label=${'Move '+s.name+' later'} disabled=${index===humans.length-1||!connected} onClick=${function(){net.campaignReorder(s.slot,humans[index+1].slot);}}>↓</button></span>`:null}</div>`;})}
      </section>
      ${props.error?html`<p class="note error" role="alert">${props.error}</p>`:null}
      <div class="campaign-play-actions"><button class="btn-ghost" disabled=${!connected} onClick=${function(){net.campaignReady(!mine.ready,c.revision);}}>${mine.ready?'Not ready':'Ready'}</button>
      ${isHost?html`<button class="btn-primary" disabled=${reasons.length>0} onClick=${function(){net.campaignStart(c.revision);}}>Start stage</button>`:html`<span class="field-note">The host starts when everyone is ready.</span>`}</div>
      ${reasons.length?html`<ul class="field-note" aria-label="Before starting">${reasons.map(function(r){return html`<li key=${r}>${r}</li>`;})}</ul>`:null}
      <p class="field-note">Changing the stage, challenges or player order resets Ready. Disconnecting during play petrifies your token; your plants keep working. Five Solo blue stars are required for a special bot reward.</p>
    </main>`;
  }

  function CampaignCatalogue(props) {
    var _loaded=useState(null),loaded=_loaded[0],setLoaded=_loaded[1],_error=useState(false),error=_error[0],setError=_error[1];
    var _retry=useState(0),retry=_retry[0],setRetry=_retry[1],_stage=useState(null),stageId=_stage[0],setStageId=_stage[1];
    var _challenges=useState([]),challengeIds=_challenges[0],setChallengeIds=_challenges[1],_progress=useState([]),progress=_progress[0],setProgress=_progress[1];
    var _join=useState(''),joinCode=_join[0],setJoinCode=_join[1];
    var focusChallenges=useRef(false);
    var _run=useState(function(){var code=new URLSearchParams(location.search).get('campaign'),session=loadSession();return code?{joinCode:code.toUpperCase()}:session&&session.mode==='campaign'?{}:null;}),run=_run[0],setRun=_run[1];
    useEffect(function(){var alive=true;setError(false);setLoaded(null);
      Promise.all([Campaign.load(),api('GET','/campaign/progress').then(function(r){if(r.status!==200)throw Error('progress');return r.json;})]).then(function(values){if(!alive)return;var result=values[0];setProgress(values[1].progress);setStageId(function(id){return result.catalog.listStages().some(function(s){return s.id===id;})?id:result.catalog.listStages()[0].id;});setChallengeIds([]);setLoaded(result);}).catch(function(){if(alive)setError(true);});
      return function(){alive=false;};
    },[retry]);
    useEffect(function(){if(loaded&&!run){var target=focusChallenges.current?document.querySelector('.campaign-stage-details .campaign-challenge input'):document.getElementById('campaign-stage-title');if(target)target.focus({preventScroll:true});focusChallenges.current=false;}},[loaded,run]);
    if(run)return html`<${OnlineGame} campaign=${run} onQuit=${function(id,change){if(id)setStageId(id);focusChallenges.current=!!change;setLoaded(null);setRun(null);setRetry(function(n){return n+1;});}} />`;
    if(!loaded)return html`<main class="setup campaign-catalogue"><${ScreenHeader} title="Campaign" onBack=${props.onBack} />${error?html`<p class="note error" role="alert">Could not load campaign stages.</p><button class="btn-ghost" onClick=${function(){setRetry(retry+1);}}>Try again</button>`:html`<p role="status">Loading stages…</p>`}</main>`;
    var catalog=loaded.catalog,stages=catalog.listStages(),stage=catalog.getStage(stageId),resolved=catalog.resolve(stageId,challengeIds),map=catalog.maps[stage.mapId];
    var record=function(id){return progress.find(function(p){return p.stageId===id;})||window.GGCampaignProgress.empty(id);};
    var locked=function(s){return s.prerequisites.some(function(id){var p=record(id);return Math.max(p.soloBest,p.coopBest)<1;});};
    var available=loaded.runtime.profiles.includes(stage.boss.profileId);
    var supported=resolved.selectedChallenges.every(function(c){return c.modifiers.every(function(m){return loaded.runtime.modifiers[m.type]===true;});});
    var canPlay=!locked(stage)&&available&&supported,total={blue:0,gold:0};stages.forEach(function(s){var p=record(s.id),d=window.GGCampaignProgress.display(p.soloBest,p.coopBest);total.blue+=d.blue;total.gold+=d.gold;});
    function toggle(id,checked){setChallengeIds(function(ids){return checked?Array.from(new Set(ids.concat(id))):ids.filter(function(x){return x!==id;});});}
    function play(mode){setRun({request:{stageId:stage.id,challengeIds:challengeIds.slice(),runType:mode}});}
    function items(v){var names=Object.keys(v).filter(function(id){return v[id]>0;}).map(function(id){return E.itemDef(id).name+' ×'+v[id];});return names.length?names.join(', '):'None';}
    function notes(role){var a=resolved.actors[role],v=[];if(a.diceStepsOffset)v.push((a.diceStepsOffset>0?'+':'')+a.diceStepsOffset+' tile per dice move');if(a.incomeMultiplier!==1)v.push('Passive and plant income ×'+a.incomeMultiplier+', rounded down per upkeep');if(a.bans.shopUnlock)v.push('Shop unlock unavailable');if(a.bans.plants.length)v.push('Cannot plant: '+a.bans.plants.map(function(id){return E.fortDef(id).name;}).join(', '));if(a.bans.itemUse.length)v.push('Cannot use: '+a.bans.itemUse.map(function(id){return E.itemDef(id).name;}).join(', '));Object.keys(a.plantCostOverrides||{}).forEach(function(id){v.push(E.fortDef(id).name+' base planting price: '+a.plantCostOverrides[id]+' sun');});Object.keys(a.plantRechargeOverrides).forEach(function(id){v.push(E.fortDef(id).name+' planting recharge: '+a.plantRechargeOverrides[id]+' own turns');});a.initialEffects.forEach(function(e){v.push(D.EFFECTS[e.effect].name+': '+e.turns+' own turns from the start');});var cp=map.checkpoints.indexOf(a.startingPosition.tileId);if(cp>=0)v.push('Starts at checkpoint '+(cp+1)+' with '+Object.keys(a.startingPosition.cpVisited).length+'/'+map.checkpoints.length+' checkpoints visited');return v;}
    return html`<main class="setup campaign-catalogue"><${ScreenHeader} title="Campaign" onBack=${props.onBack} />
      <p class="campaign-total" role="status">${total.blue+total.gold}/${stages.length*5} stars · ${total.blue} Solo · ${total.gold} Co-op</p>
      <p class="field-note">Solo records are blue. Co-op wins fill remaining stars in gold. Only five Solo blue stars can unlock a special bot.</p>
      <div class="campaign-join"><label>Join a friend's group<input class="txt code-input" aria-label="Campaign room code" value=${joinCode} maxLength=${5} onInput=${function(e){setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,''));}} /></label><button class="btn-ghost" disabled=${joinCode.length!==5} onClick=${function(){setRun({joinCode:joinCode});}}>Join group</button>${loadSession()&&loadSession().mode==='campaign'?html`<button class="btn-ghost" onClick=${function(){setRun({});}}>Resume stage</button>`:null}</div>
      <div class="campaign-layout"><nav class="campaign-stages" aria-label="Campaign stages">${stages.map(function(s){var p=record(s.id);return html`<button key=${s.id} class="campaign-stage btn-ghost" data-stage=${s.id} aria-pressed=${s.id===stageId} onClick=${function(){setStageId(s.id);setChallengeIds([]);}}><span class="avatar-badge">${avatarInner(s.boss.profileId==='eris'?'profile:eris':Appearance.botAvatar(D.AI_LEVELS.indexOf(s.boss.aiLevel)))}</span><span><strong>Stage ${s.order} · ${s.name}</strong><small>${catalog.maps[s.mapId].name} · ${s.settings.targetLaps} laps</small><${CampaignStars} solo=${p.soloBest} coop=${p.coopBest} /><small>${locked(s)?'Locked':'Unlocked'}</small></span></button>`;})}</nav>
      <section class="campaign-stage-details match-fieldset" aria-labelledby="campaign-stage-title" data-stage=${stage.id}>
        <header><h2 id="campaign-stage-title" tabIndex="-1">Stage ${stage.order} · ${stage.name}</h2><p class="field-note">${map.name} · Race · ${stage.settings.targetLaps} laps · ${bossLabel(stage.boss)}${stage.boss.profileId==='eris'?'':' AI'}</p></header>
        <${MapThumbnail} map=${map} /><${MapStats} map=${map} /><${CampaignStars} solo=${record(stage.id).soloBest} coop=${record(stage.id).coopBest} />
        <p class="field-note">${(function(){var p=record(stage.id),d=window.GGCampaignProgress.display(p.soloBest,p.coopBest);return 'Record: '+d.blue+' blue, '+d.gold+' gold, '+d.empty+' empty';})()}</p>
        ${stage.unlockBotId?html`<p class="note small">${record(stage.id).soloBest===5?'Eris unlocked for Local and Online Race / 2v2.':'Earn five Solo blue stars here to unlock Eris for Local and Online Race / 2v2. Co-op gold stars do not unlock this bot.'} Eris grows Sunflower and Twin Sunflower, protects Chomper with Nuts, and uses the item shop. Unavailable in Survival.</p>`:null}
        ${stage.prerequisites.length?html`<p class="note small">To host this stage, earn at least one star in: ${stage.prerequisites.map(function(id){return catalog.getStage(id).name;}).join(', ')}. Invited friends may join their host’s stage.</p>`:null}
        <fieldset class="campaign-challenges"><legend>Challenges</legend>${stage.challenges.map(function(c){var ok=c.modifiers.every(function(m){return loaded.runtime.modifiers[m.type]===true;});return html`<label key=${c.id} class="campaign-challenge"><input type="checkbox" checked=${challengeIds.indexOf(c.id)>=0} disabled=${!ok} onChange=${function(e){toggle(c.id,e.target.checked);}} /><span><strong>${c.title}</strong><small>${c.description}</small><small class="challenge-scope">Applies to ${Array.from(new Set(c.modifiers.map(function(m){return m.target==='boss'?'the boss':'all human players';}))).join(' and ')}.</small>${!ok?html`<small>Currently unavailable.</small>`:null}</span></label>`;})}</fieldset>
        <p class="campaign-star-preview" role="status" aria-live="polite">${challengeIds.length}/4 challenges selected · ${challengeIds.length+1} ${challengeIds.length?'stars':'star'} on a valid win</p>
        ${!loaded.runtime.solo&&!loaded.runtime.coop?html`<p class="note" role="status">Campaign is temporarily disabled on this server. Your records and unlocked bots are preserved.</p>`:null}
        <div class="campaign-play-actions"><button class="btn-primary" disabled=${!canPlay||!loaded.runtime.solo} onClick=${function(){play('solo');}}>Play stage</button><button class="btn-ghost" disabled=${!canPlay||!loaded.runtime.coop} onClick=${function(){play('coop');}}>Invite friends</button></div>
        ${!canPlay?html`<p class="note small">${locked(stage)?'Complete the prerequisite stages first.':!available?'This boss is currently unavailable.':'The selected challenges are unavailable.'}</p>`:null}
        <div class="campaign-resources"><table><caption>Starting resources, before the first upkeep</caption><thead><tr><th>Stat</th><th>Each player</th><th>Boss</th></tr></thead><tbody>
          ${Object.entries({maxHp:'Maximum HP',startGold:'Starting sun',startRerolls:'Rerolls'}).map(function(pair){return html`<tr key=${pair[0]} data-stat=${pair[0]}><th scope="row">${pair[1]}</th><td>${resolved.actors.humans[pair[0]]}</td><td>${resolved.actors.boss[pair[0]]}</td></tr>`;})}
          <tr data-stat="passiveIncome"><th scope="row">Passive sun / own turn</th><td>${Math.floor(resolved.actors.humans.passiveIncome*resolved.actors.humans.incomeMultiplier)}</td><td>${Math.floor(resolved.actors.boss.passiveIncome*resolved.actors.boss.incomeMultiplier)}</td></tr><tr><th scope="row">Starting items</th><td>${items(resolved.actors.humans.startItems)}</td><td>${items(resolved.actors.boss.startItems)}</td></tr>
        </tbody></table></div>
        ${['humans','boss'].map(function(role){var ns=notes(role);return ns.length?html`<section class="campaign-rule-notes" key=${role}><h3>${role==='boss'?'Boss changes':'Player changes'}</h3><ul>${ns.map(function(n){return html`<li key=${n}>${n}</li>`;})}</ul></section>`:null;})}
        <details class="campaign-world-settings"><summary>Stage rules</summary><dl><div><dt>Maximum HP gain per knockout</dt><dd>${stage.settings.deathHpBonus}</dd></div><div><dt>Item shop unlock</dt><dd>${stage.settings.shopUnlockCost} sun</dd></div><div><dt>Shovel unlock / first upgrade</dt><dd>${stage.settings.shovelCost} / ${stage.settings.shovelUpgradeBase} sun</dd></div><div><dt>Repeat-use item price threshold</dt><dd>Below ${stage.settings.spammableUnder} sun</dd></div><div><dt>Tile mix</dt><dd>${stage.settings.tileMix}</dd></div>${D.TILE_KINDS.map(function(k){return html`<div key=${k.kind}><dt>${TILE_LABELS[k.kind]} weight</dt><dd>${stage.settings.tileWeights[k.kind]}</dd></div>`;})}</dl></details>
      </section></div></main>`;
  }

  function HomeMenu(props) {
    var auth = loadAuth(), me = (auth && auth.user) || {};
    return html`<main class="setup home">
      <${ScreenHeader} title="Garden Gauntlet" />
      <${PlayEntries} onPick=${props.onPick} />
      <nav class="home-links" aria-label="More options">
        <button class="btn-ghost" onClick=${function () { props.onPick('watch'); }}>Watch a game</button>
        <button class="btn-ghost" onClick=${function () { props.onPick('maker'); }}>Map Maker</button>
        <button class="btn-ghost" onClick=${props.onHelp}>How to play</button>
        <button class="btn-ghost account-link" onClick=${function () { props.onPick('account'); }}>
          <span class="acc-avatar tiny">${avatarInner(me.avatar || '🌱')}</span> <span>Account${me.displayName ? ' · ' + me.displayName : ''}</span>
        </button>
      </nav>
    </main>`;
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
    var _mode = useState(function () { var session = loadSession(); return new URLSearchParams(location.search).has('campaign') ? 'campaign' : session ? session.mode === 'campaign' ? 'campaign' : 'online' : 'home'; }); var mode = _mode[0], setMode = _mode[1];
    var _guide = useState(false); var showGuide = _guide[0], setShowGuide = _guide[1];
    useEffect(function () {
      if (!loaded || showGuide) return;
      var title = document.querySelector('main.setup .title');
      if (title && document.activeElement === document.body) title.focus({ preventScroll: true });
    }, [loaded, mode, authTick, showGuide]);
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
      setMode('maker-test');
    }
    if (err) return html`<div class="setup boot"><h1 class="title">🌱 Garden Gauntlet</h1>
      <div class="op-panel"><div class="note error" role="alert">Could not load maps: ${err}<br /><br />
      Map data lives in <strong>public/maps/*.json</strong> and is fetched over HTTP —
      start the server with <strong>npm start</strong> and open http://localhost:3000
      (opening index.html straight from disk blocks the fetch).</div></div></div>`;
    if (!loaded) return html`<div class="setup boot"><h1 class="title">🌱 Garden Gauntlet</h1>
      <p class="subtitle loading-dots" role="status">Loading maps<span>.</span><span>.</span><span>.</span></p></div>`;

    // Login is required up front (§8). Everything else is behind it.
    if (!loadAuth()) return html`<${AuthGate} onAuthed=${function (destination) { setAuthTick(authTick + 1); setMode(new URLSearchParams(location.search).has('campaign') ? 'campaign' : destination); }} />`;

    // Account page: edit profile, view history, log out.
    if (mode === 'account') return html`<${AccountPage} onBack=${function () { setMode('home'); }}
      onChanged=${function () { setAuthTick(authTick + 1); }}
      onLogout=${function () { clearSession(); setGame(null); setMode('home'); setAuthTick(authTick + 1); }} />`;

    // Online multiplayer flow (own connection + lobby, then the shared Game view).
    if (mode === 'online') return html`<${OnlineGame} onQuit=${function () { setMode('home'); }} />`;

    if (mode === 'campaign') return html`<${CampaignCatalogue} onBack=${function () { setMode('home'); }} />`;

    // Spectator flow (own connection, no seat) — watch a live game read-only.
    if (mode === 'watch') return html`<${SpectateGame} onQuit=${function () { setMode('home'); }} />`;

    // Map maker (§15.1): build a board, then optionally test-play it locally.
    if (mode === 'maker' || mode === 'maker-test') return html`<${React.Fragment}>
      <div class="editor-route" hidden=${mode === 'maker-test'}>
        <${MapMaker} onBack=${function () { setMode('home'); }} onTestPlay=${testPlayMap} />
      </div>
      ${mode === 'maker-test' ? html`<${Game} initial=${game} onQuit=${function () { setGame(null); setMode('maker'); }} />` : null}
    <//>`;

    // Local hotseat: setup screen, then the Game driven by the in-browser engine.
    if (mode === 'local') {
      if (!game) return html`<${Setup} onStart=${start} onBack=${function () { setMode('home'); }} />`;
      return html`<${Game} initial=${game} onQuit=${function () { setGame(null); }} />`;
    }
    return html`<${React.Fragment}>
      <${HomeMenu} onPick=${function (m) { setMode(m); }} onHelp=${function () { setShowGuide(true); }} />
      ${showGuide ? html`<${HowToPlay} onClose=${closeGuide} restoreFocus=${function () {
        var choice = document.querySelector('.home-choices button'); if (choice) choice.focus();
      }} />` : null}
    <//>`;
  }

  ReactDOM.createRoot(document.getElementById('root')).render(html`<${App} />`);
})();
