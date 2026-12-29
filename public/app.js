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
  var loadScript = window.GGBoot.script;
  async function loadFeature(mode) {
    var online = ['online', 'join', 'watch', 'campaign'].includes(mode);
    if (!online && !['local','maker','engine'].includes(mode)) return;
    await Promise.all([loadScript('/game/bot-profiles.js','GGBotProfiles'), loadScript('/game/maps.js','GGMaps')]);
    Profiles = window.GGBotProfiles;
    if (online || mode === 'engine' || mode === 'maker') {
      await Promise.all([
        loadScript('/game/engine.js','GGEngine'), loadScript('/game/replay.js','GGReplay'),
        loadScript('/game/rules.js','GGReplayRules'), online ? loadScript('/net.js','GGNet') : null
      ]);
      E = window.GGEngine;
      Replay = window.GGReplay;
    }
    if (mode === 'engine' || mode === 'maker') {
      await loadScript('/game/ai-hard.js','GGHardAI');
      await Promise.all([loadScript('/game/ai-eris.js','GGErisAI'), loadScript('/game/ai.js','GGAI')]);
      AI = window.GGAI;
    }
    if (mode === 'campaign') {
      await Promise.all([loadScript('/game/campaign.js','GGCampaign'), loadScript('/game/campaign-progress.js','GGCampaignProgress')]);
      Campaign = window.GGCampaign;
      await loadScript('/game/campaign-rules.js','GGCampaignRules');
    }
  }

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
    var profile=Profiles?.get(typeof av==='string'&&av.startsWith('profile:')?av.slice(8):player&&player.profileId);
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
    { id: 'local', label: 'Local hotseat', text: 'Share this device or play against bots as a guest.' },
    { id: 'online', label: 'Online multiplayer', text: 'Create or join a room with a code.' },
    { id: 'campaign', label: 'Campaign', text: 'Explore stages, bosses and challenges.' }
  ];

  function ScreenHeader(props) {
    var heading = useRef(null);
    React.useLayoutEffect(function() {
      if (props.autoFocus !== false) heading.current?.focus({ preventScroll: true });
    }, [props.title]);
    return html`<header class="screen-header">
      <h1 class="title" ref=${heading} tabIndex="-1">${props.title}</h1>
      ${props.onBack ? html`<button class="btn-ghost" onClick=${props.onBack}>${props.back || 'Home'}</button>` : null}
    </header>`;
  }

  function SetupActions(props) {
    return html`<div class="setup-actions">
      ${props.children}
      ${props.status ? html`<p class="field-note setup-action-status" role="status">${props.status}</p>` : null}
    </div>`;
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
    var count = map ? map.checkpoints.length : props.summary.checkpoints;
    var forks = map ? map.tiles.filter(function(tile) { return tile.out.length > 1; }).length : props.summary.forks;
    var tiles = map ? map.tiles.length : props.summary.tiles;
    return html`<span class="map-meta">${mapScale(tiles)} · ${tiles} tiles · ${count} ${count === 1 ? 'checkpoint' : 'checkpoints'} · ${forks} ${forks === 1 ? 'fork' : 'forks'}</span>`;
  }

  var builtInIndex, builtInRequests = new Map();
  function loadMapIndex() {
    if (!builtInIndex) builtInIndex = fetch('/game/map-index.json').then(function(response) {
      if (!response.ok) throw Error('Map library is unavailable.');
      return response.json();
    }).then(function(items) {
      if (!Array.isArray(items)) throw Error('Map library is unavailable.');
      return items;
    }).catch(function(error) { builtInIndex = null; throw error; });
    return builtInIndex;
  }

  function loadBuiltInMap(id) {
    if (D.MAPS[id]) return Promise.resolve(D.MAPS[id]);
    if (!builtInRequests.has(id)) builtInRequests.set(id, loadMapIndex().then(async function(entries) {
      if (!entries.some(function(map) { return map.id === id; })) throw Error('This map is unavailable.');
      var response = await fetch('/maps/' + encodeURIComponent(id) + '.json');
      if (!response.ok) throw Error('Could not load this map. Try again or choose another.');
      var result = window.GGMaps.validateMap(await response.json());
      if (!result.ok || result.built.id !== id) throw Error('This map could not be opened. Choose another.');
      D.MAPS[id] = result.built;
      return result.built;
    }).catch(function(error) { builtInRequests.delete(id); throw error; }));
    return builtInRequests.get(id);
  }

  function mapScale(tiles) {
    return tiles < 60 ? 'Short route' : tiles < 120 ? 'Mid-size route' : 'Long route';
  }

  function MapPicker(props) {
    var [pickerOpen, setPickerOpen] = useState(false);
    var [tab, setTab] = useState('builtin');
    var [draft, setDraft] = useState(null);
    var [builtIns, setBuiltIns] = useState(null);
    var [collections, setCollections] = useState(null);
    var [listingError, setListingError] = useState('');
    var [preview, setPreview] = useState(null);
    var [previewError, setPreviewError] = useState('');
    var [reload, setReload] = useState(0);
    var [current, setCurrent] = useState(null);
    var [currentError, setCurrentError] = useState('');
    var uploadVersion = useRef(0);

    useEffect(function() {
      var live = true;
      setCurrentError('');
      if (props.currentMap) { setCurrent(props.currentMap); return; }
      setCurrent(null);
      if (!props.value || props.value.includes(':')) return;
      loadBuiltInMap(props.value).then(function(map) { if (live) setCurrent(map); })
        .catch(function() { if (live) setCurrentError('Could not load this map. Try again or choose another.'); });
      return function() { live = false; };
    }, [props.value, props.currentMap, reload]);

    useEffect(function() {
      if (!pickerOpen) return;
      var live = true;
      setListingError('');
      if (tab === 'builtin') {
        loadMapIndex().then(function(maps) { if (live) setBuiltIns(maps); })
          .catch(function() { if (live) setListingError('Could not load the built-in maps.'); });
      } else if (tab !== 'upload' && !collections) {
        api('GET', '/maps?view=picker').then(function(response) {
          if (response.status !== 200) throw Error();
          if (live) setCollections(response.json);
        }).catch(function() { if (live) setListingError('Could not load saved maps.'); });
      }
      return function() { live = false; };
    }, [pickerOpen, tab, reload]);

    useEffect(function() {
      if (!pickerOpen || tab === 'upload' || !draft) return;
      var live = true;
      setPreview(null);
      setPreviewError('');
      var request = draft.id.startsWith('custom:') ? api('GET', '/maps/' + encodeURIComponent(draft.id.slice(7))).then(function(response) {
        if (response.status !== 200) throw Error();
        var validation = window.GGMaps.validateMap(response.json.map.json);
        if (!validation.ok) throw Error();
        return Object.assign(validation.built, { id: draft.id, name: response.json.map.name });
      }) : loadBuiltInMap(draft.id);
      request.then(function(map) { if (live) setPreview({ id: draft.id, map: map }); })
        .catch(function() { if (live) setPreviewError('Could not open that map. The current map is still selected.'); });
      return function() { live = false; };
    }, [pickerOpen, tab, draft, reload]);

    function open() {
      var id = !props.value.includes(':') ? props.value : '';
      setTab('builtin');
      setDraft(id ? { id: id } : null);
      setPreview(null);
      setPreviewError('');
      setPickerOpen(true);
    }

    function close() { uploadVersion.current++; setPickerOpen(false); }
    function changeTab(id) {
      uploadVersion.current++;
      setTab(id);
      setDraft(null);
      setPreview(null);
      setPreviewError('');
    }
    async function upload(e) {
      var file = e.target.files[0];
      if (!file) return;
      var version = ++uploadVersion.current;
      setPreview(null);
      setPreviewError('');
      try {
        if (file.size > 100000) throw Error();
        var json = JSON.parse(await file.text()), result = window.GGMaps.validateMap(json);
        if (uploadVersion.current !== version) return;
        if (!result.ok) { setPreviewError(result.error); return; }
        setPreview({ id: 'upload', map: result.built, json: json });
      } catch (_) {
        if (uploadVersion.current === version) setPreviewError('Choose a valid map JSON file up to 100 KB.');
      }
    }

    var list = tab === 'builtin' ? builtIns : collections?.[tab];
    var map = current?.id === props.value || current === props.currentMap ? current : null;
    var name = props.name || map?.name || 'Loading map…';
    return html`<div class="setup-map-picker">
      <div class="setup-map-controls">
        <span class="field-label">Map</span>
        <strong>${name}</strong>
        ${map || props.summary ? html`<${MapStats} map=${map} summary=${props.summary} />` : null}
        ${props.onApply ? html`<button class="btn-ghost" disabled=${props.disabled} onClick=${open}>Change map</button>` : null}
        ${currentError || props.error ? html`<p class="note error" role="alert">${props.error || currentError}</p>`
          : !map && !props.value.includes(':') ? html`<p class="field-note" role="status">Loading map preview…</p>` : null}
        ${currentError ? html`<button class="btn-ghost" onClick=${function() { setReload(reload + 1); }}>Retry map preview</button>` : null}
      </div>
      ${map ? html`<${MapThumbnail} map=${map} />` : null}
      ${pickerOpen ? html`<${SetupSheet} title="Map library" onClose=${close}
        applyDisabled=${!preview || props.disabled} onApply=${function() { if (preview) { props.onApply(preview); close(); } }}>
        ${props.online ? html`<div class="acc-tabs" role="group" aria-label="Map source">
          ${[['builtin','Built-in'],['mine','My maps'],['public','Community'],['upload','Upload JSON']].map(function(entry) {
            return html`<button class="btn-ghost" type="button" key=${entry[0]} aria-pressed=${tab===entry[0]} onClick=${function() { changeTab(entry[0]); }}>${entry[1]}</button>`;
          })}
        </div>` : null}
        <div class="map-library-grid">
          <div>
            ${tab === 'upload' ? html`<label class="field"><span class="field-label">Map JSON file</span>
              <input type="file" accept=".json,application/json" onChange=${upload} /></label>`
              : listingError ? html`<p class="note error" role="alert">${listingError}</p>
                <button class="btn-ghost" onClick=${function() { setReload(reload + 1); }}>Retry library</button>`
                : list ? list.length ? html`<fieldset class="map-library-list"><legend>Choose a map</legend>
                  ${list.map(function(entry) {
                    var id = tab === 'builtin' ? entry.id : 'custom:' + entry.id;
                    return html`<label class="pick-option" key=${id}>
                      <input type="radio" name="map-library" checked=${draft?.id === id}
                        aria-label=${entry.name} onChange=${function() { setDraft({ id: id }); setPreview(null); setPreviewError(''); }} />
                      <span><strong>${entry.name}</strong>${entry.tiles ? html`<small>${mapScale(entry.tiles)} · ${entry.tiles} tiles · ${entry.checkpoints} checkpoints · ${entry.forks} forks</small>`
                        : entry.ownerName ? html`<small>${entry.ownerName}</small>` : null}</span>
                    </label>`;
                  })}
                </fieldset>` : html`<p class="field-note">No maps in this collection yet.</p>` : html`<p role="status">Loading maps…</p>`}
          </div>
          <section class="map-library-preview" aria-label="Map preview">
            ${preview ? html`<h3>${preview.map.name}</h3><${MapThumbnail} map=${preview.map} /><${MapStats} map=${preview.map} />
              ${preview.map.blurb ? html`<p class="field-note">${preview.map.blurb}</p>` : null}`
              : previewError ? html`<p class="note error" role="alert">${previewError}</p>${draft ? html`<button class="btn-ghost" onClick=${function() { setReload(reload + 1); }}>Retry preview</button>` : null}`
              : draft ? html`<p role="status">Loading map preview…</p>` : html`<p class="field-note">Choose a map to preview its route.</p>`}
          </section>
        </div>
      <//>` : null}
    </div>`;
  }

  function MatchGoal(props) {
    if (props.mode === 'survival') return null;
    return html`<div class="match-fieldset match-goal-field">
      <label class="field"><span class="field-label">Laps to win</span>
        <select class="txt" value=${props.value} disabled=${props.disabled} onChange=${function (e) { props.onChange(Number(e.target.value)); }}>
          ${Array.from({ length: 20 }, function (_, index) { return html`<option key=${index} value=${index + 1}>${index + 1}</option>`; })}
        </select>
      </label>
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
    return html`<div class=${'cfg-body' + (ro ? ' read-only' : '')}>
      <div class="cfg-grid">
        ${CFG_NUM_FIELDS.filter(function (f) { return f.key !== 'defaultTargetLaps'; }).map(function (f) {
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
        var N = props.pathTiles ?? (mm ? mm.tiles.filter(function (t) { return t.kind !== 'start' && t.kind !== 'checkpoint'; }).length : 0);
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
        defaults.gameMode = cfg.gameMode;
        defaults.defaultTargetLaps = cfg.defaultTargetLaps;
        onChange(defaults);
      }}>↺ Reset to defaults</button>`}
    </div>`;
  }

  function cfgSummary(cfg) {
    return cfg.maxHp + ' HP · ' + cfg.startGold + ' starting sun · +' + cfg.passiveIncome + ' sun per turn';
  }

  function advancedCount(cfg) {
    var defaults = cfgDefaults();
    return Object.keys(defaults).filter(function(key) {
      if (key === 'gameMode' || key === 'defaultTargetLaps') return false;
      var left = cfg[key], right = defaults[key];
      if (right && typeof right === 'object') {
        return Array.from(new Set(Object.keys(left || {}).concat(Object.keys(right)))).some(function(k) {
          return (left?.[k] || 0) !== (right[k] || 0);
        });
      }
      return left !== right;
    }).length;
  }

  function advancedSummary(cfg) {
    var changes = advancedCount(cfg);
    return cfgSummary(cfg) + (changes ? ' · ' + changes + ' changed' : ' · Defaults');
  }

  function ConfirmSetupActions(props) {
    return html`<label class="cfg-toggle">
      <input type="checkbox" checked=${props.value} onChange=${function(e) { props.onChange(e.target.checked); }} />
      <span>Ask to confirm my actions (this device only)</span>
    </label>`;
  }

  function AdvancedSettings(props) {
    var [draft, setDraft] = useState(props.cfg);
    var [policy, setPolicy] = useState(props.policy);
    var editable = !props.readOnly;
    function apply() {
      props.onApply(draft, policy);
      props.onClose();
    }
    return html`<${SetupSheet} title="Advanced settings" onClose=${props.onClose} onApply=${editable ? apply : null}>
      <${GameSettingsPanel} cfg=${editable ? draft : props.cfg} mapId=${props.mapId} onChange=${setDraft} pathTiles=${props.pathTiles}
        readOnly=${!editable} />
      ${policy ? html`<fieldset class="sheet-room-policy">
        <legend>Room permissions</legend>
        <label class="cfg-toggle">
          <input type="checkbox" checked=${(editable ? policy : props.policy).aiTakeover} disabled=${!editable}
            onChange=${function(e) { setPolicy(Object.assign({}, policy, { aiTakeover: e.target.checked })); }} />
          <span>Let AI take over turns if a player disconnects</span>
        </label>
        <label class="cfg-toggle">
          <input type="checkbox" checked=${(editable ? policy : props.policy).allowSpectators} disabled=${!editable}
            onChange=${function(e) { setPolicy(Object.assign({}, policy, { allowSpectators: e.target.checked })); }} />
          <span>Let people with the room code watch</span>
        </label>
      </fieldset>` : null}
    <//>`;
  }

  function loadLocalSeats() {
    try { return JSON.parse(localStorage.getItem('gg_local_setup') || '{}') || {}; }
    catch (_) { return {}; }
  }

  function Setup(props) {
    var [saved] = useState(loadLocalSeats);
    var [mapId, setMapId] = useState(saved.mapId || 'medium');
    var [count, setCount] = useState([2,3,4].includes(saved.count) ? saved.count : 2);
    var [names, setNames] = useState(D.PLAYERS.map(function(p,i) { return saved.names?.[i] ?? p.name; }));
    var [avatars, setAvatars] = useState(D.PLAYERS.map(function(p,i) { return saved.avatars?.[i] || p.avatar; }));
    var [seats, setSeats] = useState(D.PLAYERS.map(function(_, i) {
      var id = saved.seats?.[i];
      return D.AI_LEVELS.includes(id) || id === 'eris' ? id : 'human';
    }));
    var [seatOptions, setSeatOptions] = useState(null);
    var [starting, setStarting] = useState(false);
    var [startError, setStartError] = useState('');
    var startGuard = useRef(false), mounted = useRef(true);
    useEffect(function() { return function() { mounted.current = false; }; }, []);
    function setSeat(i, v) { var a = seats.slice(); a[i] = v; setSeats(a); if(v==='eris'&&names[i]===D.PLAYERS[i].name)setName(i,'Eris');else if(v!=='eris'&&names[i]==='Eris')setName(i,D.PLAYERS[i].name); }

    // --- per-game settings (override CONFIG before starting) ---
    var _cfg = useState(loadSettings()); var cfg = _cfg[0], setCfg = _cfg[1];
    var _confirm = useState(loadConfirmPref()); var confirmActions = _confirm[0], setConfirmActions = _confirm[1];
    function toggleConfirm(v) { setConfirmActions(v); saveConfirmPref(v); }
    var mode = cfg.gameMode || 'race';
    var is2v2 = mode === '2v2';
    var _bots=useState({unlocked:[],available:D.AI_LEVELS.map(function(id){return 'builtin-'+id;}),loading:true,error:false}),bots=_bots[0],setBots=_bots[1];
    useEffect(function() {
      saveSettings(cfg);
      try { localStorage.setItem('gg_local_setup', JSON.stringify({ mapId: mapId, count: count, names: names, avatars: avatars, seats: seats })); }
      catch (_) { /* Keep using this draft if the device has no storage space. */ }
    }, [cfg, mapId, count, names, avatars, seats]);
    useEffect(function() {
      if (!loadAuth()) return;
      var live = true;
      Promise.all([api('GET','/campaign/progress'),api('GET','/campaign/catalog')]).then(function(values) {
        if (values.some(function(v) { return v.status !== 200; })) throw Error('bots');
        if (live) setBots({ unlocked: values[0].json.unlockedBots.map(function(b) { return b.botId; }),
          available: values[1].json.runtime.profiles, loading: false, error: false });
      }).catch(function() {
        if (live) setBots({ unlocked: [], available: [], loading: false, error: true });
      });
      return function() { live = false; };
    }, []);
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
    async function start() {
      if (invalidBot || startGuard.current) return;
      startGuard.current = true;
      setStarting(true);
      setStartError('');
      try {
        await Promise.all([loadBuiltInMap(mapId), loadFeature('engine')]);
      } catch (_) {
        if (mounted.current) { setStartError('Could not open the match. Check your connection, retry or choose another map.'); setStarting(false); }
        startGuard.current = false;
        return;
      }
      if (!mounted.current) return;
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
    var [showAdvanced, setShowAdvanced] = useState(false);
    return html`<main class="setup match-setup laptop-setup">
      <${ScreenHeader} title="Local hotseat" onBack=${props.onBack} />
      <div class="laptop-grid">
        <fieldset class="setup-decision setup-match-options" aria-label="Match settings" disabled=${starting}>
          <${ModePicker} name="local-mode" mode=${mode} onChange=${selectMode} />
          <${MapPicker} value=${mapId} disabled=${starting} onApply=${function(selection) { setStartError(''); setMapId(selection.id); }} />
          <${MatchGoal} mode=${mode} value=${cfg.defaultTargetLaps} onChange=${function(value) { setCfg(Object.assign({}, cfg, { defaultTargetLaps: value })); }} />
          <div class="setup-settings-line">
            <button class="btn-ghost" type="button" onClick=${function() { setShowAdvanced(true); }}>Advanced settings</button>
            <p class="field-note">${advancedSummary(cfg)}</p>
          </div>
          <${ConfirmSetupActions} value=${confirmActions} onChange=${toggleConfirm} />
        </fieldset>
        <fieldset class="setup-decision" aria-label="Seats and start" disabled=${starting}>
          <h2>Seats</h2>
          <div class="count-row" aria-label="Number of seats">${[2, 3, 4].map(function (c) {
            return html`<button key=${c} class="btn-ghost" aria-pressed=${count === c} disabled=${is2v2}
              onClick=${function () { setCount(c); }}>${c} players</button>`;
          })}</div>
          ${is2v2 ? html`<p class="field-note">2v2 needs four seats. Team A uses seats 1 and 4. Team B uses seats 2 and 3.</p>` : null}
          <div class="player-setup">
            ${D.PLAYERS.slice(0, count).map(function (p, i) {
              return html`<div class=${'player-setup-row' + (is2v2 ? ' team-' + teamTag(i).toLowerCase() : '')} key=${i}>
                ${is2v2 ? html`<span class=${'team-tag t-' + teamTag(i).toLowerCase()} title=${'Team ' + teamTag(i)}>${teamTag(i)}</span>` : null}
                <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(seatAvatar(i))}</span>
                <input class="name-input" aria-label=${'Seat ' + (i + 1) + ' name'} value=${names[i]} maxLength="12" onInput=${function (e) { setName(i, e.target.value); }} />
                <button class="btn-ghost small" aria-label=${'Seat ' + (i + 1) + ' options'} onClick=${function() { setSeatOptions(i); }}>Options</button>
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
          <${SetupActions} status=${invalidBot ? 'Eris is unavailable for this match. Choose another controller before starting.' : null}>
            <button class="btn-primary" disabled=${invalidBot || starting} onClick=${start}>${starting ? 'Opening match…' : 'Start game'}</button>
          <//>
          ${startError ? html`<p class="note error" role="alert">${startError}</p>` : null}
          ${bots.error ? html`<p class="field-note">Could not load special bot unlocks. Reopen setup to retry.</p>` : null}
        </fieldset>
      </div>
      ${seatOptions !== null ? html`<${SetupSheet} title=${'Seat ' + (seatOptions + 1) + ' options'}
        onClose=${function() { setSeatOptions(null); }}>
        <label class="field"><span class="field-label">Upload photo</span>
          <input type="file" accept="image/*" onChange=${function(e) { onFile(seatOptions, e.target.files[0]); e.target.value = ''; }} />
        </label>
        ${isImgAvatar(avatars[seatOptions]) ? html`<button class="btn-ghost"
          onClick=${function() { setAvatar(seatOptions, D.PLAYERS[seatOptions].avatar); }}>Reset avatar</button>` : null}
      <//>` : null}
      ${showAdvanced ? html`<${AdvancedSettings} cfg=${cfg} mapId=${mapId} onApply=${setCfg}
        onClose=${function() { setShowAdvanced(false); }} />` : null}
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

    var content = html`<${React.Fragment}>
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
    <//>`;
    if (props.inline) return content;
    return html`<${Modal} label="Almanac" onClose=${props.onClose} restoreFocus=${props.restoreFocus}>
      <div class="book">
        <div class="book-head"><h2>Almanac</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">${content}</div>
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
    var content = html`<${React.Fragment}>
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
    <//>`;
    if (props.inline) return content;
    return html`<${Modal} label="How to Play" onClose=${props.onClose} restoreFocus=${props.restoreFocus}>
      <div class="book">
        <div class="book-head"><h2>❓ How to Play</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">${content}</div>
      </div>
    <//>`;
  }

  function GardenGuide(props) {
    var [view, setView] = useState('quick');
    var [engine, setEngine] = useState(E ? 'ready' : 'loading');
    var [retry, setRetry] = useState(0);
    useEffect(function() {
      if (view !== 'almanac' || engine === 'ready') return;
      var live = true;
      setEngine('loading');
      loadScript('/game/bot-profiles.js', 'GGBotProfiles').then(function() {
        return loadScript('/game/engine.js', 'GGEngine');
      }).then(function() {
        E = window.GGEngine;
        Profiles = window.GGBotProfiles;
        if (live) setEngine('ready');
      }).catch(function() { if (live) setEngine('error'); });
      return function() { live = false; };
    }, [view, retry]);

    function show(next) {
      setView(next);
      requestAnimationFrame(function() {
        var panel = document.querySelector('dialog[open] .setup-sheet-content');
        if (panel) { panel.scrollTop = 0; panel.focus({ preventScroll: true }); }
      });
    }
    var title = view === 'quick' ? 'How to Play' : view === 'rules' ? 'Full rules' : 'Almanac';
    return html`<${SetupSheet} title=${title} onClose=${props.onClose}>
      <nav class="guide-nav" aria-label="Guide sections">
        ${[['quick','First turn'],['rules','Full rules'],['almanac','Almanac']].map(function(option) {
          return html`<button type="button" key=${option[0]} class="btn-ghost" aria-pressed=${view === option[0]}
            onClick=${function() { show(option[0]); }}>${option[1]}</button>`;
        })}
      </nav>
      ${view === 'quick' ? html`<ol class="guide-quick">
        <li><strong>Start a Local match</strong><span>Choose Local hotseat, pick a map and press Start game. You can add a bot beside your seat.</span></li>
        <li><strong>Roll</strong><span>Roll the die. Press Move when prompted and pick a route when the road splits.</span></li>
        <li><strong>Plant a Sunflower</strong><span>After landing, choose Sunflower in Build and select a free plot beside the road. It earns sun on your turns.</span></li>
        <li><strong>End turn</strong><span>Pass to the next player. In Race, visit the checkpoints and cross Start to complete each lap.</span></li>
      </ol>` : view === 'rules' ? html`<${HowToPlay} inline=${true} />`
        : engine === 'ready' ? html`<${Book} inline=${true} />`
        : engine === 'error' ? html`<p class="note error" role="alert">Could not open the Almanac.</p>
          <button class="btn-ghost" onClick=${function() { setRetry(retry + 1); }}>Try again</button>`
          : html`<p role="status">Opening Almanac…</p>`}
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
          var openDialog = Array.from(document.querySelectorAll('dialog[open]')).at(-1);
          if (openDialog && !openDialog.contains(opener)) return;
          if (opener !== document.body && opener.isConnected && opener.getClientRects().length && !opener.disabled) {
            opener.focus({ preventScroll: true });
          } else if (props.restoreFocus) props.restoreFocus();
        });
      };
    }, []);

    function onKey(e) {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
      if (e.key !== 'Tab') return;
      var controls = Array.from(ref.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'))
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

  function SetupSheet(props) {
    return html`<${Modal} label=${props.title} className="setup-sheet" onClose=${props.onClose} restoreFocus=${props.restoreFocus}>
      <header class="setup-sheet-header">
        <h2>${props.title}</h2>
        <button class="btn-ghost" type="button" onClick=${props.onClose}>Close</button>
      </header>
      <div class="setup-sheet-content" tabindex="0" role="region" aria-label=${props.title}>
        ${props.children}
      </div>
      ${props.onApply ? html`<footer class="setup-sheet-footer">
        <button class="btn-primary" type="button" disabled=${props.applyDisabled} onClick=${props.onApply}>Apply</button>
      </footer>` : null}
    <//>`;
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
            ${props.room && props.room.campaign ? html`<${CampaignAward} campaign=${props.room.campaign} spectator=${props.spectator} onRetry=${props.onRetrySave} connection=${props.connection} error=${props.campaignError} />` : null}
            ${props.onRestart ? html`<${CampaignResultActions} room=${props.room} connection=${props.connection} onRestart=${props.onRestart} onChange=${props.onChangeChallenges} onBack=${leaveMatch} error=${props.campaignError} />` : html`<button class="btn-primary big" onClick=${leaveMatch}>${props.spectator ? 'Back to menu' : 'Play again'}</button>`}
            <button class="btn-ghost" onClick=${downloadMatch} disabled=${exportBusy}>${exportBusy ? 'Preparing JSON…' : 'Download match JSON'}</button>
            ${exportNote ? html`<p role="status">${exportNote}</p>` : null}
            <button class="btn-ghost" onClick=${leaveResults}>View final board</button>
          </div>
        <//>`;
        })() : null}
        ${game.winner === null && props.room && props.room.campaign && props.room.campaign.result ? html`<${Modal} labelledBy="campaign-result-title" onClose=${leaveMatch}>
          <div class="win-card"><h2 id="campaign-result-title">${props.room.campaign.result.outcome === 'interrupted' ? 'Stage interrupted' : 'Stage abandoned'}</h2>
          <p>${({ 'boss-unavailable': 'The selected boss is unavailable. This run cannot award stars.', 'policy-error': 'The boss could not continue with its selected policy. This run cannot award stars.', 'engine-rejected': 'The boss selected an invalid action. This run cannot award stars.', 'turn-cap': 'The boss exceeded its action limit. This run cannot award stars.' })[props.room.campaign.result.reason] || 'This run ended without stars.'}</p><${CampaignAward} campaign=${props.room.campaign} spectator=${props.spectator} onRetry=${props.onRetrySave} connection=${props.connection} error=${props.campaignError} />
          ${props.spectator ? html`<button class="btn-ghost" onClick=${leaveMatch}>Back to menu</button>` : html`<${CampaignResultActions} room=${props.room} connection=${props.connection} onRestart=${props.onRestart} onChange=${props.onChangeChallenges} onBack=${leaveMatch} error=${props.campaignError} />`}
          <button class="btn-ghost" onClick=${downloadMatch} disabled=${exportBusy}>${exportBusy ? 'Preparing JSON…' : 'Download match JSON'}</button>${exportNote ? html`<p role="status">${exportNote}</p>` : null}</div>
        <//>` : null}
      </div>`;
  }

  function CampaignAward(props) {
    var c = props.campaign, player = c.receipt && c.receipt.players[0];
    var [retrying, setRetrying] = useState(false);
    var retrySent = useRef(false);
    useEffect(function() {
      retrySent.current = false;
      setRetrying(false);
    }, [c.saveStatus, props.connection, props.error]);
    if (props.spectator) return html`<section class="campaign-award"><p role="status">${c.saveStatus === 'saved' ? 'Stage result saved.'
      : c.saveStatus === 'error' ? 'The stage result is waiting to be saved.' : 'Saving stage result…'}</p><p>Stars belong to the original players of this run.</p></section>`;
    if (!c.receipt) return html`<section class="campaign-award" aria-label="Saving Campaign result">
      <p role="status">${props.connection !== 'online' ? 'Reconnecting to check the result…'
        : c.saveStatus === 'error' && !retrying ? 'Could not save the result yet. The server will retry.'
        : c.runType === 'coop' ? 'Saving previous run…' : 'Saving result…'}</p>
      ${c.saveStatus === 'error' ? html`<button class="btn-ghost" disabled=${retrying || props.connection !== 'online'}
        onClick=${function() {
          if (retrySent.current) return;
          retrySent.current = true;
          setRetrying(true);
          props.onRetry();
        }}>Retry save</button>` : null}
    </section>`;
    var before = player && player.previous, after = player && player.progress;
    var upgrades = before && Math.max(0, Math.min(before.coopBest, after.soloBest) - before.soloBest);
    var improved = before && (after.soloBest > before.soloBest || after.coopBest > before.coopBest);
    return html`<section class="campaign-award" aria-label="Saved campaign result"><p role="status">Result saved.</p>${player ? html`<p>${player.summary.matchText}</p>
      <div class="campaign-record-change"><div><span>Previous record</span><${CampaignStars} solo=${before.soloBest} coop=${before.coopBest} /></div><span aria-hidden="true">→</span><div><span>Current record</span><${CampaignStars} solo=${after.soloBest} coop=${after.coopBest} /></div></div>
      <p>${player.summary.recordText}</p><p>${improved ? 'New personal best.' : 'Your previous best is preserved.'}${upgrades ? ' '+upgrades+' Co-op '+(upgrades===1?'star upgraded':'stars upgraded')+' to Solo blue.' : ''}</p>
      ${player.unlockBotId ? html`<p role="status">Bot unlocked: ${(Profiles.get(player.unlockBotId)||{}).name||player.unlockBotId}</p>` : null}` : null}</section>`;
  }

  function CampaignResultActions(props) {
    var c = props.room.campaign, host = c.runType !== 'coop' || props.room.youSlot === props.room.hostSlot;
    var [pending, setPending] = useState(false);
    var sent = useRef(false);
    useEffect(function() {
      if (props.error || props.connection !== 'online') { sent.current = false; setPending(false); }
    }, [props.error, props.connection]);
    return html`<div class="campaign-result-actions">
      <button class="btn-primary big" disabled=${!c.receipt || props.connection !== 'online' || !host || pending}
        onClick=${function() {
          if (sent.current) return;
          sent.current = true;
          setPending(true);
          props.onRestart();
        }}>${pending ? (c.runType === 'coop' ? 'Preparing a new group…' : 'Restarting stage…') : 'Restart stage'}</button>
      ${pending ? html`<p role="status">${c.runType === 'coop' ? 'Preparing a new group…' : 'Restarting stage…'}</p>` : null}
      ${!host ? html`<p class="field-note">The host can restart the group. You can also choose another stage.</p>` : null}
      <button class="btn-ghost" onClick=${props.onChange}>Change challenges</button><button class="btn-ghost" onClick=${props.onBack}>Back to stages</button>
      ${props.error ? html`<p class="note error" role="alert">${props.error}</p>` : null}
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
    var [registering, setRegistering] = useState(false);
    var [email, setEmail] = useState('');
    var [password, setPassword] = useState('');
    var [name, setName] = useState('');
    var [error, setError] = useState(null);
    var [busy, setBusy] = useState(false);
    var [showPass, setShowPass] = useState(false);
    var inFlight = useRef(false);
    var emailField = useRef(null), passField = useRef(null);
    var submitTitle = registering ? 'Create account' : 'Log in';
    var groupCode = props.campaignEntry?.joinCode;
    var title = props.campaignEntry ? (groupCode ? 'Join a Campaign group' : 'Return to Campaign') : props.title;

    function fieldError(field, message) {
      setError({ field: field, message: message });
      (field === 'email' ? emailField : passField).current?.focus();
    }
    function submit(e) {
      e.preventDefault();
      if (inFlight.current) return;
      if (!email.trim() || emailField.current.validity.typeMismatch) {
        fieldError('email', 'Enter a valid email address.');
        return;
      }
      if (registering && password.length < 6 || !password) {
        fieldError('password', registering ? 'Use at least 6 characters.' : 'Enter your password.');
        return;
      }
      inFlight.current = true;
      setBusy(true);
      setError(null);
      var body = { email: email.trim(), password: password };
      if (registering) body.displayName = name;
      api('POST', registering ? '/auth/register' : '/auth/login', body).then(function(response) {
        if (response.status >= 200 && response.status < 300 && response.json.accessToken) {
          saveAuth({ accessToken: response.json.accessToken, refreshToken: response.json.refreshToken, user: response.json.user });
          props.onAuthed();
        } else if (['email_taken', 'bad_email'].includes(response.json.error)) fieldError('email', authErr(response.json.error));
        else if (['bad_credentials', 'weak_password'].includes(response.json.error)) fieldError('password', authErr(response.json.error));
        else setError({ message: response.status === 429 ? 'Too many attempts. Wait a moment and try again.' : 'The sign-in service is unavailable. Try again.' });
      }).catch(function() { setError({ message: 'Could not reach the server. Check your connection and try again.' }); })
        .finally(function() { inFlight.current = false; setBusy(false); });
    }
    function changeTab(create) { setRegistering(create); setError(null); setShowPass(false); }
    var emailError = error?.field === 'email', passError = error?.field === 'password';
    return html`<main class="setup authgate laptop-setup">
      <${ScreenHeader} title=${title} onBack=${props.onBack} />
      <section class="op-panel campaign-sign-in">
        <h2>${registering ? 'Create an account to continue' : 'Sign in to continue'}</h2>
        ${groupCode || props.roomCode ? html`<p class="field-note">Room code <strong>${groupCode || props.roomCode}</strong></p>` : null}
        <p>${groupCode ? 'Sign in or create an account so Campaign can identify your seat and save your stars. We’ll keep your room code and join the group after you sign in.'
          : title === 'Campaign' || props.campaignEntry ? 'Campaign saves your stars and special bot unlocks to your account.'
          : title === 'Map Maker' ? 'Sign in to save and share maps from your account.'
          : title === 'Your account' ? 'Sign in to manage your profile, match history and saved content.'
          : 'Online rooms use an account to reserve your seat if you reconnect.'}</p>
      </section>
      <form class="op-panel auth-card" noValidate onSubmit=${submit} aria-busy=${busy}>
        <div class="acc-tabs" role="group" aria-label="Account action">
          <button type="button" class="btn-ghost" aria-pressed=${!registering} disabled=${busy} onClick=${function() { changeTab(false); }}>Log in</button>
          <button type="button" class="btn-ghost" aria-pressed=${registering} disabled=${busy} onClick=${function() { changeTab(true); }}>Create account</button>
        </div>
        <label class="field"><span class="field-label">Email</span>
          <input class="txt" ref=${emailField} type="email" autocomplete="username" required value=${email}
            aria-invalid=${emailError || null} aria-describedby=${emailError ? 'auth-email-error' : null}
            onInput=${function(e) { setEmail(e.target.value); if (emailError) setError(null); }} />
        </label>
        ${emailError ? html`<p id="auth-email-error" class="auth-field-error" role="alert">${error.message}</p>` : null}
        <div class="field">
          <label class="field-label" htmlFor="auth-password">Password</label>
          <div class="field-pass">
            <input id="auth-password" ref=${passField} class="txt" type=${showPass ? 'text' : 'password'} required
              autocomplete=${registering ? 'new-password' : 'current-password'} value=${password} aria-invalid=${passError || null}
              aria-describedby=${[registering && 'auth-password-hint', passError && 'auth-password-error'].filter(Boolean).join(' ') || null}
              onInput=${function(e) { setPassword(e.target.value); if (passError) setError(null); }} />
            <button type="button" class="btn-ghost pass-toggle" onClick=${function() { setShowPass(!showPass); }}
              aria-label=${showPass ? 'Hide password' : 'Show password'}>${showPass ? 'Hide' : 'Show'}</button>
          </div>
          ${registering ? html`<p class="field-note" id="auth-password-hint">Use at least 6 characters.</p>` : null}
          ${passError ? html`<p id="auth-password-error" class="auth-field-error" role="alert">${error.message}</p>` : null}
        </div>
        ${registering ? html`<label class="field"><span class="field-label">Display name <small>(optional)</small></span>
          <input class="txt" maxlength="24" autocomplete="nickname" value=${name} onInput=${function(e) { setName(e.target.value); }} />
        </label>` : null}
        ${error && !error.field ? html`<p class="note error" role="alert">${error.message}</p>` : null}
        ${busy ? html`<p role="status" class="field-note">${registering ? 'Creating your account…' : 'Signing in…'}</p>` : null}
        <button class="btn-primary" type="submit" disabled=${busy}>${submitTitle}</button>
      </form>
    </main>`;
  }

  // Personal account page (§8): edit display name + avatar (persisted to the DB), see match
  // history, log out. Reached from the home menu.
  function AccountAvatar(props) {
    var [failed, setFailed] = useState(null);
    var missing = isImgAvatar(props.value) && failed === props.value;
    return html`<span class="acc-avatar" role="img" aria-label=${missing ? 'Avatar preview unavailable' : 'Avatar preview'}>
      ${isImgAvatar(props.value) && !missing
        ? html`<img class="av-img" src=${props.value} alt="" onError=${function() { setFailed(props.value); }} />`
        : avatarInner(missing ? '🌱' : props.value || '🌱')}
    </span>`;
  }

  function AccountPage(props) {
    var [committed, setCommitted] = useState(function() { return loadAuth()?.user || {}; });
    var [name, setName] = useState(committed.displayName || '');
    var [avatar, setAvatar] = useState(committed.avatar || '🌱');
    var [loading, setLoading] = useState(true);
    var [loadError, setLoadError] = useState('');
    var [retry, setRetry] = useState(0);
    var [busy, setBusy] = useState(false);
    var [processing, setProcessing] = useState(false);
    var [saveNote, setSaveNote] = useState(null);
    var [photoError, setPhotoError] = useState('');
    var [avatarsOpen, setAvatarsOpen] = useState(false);
    var fileRef = useRef(null), request = useRef(false), recentTitle = useRef(null);
    var dirty = name !== (committed.displayName || '') || avatar !== (committed.avatar || '🌱');
    var emojiNames = ['Sprout','Sunflower','Cactus','Strawberry','Blueberries','Broccoli','Chili','Mushroom',
      'Blossom','Tulip','Tomato','Carrot','Corn','Clover','Caterpillar','Bee','Butterfly','Snail'];
    useUnsavedGuard(props.registerGuard, dirty, 'Discard the unsaved changes to your name or avatar?');

    function jumpToHistory() {
      recentTitle.current.focus({ preventScroll: true });
      recentTitle.current.scrollIntoView({ block: 'nearest' });
    }

    React.useLayoutEffect(function() {
      if (location.hash === '#recent-games') jumpToHistory();
    }, []);

    useEffect(function() {
      var live = true;
      setLoading(true);
      setLoadError('');
      api('GET', '/me').then(function(response) {
        if (response.status !== 200 || !response.json.user) throw Error();
        if (!live) return;
        var next = response.json.user;
        updateAuthUser(next);
        setCommitted(next);
        setName(next.displayName || '');
        setAvatar(next.avatar || '🌱');
      }).catch(function() {
        if (live) setLoadError('Could not load your profile.');
      }).finally(function() { if (live) setLoading(false); });
      return function() { live = false; };
    }, [retry]);

    async function save(e) {
      e.preventDefault();
      if (request.current || loading || loadError || processing || !dirty) return;
      var trimmed = name.trim();
      if (!trimmed) { setSaveNote({ error: true, text: 'Enter a display name.' }); return; }
      request.current = true;
      setBusy(true);
      setSaveNote(null);
      try {
        var response = await api('PATCH', '/me', { displayName: trimmed, avatar: avatar });
        if (response.status !== 200 || !response.json.user) throw Error();
        var next = response.json.user;
        updateAuthUser(next);
        setCommitted(next);
        setName(next.displayName);
        setAvatar(next.avatar || '🌱');
        setSaveNote({ text: 'Profile saved.' });
      } catch (_) { setSaveNote({ error: true, text: 'Could not save your profile. Try again.' }); }
      finally { request.current = false; setBusy(false); }
    }

    function uploadAvatar(e) {
      var file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setPhotoError('');
      setSaveNote(null);
      setProcessing(true);
      cropImageFile(file, function(url) { setAvatar(url); setProcessing(false); },
        function() { setProcessing(false); setPhotoError('Could not read this image. Choose another photo.'); });
    }

    function logout() {
      props.requestLeave(function() { api('POST', '/auth/logout').catch(function() {}); clearAuth(); props.onLogout(); });
    }

    return html`<main class="setup account-page laptop-setup">
      <${ScreenHeader} title="Your account" onBack=${props.onBack} autoFocus=${location.hash !== '#recent-games'} />
      <div class="account-workspace">
        <form class="setup-decision account-profile" aria-labelledby="profile-title" aria-busy=${loading || busy || processing} onSubmit=${save}>
          <div class="account-panel-head"><h2 id="profile-title">Profile</h2>
            <button type="button" class="btn-ghost" onClick=${jumpToHistory}>Go to recent games</button>
          </div>
          <div class="acc-head">
            <${AccountAvatar} value=${avatar} />
            <div><strong class="acc-dn">${name || committed.displayName}</strong><p class="field-note">${committed.email}</p></div>
          </div>
          ${dirty ? html`<p class="account-unsaved" role="status">Unsaved changes</p>` : null}
          ${photoError ? html`<p class="note error" role="alert">${photoError}</p>` : null}
          ${processing ? html`<p class="field-note" role="status">Preparing the photo…</p>` : null}
          ${loading ? html`<p class="field-note" role="status">Loading profile…</p>` : null}
          ${loadError ? html`<p class="note error" role="alert">${loadError}</p><button type="button" class="btn-ghost setup-submit"
            onClick=${function() { setRetry(retry + 1); }}>Retry profile</button>` : null}
          <label class="field"><span class="field-label">Display name</span>
            <input class="txt" value=${name} maxlength="24" required disabled=${loading || !!loadError || busy}
              onInput=${function(e) { setName(e.target.value); setSaveNote(null); }} />
          </label>
          <div class="acc-avatar-actions">
            <input type="file" accept="image/*" hidden ref=${fileRef} onChange=${uploadAvatar} />
            <button type="button" class="btn-ghost" disabled=${busy || processing || loading || !!loadError}
              onClick=${function() { fileRef.current.click(); }}>Upload photo</button>
            <button type="button" class="btn-ghost" disabled=${busy || processing || loading || !!loadError}
              onClick=${function() { setAvatarsOpen(true); }}>Choose emoji</button>
          </div>
          ${saveNote ? html`<p class=${'note ' + (saveNote.error ? 'error' : '')} role=${saveNote.error ? 'alert' : 'status'}>${saveNote.text}</p>` : null}
          <${SetupActions}>
            <button class="btn-primary" type="submit" disabled=${loading || !!loadError || busy || processing || !dirty}>${busy ? 'Saving…' : 'Save changes'}</button>
            <button class="btn-ghost danger" type="button" disabled=${busy || processing} onClick=${logout}>Log out</button>
          <//>
        </form>
        <section class="setup-decision account-history" aria-labelledby="recent-games">
          <h2 id="recent-games" ref=${recentTitle} tabIndex="-1">Recent games</h2>
          <${MatchHistory} userId=${committed.id} />
        </section>
      </div>
      ${avatarsOpen ? html`<${SetupSheet} title="Choose avatar emoji" onClose=${function() { setAvatarsOpen(false); }}>
        <div class="avatar-grid">${AVATAR_EMOJI.map(function(emoji,i) {
          return html`<button key=${emoji} type="button" class="av-pick" aria-label=${emojiNames[i]} aria-pressed=${avatar === emoji}
            onClick=${function() { setAvatar(emoji); setPhotoError(''); setSaveNote(null); setAvatarsOpen(false); }}>${emoji}</button>`;
        })}</div>
      <//>` : null}
    </main>`;
  }

  function matchHistoryInfo(match, userId, maps) {
    var player = (match.players || []).find(function(entry) { return entry.userId === userId; });
    var mode = match.gameMode || match.config?.gameMode || 'race';
    var teamA = function(slot) { return slot === 0 || slot === 3; };
    var won = player?.result === 'win';
    if (mode === '2v2' && player && Number.isInteger(player.slot) && Number.isInteger(match.winnerSlot)) {
      won = teamA(player.slot) === teamA(match.winnerSlot);
    }
    return {
      map: match.mapName || maps?.find(function(entry) { return entry.id === match.mapId; })?.name ||
        (/^(custom|upload):/.test(match.mapId || '') ? 'Custom garden' : 'Unknown garden'),
      mode: match.campaign ? (match.campaign.runType === 'coop' ? 'Campaign co-op' : 'Campaign solo')
        : (mode === '2v2' ? '2v2' : mode === 'survival' ? 'Survival' : 'Race'),
      result: player ? won ? 'Win' : 'Loss' : 'Recorded',
      date: new Date(match.createdAt || match.at || NaN)
    };
  }

  function MatchHistory(props) {
    var [matches, setMatches] = useState(null);
    var [maps, setMaps] = useState(null);
    var [error, setError] = useState(false);
    var [retry, setRetry] = useState(0);
    var [details, setDetails] = useState(null);
    useEffect(function() {
      var live = true;
      setError(false); setMatches(null);
      api('GET', '/matches').then(function(response) {
        if (response.status !== 200 || !Array.isArray(response.json.matches)) throw Error();
        if (live) setMatches(response.json.matches);
        if (response.json.matches.some(function(match) { return !match.mapName; })) {
          loadMapIndex().then(function(entries) { if (live) setMaps(entries); }).catch(function() {});
        }
      }).catch(function() { if (live) setError(true); });
      return function() { live = false; };
    }, [props.userId, retry]);

    if (error) return html`<div class="history-error">
      <p class="note error" role="alert">Could not load your match history.</p>
      <button class="btn-ghost" onClick=${function() { setRetry(retry + 1); }}>Retry history</button>
    </div>`;
    if (matches === null) return html`<p class="field-note" role="status">Loading history…</p>`;
    if (!matches.length) return html`<p class="field-note">No games recorded yet.</p>`;
    function dateTag(date) {
      return Number.isFinite(date.getTime()) ? html`<time dateTime=${date.toISOString()}>${date.toLocaleDateString()}</time>` : 'Date unavailable';
    }
    var info = details && matchHistoryInfo(details, props.userId, maps);
    return html`<div class="history-wrap" role="region" aria-label="Match history list" tabIndex="0">
      <ul class="history">
        ${matches.map(function(match) {
          var entry = matchHistoryInfo(match, props.userId, maps);
          return html`<li class="account-history-row" key=${match.id}>
            <span class="history-map-mode"><strong>${entry.map}</strong><span>${entry.mode} · ${dateTag(entry.date)}</span></span>
            <strong class="history-outcome">${entry.result}</strong>
            ${match.players?.length || match.campaign ? html`<button class="btn-ghost" aria-label=${'View ' + entry.mode + ' on ' + entry.map}
              onClick=${function() { setDetails(match); }}>Details</button>` : null}
          </li>`;
        })}
      </ul>
      ${info ? html`<${SetupSheet} title="Match details" onClose=${function() { setDetails(null); }}>
        <h3>${info.map}</h3>
        <p>${info.mode} · ${info.result} · ${dateTag(info.date)}${Number.isInteger(details.turns) ? ' · ' + details.turns + ' turns' : ''}</p>
        ${details.campaign ? html`<p>${details.campaign.stageName || details.campaign.boss?.name ||
          (details.campaign.boss ? bossLabel(details.campaign.boss) : 'Campaign stage')} · ${details.campaign.challengeIds?.length || 0} challenges
          ${Number.isInteger(details.campaign.earned) ? ' · ' + details.campaign.earned + ' stars earned' : ''}</p>` : null}
        ${details.players?.length ? html`<ul class="history-roster">${details.players.map(function(player,i) {
          return html`<li key=${i}>${player.name}${player.kind === 'ai' ? ' · ' + botLabel(player) : ''}</li>`;
        })}</ul>` : null}
      <//>` : null}
    </div>`;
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
    var me = loadAuth()?.user || {};
    var [code, setCode] = useState(props.code || '');
    var [defaultName, setDefaultName] = useState('');
    var joining = props.entry === 'join';
    var waiting = props.conn !== 'online' || props.pending;
    var defaults = cfgDefaults();
    useEffect(function() {
      if (!joining) loadMapIndex().then(function(maps) { setDefaultName(maps.find(function(map) { return map.id === 'medium'; })?.name || ''); }).catch(function() {});
    }, [joining]);
    function update(value) { setCode(value); props.onCode?.(value, false); }
    function submit(e) {
      e.preventDefault();
      if (waiting) return;
      if (joining) {
        if (code.length === 5) props.onJoin({ name: me.displayName, code: code });
      } else props.onCreate({ name: me.displayName, mapId: 'medium' });
    }

    return html`<main class="setup online-setup laptop-setup">
      <${ScreenHeader} title="Online multiplayer" onBack=${props.onBack} />
      <div class="room-entry-meta">
        <span class="playing-as"><span class="acc-avatar small">${avatarInner(me.avatar || '🌱')}</span><strong>${me.displayName}</strong></span>
        <${ConnectionStatus} conn=${props.conn} />
      </div>
      <div class="acc-tabs" role="group" aria-label="Room setup">
        <button class="btn-ghost" type="button" aria-pressed=${!joining} disabled=${props.pending}
          onClick=${function() { if (joining) props.onEntry('online'); }}>Create a room</button>
        <button class="btn-ghost" type="button" aria-pressed=${joining} disabled=${props.pending}
          onClick=${function() { if (!joining) props.onEntry('join'); }}>Join a room</button>
      </div>
      <form class="setup-decision setup-join" onSubmit=${submit} aria-busy=${props.pending}>
        ${joining ? html`<${RoomCodeField} code=${code} onChange=${update} disabled=${props.pending} error=${props.error ? 'online-entry-error' : null} />`
          : html`<h2>Default match</h2>
            <p>${defaultName || 'Built-in map'} · Race · ${defaults.defaultTargetLaps} laps</p>
            <p class="field-note">${cfgSummary(defaults)}</p>
            <p class="field-note">After creating the room, choose the map, rules and seats in the lobby.</p>`}
        ${props.error ? html`<p class="note error" role="alert" id="online-entry-error">${props.error}</p>` : null}
        <button class="btn-primary setup-submit" type="submit" disabled=${waiting || joining && code.length !== 5}>
          ${joining ? props.pending ? 'Joining room…' : 'Join room' : props.pending ? 'Creating room…' : 'Create room'}
        </button>
      </form>
    </main>`;
  }

  function RoomPresets(props) {
    var [presets, setPresets] = useState(null);
    var [error, setError] = useState('');
    var [load, setLoad] = useState(0);
    var [selection, setSelection] = useState('');
    var [name, setName] = useState('');
    var [saving, setSaving] = useState(false);
    var [saved, setSaved] = useState('');
    var inFlight = useRef(false);
    useEffect(function() {
      var live = true;
      setError('');
      api('GET', '/presets').then(function(response) {
        if (!live) return;
        if (response.status === 200) setPresets(response.json.presets);
        else setError('Could not load your presets.');
      }).catch(function() { if (live) setError('Could not load your presets.'); });
      return function() { live = false; };
    }, [load]);
    async function save(e) {
      e.preventDefault();
      if (inFlight.current || !name.trim()) return;
      inFlight.current = true;
      setSaving(true);
      setError('');
      setSaved('');
      try {
        var response = await api('POST', '/presets', { name: name.trim(), config: Object.assign({}, props.cfg, { targetLaps: props.cfg.defaultTargetLaps }) });
        if (response.status !== 201) throw Error();
        setName('');
        setSaved('Preset saved.');
        setLoad(function(n) { return n + 1; });
      } catch (_) { setError('Could not save this preset. Try again.'); }
      finally { setSaving(false); inFlight.current = false; }
    }
    var selected = presets?.find(function(preset) { return preset.id === selection; });
    return html`<${SetupSheet} title="Settings presets" onClose=${props.onClose} applyDisabled=${!selected || props.disabled || saving}
      onApply=${function() {
        if (!selected) return;
        props.onApply(Object.assign(cfgDefaults(), selected.config, { defaultTargetLaps: selected.config.targetLaps || selected.config.defaultTargetLaps || props.cfg.defaultTargetLaps }));
        props.onClose();
      }}>
      ${error ? html`<p class="note error" role="alert">${error}</p><button class="btn-ghost" onClick=${function() { setLoad(load + 1); }}>Retry presets</button>` : null}
      ${presets ? presets.length ? html`<label class="field"><span class="field-label">Settings preset</span>
        <select class="txt" value=${selection} onChange=${function(e) { setSelection(e.target.value); }}>
          <option value="">Choose a preset</option>
          ${presets.map(function(entry) { return html`<option key=${entry.id} value=${entry.id}>${entry.name}</option>`; })}
        </select>
      </label>` : html`<p>No saved presets yet.</p>` : !error ? html`<p role="status">Loading presets…</p>` : null}
      <form class="setup-preset-form" onSubmit=${save}>
        <label class="field"><span class="field-label">New preset name</span><input class="txt" value=${name}
          maxlength="60" required onInput=${function(e) { setName(e.target.value); }} /></label>
        <button class="btn-ghost" type="submit" disabled=${saving || !name.trim()}>${saving ? 'Saving…' : 'Save current settings'}</button>
        ${saved ? html`<p class="field-note" role="status">${saved}</p>` : null}
      </form>
    <//>`;
  }

  function Lobby(props) {
    var room = props.room, net = props.net;
    var isHost = room.youSlot != null && room.youSlot === room.hostSlot;
    var mySeat = room.seats[room.youSlot];
    var [showCfg, setShowCfg] = useState(false);
    var [showPresets, setShowPresets] = useState(false);
    var [confirmActions, setConfirmActions] = useState(loadConfirmPref);
    var [settingsPending, setSettingsPending] = useState('');
    var [starting, setStarting] = useState(false);
    var [mapError, setMapError] = useState('');
    var [configError, setConfigError] = useState('');
    var [currentMap, setCurrentMap] = useState(null);
    var [copyNote, setCopyNote] = useState('');
    var [manualInvite, setManualInvite] = useState(false);
    var [notice, setNotice] = useState('');
    var sent = useRef(null), serial = useRef(0), startLock = useRef(false);
    var lastRevision = useRef(room.setupRevision);
    var link = location.origin + location.pathname + '?room=' + room.code;

    useEffect(function() {
      return net.on(function(frame) {
        if (frame.t !== 'lobby_config_ack' || frame.setupId !== sent.current?.id) return;
        var request = sent.current;
        sent.current = null;
        setSettingsPending('');
        if (frame.code) (request.map ? setMapError : setConfigError)(frame.message);
        else if (request.preview) setCurrentMap(request.preview);
      });
    }, [net]);

    useEffect(function() {
      if (room.setupRevision !== lastRevision.current && room.setupChange) setNotice(room.setupChange + '. Ready was cleared.');
      lastRevision.current = room.setupRevision;
    }, [room.setupRevision, room.setupChange]);

    useEffect(function() {
      if (props.conn !== 'online' || !isHost) {
        sent.current = null;
        setSettingsPending('');
      }
      if (props.conn !== 'online' || props.error || !isHost) {
        startLock.current = false;
        setStarting(false);
      }
    }, [props.conn, props.error, isHost]);

    function submitConfig(fields, map, preview) {
      if (!canEdit || sent.current || net.status !== 'open') return;
      var id = ++serial.current;
      sent.current = { id: id, map: map, preview: preview };
      setMapError('');
      setConfigError('');
      props.onRequest();
      setSettingsPending(map ? 'Changing map…' : 'Applying settings…');
      net.lobbyConfig(Object.assign({ setupId: id }, fields));
    }
    function selectMap(selection) {
      if (selection.json) {
        submitConfig({ mapJson: selection.json }, true, Object.assign({}, selection.map, { id: 'upload:' + room.code }));
      } else if (selection.id !== room.mapId) submitConfig({ mapId: selection.id }, true, selection.map);
    }
    function pushCfg(cfg, policy) {
      submitConfig(Object.assign({ config: Object.assign({}, cfg, { targetLaps: cfg.defaultTargetLaps }) }, policy));
    }
    function toggleConfirm(value) { setConfirmActions(value); saveConfirmPref(value); }
    function copyLink() {
      if (!navigator.clipboard?.writeText) { setManualInvite(true); return; }
      navigator.clipboard.writeText(link).then(function() { setCopyNote('Invite link copied.'); })
        .catch(function() { setManualInvite(true); });
    }

    var viewCfg = Object.assign(cfgDefaults(), room.config || {}, { defaultTargetLaps: room.targetLaps });
    var aiTakeover = room.aiTakeover !== false;
    var allowSpectators = room.allowSpectators !== false;
    var active = room.seats.filter(function(seat) { return seat.kind !== 'open'; });
    var notReady = active.filter(function(seat) { return seat.kind === 'human' && (!seat.ready || !seat.connected); });
    var lobbyMode = viewCfg.gameMode || 'race';
    var levels = room.aiLevels || ['easy', 'hard'];
    var connected = props.conn === 'online', canEdit = isHost && connected && !settingsPending && !starting;
    var requirements = [];
    if (!connected) requirements.push('Wait for the room to reconnect.');
    if (lobbyMode === '2v2' && active.length !== 4) requirements.push('2v2 needs four occupied seats.');
    else if (active.length < 2) requirements.push('Fill at least two seats.');
    if (notReady.length) requirements.push('Waiting for Ready from ' + notReady.map(function(seat) { return seat.name; }).join(', ') + '.');
    if (room.seats.some(function(s) { return s.kind === 'ai' && s.profileId === 'eris'; }) &&
        !(room.botProfiles || []).some(function(p) { return p.id === 'eris'; })) requirements.push('Eris is unavailable in this mode or for this host.');
    var canStart = canEdit && !requirements.length;
    var displayedMap = currentMap?.id === room.mapId ? currentMap : null;
    function start() {
      if (!canStart || startLock.current) return;
      startLock.current = true;
      props.onRequest();
      setStarting(true);
      net.start({ setupRevision: room.setupRevision });
    }
    return html`<main class="setup laptop-setup lobby">
      <${ScreenHeader} title="Room lobby" />
      <div class="laptop-grid">
        <section class="setup-decision lobby-roster" aria-label="Seats and invitation">
          <div class="setup-invite">
            <span>Room code</span><${CopyCode} code=${room.code} />
            <button class="btn-ghost" onClick=${copyLink}>Copy invite link</button>
            <button class="btn-ghost" onClick=${function() { setManualInvite(true); }}>Show link</button>
          </div>
          ${copyNote ? html`<p class="field-note" role="status">${copyNote}</p>` : null}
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
        <section class="setup-decision setup-match-options" aria-label="Match settings and ready">
          <h2>Match settings</h2>
          <${MapPicker} value=${room.mapId} name=${room.mapName} currentMap=${displayedMap} summary=${room.mapStats} online=${isHost}
            onApply=${isHost ? selectMap : null} disabled=${!canEdit} error=${mapError} />
          ${isHost ? html`<div class="setup-room-goal">
            <label class="field"><span class="field-label">Game mode</span>
              <select class="txt" disabled=${!canEdit} value=${viewCfg.gameMode}
                onChange=${function(e) { pushCfg(Object.assign({}, viewCfg, { gameMode: e.target.value })); }}>
                ${GAME_MODES.map(function(mode) { return html`<option key=${mode[0]} value=${mode[0]}>${mode[1]}</option>`; })}
              </select>
            </label>
            <${MatchGoal} mode=${viewCfg.gameMode} value=${viewCfg.defaultTargetLaps} disabled=${!canEdit}
              onChange=${function(value) { pushCfg(Object.assign({}, viewCfg, { defaultTargetLaps: value })); }} />
          </div>` : html`<p class="field-note">${(GAME_MODES.find(function(mode) { return mode[0] === lobbyMode; }) || GAME_MODES[0])[1]}
            ${lobbyMode === 'survival' ? '' : ' · ' + room.targetLaps + ' laps'} · Host controls these settings</p>`}
          <div class="setup-settings-line">
            <button class="btn-ghost" disabled=${isHost && !canEdit} onClick=${function() { setShowCfg(true); }}>Advanced settings</button>
            ${isHost && loadAuth() ? html`<button class="btn-ghost" disabled=${!canEdit} onClick=${function() { setShowPresets(true); }}>Presets</button>` : null}
            <p class="field-note">${advancedSummary(viewCfg)}</p>
          </div>
          <${ConfirmSetupActions} value=${confirmActions} onChange=${toggleConfirm} />
          <div class="setup-ready">
            ${notice && notReady.length ? html`<p class="field-note" role="status">${notice}</p>` : null}
            ${props.error || configError ? html`<p class="note error" role="alert">${props.error || configError}</p>` : null}
            <${SetupActions} status=${settingsPending || (starting ? 'Starting game…' : requirements.join(' ') || (isHost ? null : 'Waiting for the host to start…'))}>
              ${mySeat && mySeat.kind === 'human' ? html`<button class=${isHost ? 'btn-ghost' : 'btn-primary'} aria-pressed=${mySeat.ready}
                disabled=${!connected || !!settingsPending || starting} onClick=${function() { net.lobbySet({ setupRevision: room.setupRevision, slot: { ready: !mySeat.ready } }); }}>${mySeat.ready ? '✅ Ready' : 'Ready up'}</button>` : null}
              ${isHost ? html`<button class="btn-primary" disabled=${!canStart} onClick=${start}>Start game</button>` : null}
              <button class="btn-ghost" onClick=${props.onLeave}>Leave</button>
            <//>
          </div>
        </section>
      </div>
      ${showCfg ? html`<${AdvancedSettings} cfg=${viewCfg} mapId=${room.mapId} pathTiles=${room.mapStats?.pathTiles} readOnly=${!canEdit} onApply=${pushCfg}
        policy=${{ aiTakeover: aiTakeover, allowSpectators: allowSpectators }}
        onClose=${function() { setShowCfg(false); }} />` : null}
      ${showPresets ? html`<${RoomPresets} cfg=${viewCfg} disabled=${!canEdit} onApply=${pushCfg}
        onClose=${function() { setShowPresets(false); }} />` : null}
      ${manualInvite ? html`<${SetupSheet} title="Invite link" onClose=${function() { setManualInvite(false); }}>
        <label class="field"><span class="field-label">Invite address</span>
          <input class="txt" readOnly value=${link} onFocus=${function(e) { e.target.select(); }} />
        </label>
      <//>` : null}
    </main>`;
  }

  function campaignInviteCode() {
    return new URLSearchParams(location.search).get('campaign')?.trim().toUpperCase() || '';
  }

  function cleanCampaignCode(value) {
    return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  }

  function campaignEntryMessage(code, message, groupCode) {
    return ({
      bad_room_code: 'Enter the five-character room code from your invite.',
      no_such_room: (groupCode ? 'No Campaign group matches ' + groupCode + '.' : 'This Campaign group has closed.') + ' Check the code or ask for a fresh invite.',
      room_full: 'This Campaign group is full. Retry when a seat opens or use another invite.',
      not_campaign: 'This code belongs to an Online room. Check the Campaign invite.',
      campaign_seat_owned: 'This stage has already started. Only players already in the group can rejoin.',
      cannot_resume: 'This session could not be resumed. Return to stages or rejoin with an invite from the host.',
      no_campaign: 'No Campaign session is waiting to resume.',
      seat_reclaimed: 'Your seat was opened on another connection. Rejoin here or return to stages.',
      already_in_campaign: 'You already have a Campaign session. Return to stages to resume or leave that group first.',
      stage_locked: 'This stage is locked for the current host. Return to stages and choose an unlocked one.'
    })[code] || message || 'Could not open Campaign. Try again.';
  }

  function OnlineGame(props) {
    var netRef = useRef(null);
    var _conn = useState('connecting'); var conn = _conn[0], setConn = _conn[1];
    var _room = useState(null); var room = _room[0], setRoom = _room[1];
    var _game = useState(null); var game = _game[0], setGame = _game[1];
    var _err = useState(null); var err = _err[0], setErr = _err[1];
    var _pending = useState(false), pending = _pending[0], setPending = _pending[1];
    var request = useRef(false);
    var campaignSent = useRef(false), joinSent = useRef(false);
    var activeRoom = useRef(null), connRef = useRef(conn);
    connRef.current = conn;
    var [entryError, setEntryError] = useState(null);
    function finishRequest() { request.current = false; setPending(false); }

    var latestFrame = useRef(null);
    React.useLayoutEffect(function () {
      var frame = latestFrame.current;
      if (!frame || !window.ggCampaignTimings) return;
      latestFrame.current = null;
      window.GGNet.mark('screen.commit', frame);
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { window.GGNet.mark('screen.afterPaint', frame); });
      });
    }, [room, game]);

    useEffect(function () {
      var warm = props.warm && !props.warm.failed && props.warm.token === loadAuth()?.accessToken
        ? props.warm.take() : null;
      if (!warm && props.warm) props.warm.discard();
      var net = warm ? warm.net : new window.GGNet();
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
          var s = loadSession();
          var isCampaign = !!props.campaign;
          var matches = s && (isCampaign ? s.mode === 'campaign' : s.mode !== 'campaign');
          setEntryError(null);
          if (!isCampaign && props.autoJoin && props.code?.length === 5 && !joinSent.current && !activeRoom.current) {
            joinSent.current = true;
            request.current = true;
            setPending(true);
            net.joinRoom({ code: props.code, ordinaryOnly: true });
          } else if (isCampaign && activeRoom.current && matches && s.code === activeRoom.current.code && s.token) {
            net.joinRoom({ code: s.code, resumeToken: s.token });
          } else if (props.campaign?.joinCode) {
            var code = props.campaign.joinCode;
            if (!/^[A-Z0-9]{5}$/.test(code)) {
              setEntryError(campaignEntryMessage('bad_room_code', null, code));
              setConn('online');
            } else net.joinRoom({ code: code, campaignOnly: true });
          } else if (props.campaign?.request && !campaignSent.current) {
            campaignSent.current = true;
            net.createCampaign(props.campaign.request);
          } else if (matches && s.code && s.token) net.joinRoom({ code: s.code, resumeToken: s.token });
          else if (isCampaign) net.send({ t: 'resume_campaign' });
          else setConn('online');
          return;
        }
        if (msg.t === '_closed') {
          if (!activeRoom.current) joinSent.current = false;
          finishRequest();
          retryConnection();
          return;
        }
        if (msg.t === 'room') {
          if (props.campaign) latestFrame.current = { type: 'room', traceId: msg.traceId, saveStatus: msg.campaign?.saveStatus };
          if (msg.campaign && campaignInviteCode()) {
            var locationUrl = new URL(location.href);
            locationUrl.searchParams.delete('campaign');
            locationUrl.searchParams.set('screen', 'campaign');
            history.replaceState(history.state, '', locationUrl);
          }
          if (!props.campaign && new URLSearchParams(location.search).has('room')) {
            var roomUrl = new URL(location.href);
            roomUrl.searchParams.delete('room');
            roomUrl.searchParams.set('screen', props.entry || 'online');
            history.replaceState(history.state, '', roomUrl);
          }
          if (!props.campaign) props.onCode?.(msg.code, false);
          finishRequest();
          activeRoom.current = msg;
          setRoom(msg);
          setErr(null);
          setEntryError(null);
          if (msg.status === 'lobby') setConn('online');
          if (msg.youToken) saveSession({ code: msg.code, token: msg.youToken,
            mode: msg.campaign ? 'campaign' : 'online', attemptId: msg.campaign?.attemptId, stageName: msg.campaign?.stageName });
          return;
        }
        if (msg.t === 'state' || msg.t === 'step') { if(props.campaign) latestFrame.current={type:msg.t,traceId:msg.traceId,seq:msg.seq}; setGame(function (previous) { return roomGame(previous, msg.game, msg.seq); }); setConn('online'); return; }
        if (msg.t === 'ended') { return; }              // winner is already in the game state
        if (msg.t === 'error') {
          finishRequest();
          if (msg.code === 'bad_token' && !refreshedAuth) {
            refreshedAuth = true;
            api('GET', '/me').then(function(res) {
              if (leaving) return;
              var auth = loadAuth();
              if (res.status === 200 && auth && net.status === 'open') net.send({ t: 'auth', token: auth.accessToken });
              else if (res.status === 401 && props.onRequireAuth) {
                clearAuth();
                props.onRequireAuth(activeRoom.current ? {} : props.campaign);
              } else if (props.campaign) {
                activeRoom.current = null;
                setRoom(null);
                setGame(null);
                setEntryError('Could not verify your account. Check the connection and try again.');
                setConn('online');
              } else { setErr('Sign in again to resume your stage.'); setConn('online'); }
            }).catch(function() {
              if (leaving) return;
              if (props.campaign) {
                activeRoom.current = null;
                setRoom(null);
                setGame(null);
                setEntryError('Could not reconnect. Check your connection and try again.');
              } else setErr('Could not reconnect. Check your connection and try again.');
              setConn('online');
            });
            return;
          }
          if (props.campaign) {
            if (msg.code === 'campaign_active' && msg.roomCode) {
              net.joinRoom({ code: msg.roomCode, campaignOnly: true });
              return;
            }
            if (msg.code === 'bad_token') {
              clearAuth();
              props.onRequireAuth(activeRoom.current ? {} : props.campaign);
              return;
            }
            var message = campaignEntryMessage(msg.code, msg.msg, props.campaign.joinCode || '');
            var lostSeat = ['cannot_resume','no_such_room','kicked','seat_reclaimed'].includes(msg.code);
            if (activeRoom.current && !lostSeat && connRef.current === 'online') setErr(message);
            else {
              activeRoom.current = null;
              setEntryError(message);
              setRoom(null);
              setGame(null);
              setConn('online');
            }
            if (lostSeat && msg.code !== 'seat_reclaimed' && (!props.campaign.joinCode || loadSession()?.code === props.campaign.joinCode)) clearSession();
          } else {
            if (msg.code === 'bad_token' && props.onRequireAuth) { clearAuth(); props.onRequireAuth(); return; }
            setErr(({ kicked: 'The host removed you from the room.', no_such_room: 'No Online room matches that code. Check it and try again.',
              room_full: 'This room is full. Ask the host to free a seat or try another code.',
              not_joinable: 'This match already started. Use Watch to view it.',
              not_online_room: 'This is a Campaign code. Join from Campaign.' })[msg.code] || msg.msg || msg.code);
            if (msg.code === 'cannot_resume' || msg.code === 'kicked' || msg.code === 'no_such_room' && activeRoom.current) clearSession();
            if (['cannot_resume','no_such_room','kicked','room_full','not_joinable','not_online_room','already_in_room'].includes(msg.code)) {
              activeRoom.current = null; setRoom(null); setGame(null); setConn('online');
            }
          }
          return;
        }
      });
      if (warm?.authenticated && net.status === 'open') {
        setConn('syncing');
        net.emit({ t: 'authed' });
      } else if (warm && net.status === 'open') {
        setConn('syncing');
      } else if (!warm || net.status !== 'connecting') {
        tryConnect();
      }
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
    function onJoin(opts) { startRequest('joinRoom', Object.assign({ ordinaryOnly: true }, opts)); }
    function leaveToMenu(focusChallenges) {
      if (!props.campaign || activeRoom.current) clearSession();
      var url = new URL(location.href);
      if (url.searchParams.has('campaign')) {
        url.searchParams.delete('campaign');
        url.searchParams.set('screen', 'campaign');
        history.replaceState(history.state, '', url);
      }
      if (netRef.current) { netRef.current.leave(); netRef.current.close(); }
      var campaign = room?.campaign;
      var won = campaign?.result?.outcome === 'won' || game?.players[game.winner]?.campaignSide === 'humans';
      props.onQuit(campaign, focusChallenges === true, won && !campaign?.receipt);
    }

    // playing (or ended): hand the authoritative game to the shared Game view
    if (room && room.status !== 'lobby' && game) {
      var mySeat = room.seats[room.youSlot];
      var youPlayerId = mySeat ? mySeat.playerId : null;
      return html`<${Game} key=${room.campaign ? room.campaign.attemptId : room.code} net=${netRef.current} connection=${conn} room=${room} game=${hydrateAvatars(game, room)} youPlayerId=${youPlayerId} roomCode=${room.code} onQuit=${leaveToMenu}
        onRestart=${room.campaign ? function () { setErr(null); netRef.current.restartCampaign(); } : null} onRetrySave=${function () { netRef.current.retryCampaignResult(); }} onChangeChallenges=${function(){leaveToMenu(true);}} campaignError=${err} />`;
    }
    if (room && room.status === 'lobby' && room.campaign) return html`<${CampaignLobby} room=${room} net=${netRef.current} conn=${conn} error=${err} onRequest=${function(){setErr(null);}} onLeave=${leaveToMenu} />`;
    if (room && room.status === 'lobby') {
      return html`<${Lobby} room=${room} net=${netRef.current} conn=${conn} error=${err} onRequest=${function() { setErr(null); }} onLeave=${leaveToMenu} />`;
    }
    if (props.campaign) {
      var joining = !!props.campaign.joinCode;
      var title = joining ? 'Join a Campaign group' : props.campaign.request ? 'Campaign' : 'Resume Campaign';
      var status = conn === 'offline' ? 'Reconnecting…' : joining ? 'Joining group…'
        : props.campaign.request?.runType === 'coop' ? 'Creating Campaign group…' : props.campaign.request ? 'Starting stage…' : 'Resuming stage…';
      return html`<main class="setup laptop-setup campaign-connection">
        <${ScreenHeader} title=${title} />
        <section class="setup-decision">
          ${joining ? html`<p class="field-note">Room code <strong>${props.campaign.joinCode}</strong></p>` : null}
          ${entryError ? html`<p class="note error" role="alert">${entryError}</p>` : html`<p role="status">${status}</p>`}
          <${SetupActions}>
            ${entryError ? html`<button class="btn-primary" onClick=${props.onRetry}>Try again</button>` : null}
            <button class="btn-ghost" onClick=${leaveToMenu}>${joining && entryError ? 'Edit room code' : 'Back to stages'}</button>
          <//>
        </section>
      </main>`;
    }
    return html`<${OnlineSetup} conn=${conn} pending=${pending} entry=${props.entry} code=${props.code} error=${err}
      onCode=${props.onCode} onEntry=${props.onEntry} onCreate=${onCreate} onJoin=${onJoin} onBack=${props.onQuit} />`;
  }

  // ===================================================================
  //  MAP MAKER (§15.1) — draw a board, validate it live, save/load/share, test-play locally.
  // ===================================================================
  var EDITOR_SPAN = [26,19];
  var EDITOR_TOOLS = [
    ['path', 'Draw road'], ['start', 'Start'], ['checkpoint', 'Checkpoint'], ['erase', 'Erase'], ['pan', 'Pan']
  ];
  function keyXY(x, y) { return x + ',' + y; }
  function slugId() { return 'draft-' + Math.random().toString(36).slice(2, 8); }
  function emptyRoad() { return { waypoints: [], closed: false }; }
  function blankDraft() {
    return { id: slugId(), name: 'My Garden', blurb: '', start: null, checkpoints: [], requireCheckpoints: true, paths: [emptyRoad()] };
  }
  function grids(origin, axis) { return Array.from({ length: EDITOR_SPAN[axis] }, function(_, index) { return origin + index; }); }
  function cellLabel(point) { return point.join(', '); }
  function sameCell(a,b) { return !!a && !!b && a[0] === b[0] && a[1] === b[1]; }

  function makerShape(draft) {
    var routes = new Map(), incoming = new Map(), fault;
    var points = draft.paths.flatMap(function(road) { return road.waypoints; });
    if (points.length > 4000) {
      return { routes: routes, fault: { text: 'Shorten this track to at most 4,000 waypoints.', point: points[0] } };
    }
    var xs = points.map(function(point) { return point[0]; }), ys = points.map(function(point) { return point[1]; });
    var area = (Math.max.apply(null,xs) - Math.min.apply(null,xs) + 5) * (Math.max.apply(null,ys) - Math.min.apply(null,ys) + 5);
    if (points.length && area > 65536) {
      return { routes: routes, fault: { text: 'The road covers too much area to preview. Remove or move distant points.', point: points[0] } };
    }
    var roadCount = 0, cellCount = 0;
    draft.paths.some(function(road, index) {
      var ends = road.waypoints;
      if (!ends.length) return false;
      if (ends.length < 2) {
        fault = { text: 'Road ' + (index+1) + ' needs another point.', point: ends[0], road: index };
        return true;
      }
      try {
        var cells = window.GGMaps.expandWaypoints(ends, road.closed);
        cellCount += cells.length;
        if (cellCount > 20000) throw Error('size');
        roadCount++;
        cells.forEach(function(point, i) {
          var id = keyXY(point[0],point[1]);
          if (!routes.has(id)) routes.set(id, { point: point, outgoing: new Set() });
          var next = cells[i+1] || (road.closed && cells[0]);
          if (!next || sameCell(point,next)) return;
          var target = keyXY(next[0],next[1]);
          routes.get(id).outgoing.add(target);
          if (!incoming.has(target)) incoming.set(target, new Set());
          incoming.get(target).add(id);
        });
      } catch(error) {
        fault = { text: error.message === 'size' ? 'Shorten this track. The preview supports up to 20,000 road steps.'
          : 'Road ' + (index+1) + ' has a diagonal segment. Align both points, including the last and first points of a loop.',
          point: ends[ends.length-1], road: index };
        return true;
      }
      return false;
    });
    var base = draft.start && keyXY(draft.start[0],draft.start[1]);
    if (!routes.has(base)) base = routes.keys().next().value;
    function reach(edges) {
      var visit = new Set([base]), queue = [base];
      for (var i=0; i<queue.length; i++) {
        edges(queue[i])?.forEach(function(id) { if (!visit.has(id)) { visit.add(id); queue.push(id); } });
      }
      return visit;
    }
    var forward = reach(function(id) { return routes.get(id)?.outgoing; });
    var backward = reach(function(id) { return incoming.get(id); });
    var entries = Array.from(routes.entries());
    var dead = entries.find(function(entry) { return !entry[1].outgoing.size; }) ||
      entries.find(function(entry) { return !forward.has(entry[0]) || !backward.has(entry[0]); });
    return { routes: routes, fault: fault, roadCount: roadCount, deadEnd: dead?.[1].point };
  }

  function makerChecks(draft, shape) {
    var keys = draft.checkpoints.map(function(point) { return keyXY(point[0],point[1]); });
    var startKey = draft.start && keyXY(draft.start[0],draft.start[1]);
    var duplicate = keys.findIndex(function(key,index) { return key === startKey || keys.indexOf(key) !== index; });
    var offTrack = keys.findIndex(function(key) { return !shape.routes.has(key); });
    var firstRoad = shape.routes.values().next().value?.point;
    return [
      { title: 'Road', mode: 'path', text: shape.fault?.text || (shape.roadCount ? '' : 'Place two points in the same row or column.'),
        point: shape.fault?.point, road: shape.fault?.road },
      { title: 'Closed route', mode: 'path', text: shape.roadCount && !shape.fault ? shape.deadEnd ? 'This road cannot make a full lap. Reconnect it to the loop.' : '' : 'Draw a road to check the loop.',
        point: shape.deadEnd },
      { title: 'Start', mode: 'start', text: !draft.start ? 'Place Start on a road cell.' : !shape.routes.has(startKey)
        ? 'Start is off the road.' : keys.includes(startKey) ? 'Start and a checkpoint occupy the same cell.' : '',
        point: draft.start || firstRoad },
      { title: 'Checkpoints', mode: 'checkpoint', text: duplicate >= 0 ? 'Each checkpoint needs its own cell, separate from Start.'
        : offTrack >= 0 ? 'This checkpoint is off the road.' : draft.requireCheckpoints && !keys.length
          ? 'Add a checkpoint or turn off the checkpoint requirement.' : '',
        point: duplicate >= 0 ? draft.checkpoints[duplicate] : offTrack >= 0 ? draft.checkpoints[offTrack] : firstRoad }
    ];
  }

  function parseMakerMap(source) {
    if (!source || typeof source !== 'object' || !Array.isArray(source.paths) ||
      source.paths.length > 200 || source.checkpoints && !Array.isArray(source.checkpoints)) {
      throw Error('Choose a map JSON object with a paths array and checkpoint coordinates.');
    }
    function point(value) {
      if (!Array.isArray(value) || value.length !== 2 || !value.every(function(n) { return Number.isSafeInteger(n) && Math.abs(n) <= 100000; })) {
        throw Error('Use whole-number [x, y] coordinates between −100000 and 100000.');
      }
      return value;
    }
    var paths = source.paths.map(function(road) {
      if (!Array.isArray(road?.waypoints)) throw Error('Every road needs a waypoints array.');
      return { waypoints: road.waypoints.map(point), closed: !!road.closed };
    });
    return {
      id: slugId(),
      name: typeof source.name === 'string' && source.name.trim() ? source.name.slice(0,60) : 'Imported garden',
      blurb: typeof source.blurb === 'string' ? source.blurb.slice(0,120) : '',
      start: source.start == null ? null : point(source.start),
      checkpoints: (source.checkpoints || []).map(point), requireCheckpoints: source.requireCheckpoints !== false,
      paths: paths.length ? paths : [emptyRoad()]
    };
  }

  function MapMaker(props) {
    var [draft, setDraft] = useState(blankDraft);
    var [active, setActive] = useState(0);
    var [editId, setEditId] = useState(null);
    var [isPublic, setPublic] = useState(false);
    var [savedSignature, setSavedSignature] = useState(function() { return JSON.stringify([draft,false]); });
    var [mode, setMode] = useState('path');
    var [cursor, setCursor] = useState([0,0]);
    var [origin, setOrigin] = useState([-3,-3]);
    var [feedback, setFeedback] = useState(null);
    var [sheet, setSheet] = useState('');
    var [sheetError, setSheetError] = useState('');
    var [loadingSheet, setLoadingSheet] = useState(false);
    var [replacement, setReplacement] = useState(null);
    var [saving, setSaving] = useState(false);
    var [undo, setUndo] = useState([]);
    var [records, setRecords] = useState(null);
    var [chosen, setChosen] = useState('');
    var [raw, setRaw] = useState('');
    var [visibility, setVisibility] = useState(false);
    var [jump, setJump] = useState(['0','0']);
    var board = useRef(null), wanted = useRef(null), busy = useRef(false), drag = useRef(null);
    var sheetRequest = useRef(0);
    var road = draft.paths[active];
    var signature = JSON.stringify([draft,isPublic]);
    var dirty = savedSignature !== signature;
    var shape = React.useMemo(function() { return makerShape(draft); }, [draft.paths,draft.start]);
    var checks = makerChecks(draft,shape);
    var json = React.useMemo(function() {
      return Object.assign({}, draft, { name: draft.name.trim(), paths: draft.paths.filter(function(p) { return p.waypoints.length; }) });
    }, [draft]);
    var validation = React.useMemo(function() {
      return checks.some(function(check) { return check.text; }) ? null : window.GGMaps.validateMap(json);
    }, [json,shape]);
    var ready = validation?.ok === true;
    var plots = React.useMemo(function() {
      return new Set((validation?.built?.plots || []).map(function(p) { return keyXY(p.x,p.y); }));
    }, [validation]);
    var pointKeys = new Set(road.waypoints.map(function(p) { return keyXY(p[0],p[1]); }));
    useUnsavedGuard(props.registerGuard, dirty, 'Discard the unsaved changes to this map?');

    function flash(text, error) { setFeedback({ text: text, error: !!error }); }
    function update(next, newActive) {
      setUndo(function(steps) { return steps.slice(-39).concat([{ draft: draft, active: active }]); });
      setDraft(next);
      if (newActive !== undefined) setActive(newActive);
      setFeedback(null);
    }
    function undoLast() {
      var old = undo.at(-1);
      if (!old) return;
      setDraft(old.draft);
      setActive(old.active);
      setUndo(undo.slice(0,-1));
      setFeedback(null);
    }
    function changeRoad(next) {
      update(Object.assign({}, draft, { paths: draft.paths.map(function(current,i) { return i === active ? next : current; }) }));
    }
    function moveCursor(point, center) {
      wanted.current = keyXY(point[0],point[1]);
      setCursor(point);
      setOrigin(function(old) {
        return point.map(function(value,i) {
          var span = EDITOR_SPAN[i];
          return center ? value - Math.floor(span / 2) : Math.min(value, Math.max(old[i], value - span + 1));
        });
      });
    }
    React.useLayoutEffect(function() {
      if (!wanted.current) return;
      var cell = board.current?.querySelector('[data-cell="' + wanted.current + '"]');
      wanted.current = null;
      if (cell) {
        cell.focus({ preventScroll: true });
        var frame = board.current;
        var bounds = frame.getBoundingClientRect(), tile = cell.getBoundingClientRect();
        var dx = tile.left < bounds.left ? tile.left - bounds.left : Math.max(0,tile.right - bounds.right);
        var dy = tile.top < bounds.top ? tile.top - bounds.top : Math.max(0,tile.bottom - bounds.bottom);
        frame.scrollBy({ left: dx, top: dy });
      }
    }, [cursor,origin]);
    function panBy(dx,dy,base) {
      var next = [base[0]+dx,base[1]+dy];
      setOrigin(next);
      return next;
    }
    function gridKey(e) {
      var delta = { ArrowUp:[0,-1], ArrowDown:[0,1], ArrowLeft:[-1,0], ArrowRight:[1,0] }[e.key];
      if (!delta) return;
      e.preventDefault();
      if (e.shiftKey || mode === 'pan') {
        var scale = e.shiftKey ? 4 : 1;
        panBy(delta[0]*scale,delta[1]*scale,origin);
        var point = [cursor[0]+delta[0]*scale,cursor[1]+delta[1]*scale];
        wanted.current = keyXY(point[0],point[1]); setCursor(point);
      } else moveCursor([cursor[0]+delta[0],cursor[1]+delta[1]]);
    }
    function pointerStart(e) {
      if (mode !== 'pan' || e.button !== 0) return;
      e.preventDefault();
      var size = board.current.querySelector('.mm-cell').getBoundingClientRect().width;
      drag.current = { origin: origin, x: e.clientX, y: e.clientY, size: size };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    function pointerMove(e) {
      var state = drag.current;
      if (!state) return;
      var next = panBy(Math.round((state.x-e.clientX)/state.size),Math.round((state.y-e.clientY)/state.size),state.origin);
      setCursor(next.map(function(value,i) { return value + Math.floor(EDITOR_SPAN[i] / 2); }));
    }
    function onCell(point) {
      if (busy.current || mode === 'pan') return;
      moveCursor(point);
      var key = keyXY(point[0],point[1]);
      var checkpoint = draft.checkpoints.some(function(cell) { return sameCell(cell,point); });
      if (mode === 'start' || mode === 'checkpoint') {
        if (!shape.routes.has(key)) { flash('Choose a road cell for ' + (mode === 'start' ? 'Start.' : 'a checkpoint.'),true); return; }
        if (mode === 'start' && checkpoint || mode === 'checkpoint' && sameCell(draft.start,point)) {
          flash('Start and checkpoints need separate road cells.',true); return;
        }
        if (mode === 'start') update(Object.assign({},draft,{ start: point }));
        else update(Object.assign({},draft,{ checkpoints: checkpoint
          ? draft.checkpoints.filter(function(cell) { return !sameCell(cell,point); }) : draft.checkpoints.concat([point]) }));
        return;
      }
      if (mode === 'erase') {
        if (sameCell(draft.start,point)) update(Object.assign({},draft,{ start:null }));
        else if (checkpoint) update(Object.assign({},draft,{ checkpoints:draft.checkpoints.filter(function(cell) { return !sameCell(cell,point); }) }));
        else if (pointKeys.has(key)) changeRoad(Object.assign({},road,{ waypoints:road.waypoints.filter(function(cell) { return !sameCell(cell,point); }) }));
        return;
      }
      var last = road.waypoints.at(-1);
      if (sameCell(last,point)) return;
      if (last && last[0] !== point[0] && last[1] !== point[1]) { flash('Add the next point in the same row or column.',true); return; }
      changeRoad(Object.assign({},road,{ waypoints:road.waypoints.concat([point]) }));
    }
    function showIssue(check) {
      setMode(check.mode);
      if (check.road !== undefined) setActive(check.road);
      moveCursor(check.point || cursor,true);
      flash(check.text,true);
    }

    function closeSheet() { sheetRequest.current++; setSheet(''); setSheetError(''); setLoadingSheet(false); }
    function openSheet(value) {
      setSheet(value); setSheetError(''); setLoadingSheet(false);
      if (value === 'import') setRaw('');
      if (value === 'share') setVisibility(isPublic);
      if (value === 'open') { setChosen(''); loadRecords(); }
    }
    async function loadRecords() {
      var id = ++sheetRequest.current;
      setSheetError(''); setRecords(null);
      try {
        var response = await api('GET','/maps?view=picker');
        if (response.status !== 200) throw Error();
        if (sheetRequest.current === id) setRecords(response.json);
      } catch (_) { if (sheetRequest.current === id) setSheetError('Could not load the library. Try again.'); }
    }
    function replace(next, record, note, clean) {
      function commit() {
        closeSheet();
        setDraft(next); setUndo([]); setActive(0); setMode('path');
        setEditId(record?.id || null); setPublic(record?.isPublic || false);
        setSavedSignature(clean ? JSON.stringify([next,!!record?.isPublic]) : '');
        moveCursor(next.start || next.paths[0].waypoints[0] || [0,0],true);
        flash(note);
      }
      if (dirty) setReplacement({ text:'Replace this map and discard its unsaved changes?', action:commit });
      else commit();
    }
    async function openTemplate() {
      if (loadingSheet) return;
      var id = ++sheetRequest.current;
      setLoadingSheet(true); setSheetError('');
      try {
        var response = await fetch('/maps/tiny.json');
        if (!response.ok) throw Error();
        var template = parseMakerMap(await response.json());
        if (sheetRequest.current === id) replace(Object.assign({},template,{ name:'Acorn Patch template' }),null,'Template opened.');
      } catch (_) { if (sheetRequest.current === id) setSheetError('Could not open the template. Try again.'); }
      finally { if (sheetRequest.current === id) setLoadingSheet(false); }
    }
    async function openSaved() {
      if (!chosen || loadingSheet) return;
      var id = ++sheetRequest.current;
      setLoadingSheet(true); setSheetError('');
      try {
        var response = await api('GET','/maps/' + encodeURIComponent(chosen));
        if (response.status !== 200) throw Error();
        var record = response.json.map, owned = records.mine.some(function(item) { return item.id === record.id; });
        var loaded = parseMakerMap(record.json);
        if (sheetRequest.current !== id) return;
        loaded.id = owned ? record.id : loaded.id;
        loaded.name = (owned ? record.name : record.name + ' (copy)').slice(0,60);
        replace(loaded,owned ? record : null,'Opened ' + record.name + '.',owned);
      } catch (_) { if (sheetRequest.current === id) setSheetError('Could not open that map. Your draft is still available.'); }
      finally { if (sheetRequest.current === id) setLoadingSheet(false); }
    }
    function importJson() {
      setSheetError('');
      try {
        if (raw.length > 100000) throw Error('Choose JSON up to 100 KB.');
        replace(parseMakerMap(JSON.parse(raw)),null,'Imported map.');
      } catch(error) {
        setSheetError(error instanceof SyntaxError ? 'That file is not valid JSON.' : error.message);
      }
    }
    async function uploadFile(e) {
      var file = e.target.files?.[0];
      if (!file) return;
      var id = ++sheetRequest.current;
      try {
        if (file.size > 100000) throw Error();
        var text = await file.text();
        if (sheetRequest.current !== id) return;
        setRaw(text); setSheetError('');
      } catch (_) { if (sheetRequest.current === id) setSheetError('Choose a readable JSON file up to 100 KB.'); }
    }
    async function save() {
      if (!ready || busy.current) return;
      busy.current = true; setSaving(true); setFeedback(null);
      try {
        var response = await api(editId ? 'PATCH' : 'POST',editId ? '/maps/' + editId : '/maps',{ name:json.name,json:json,isPublic:isPublic });
        if (!response.json?.map || response.status >= 300) throw Error(response.json?.msg || 'Could not save the map. Try again.');
        var record = response.json.map, committed = Object.assign({},draft,{ id:record.id,name:record.name });
        setDraft(committed); setEditId(record.id); setSavedSignature(JSON.stringify([committed,isPublic]));
        flash('Saved ' + record.name + '.');
      } catch(error) { flash(error.message === 'Failed to fetch' ? 'Could not reach the library. Try again.' : error.message,true); }
      finally { setSaving(false); busy.current = false; }
    }
    async function deleteMap() {
      if (!editId || busy.current) return;
      busy.current = true; setSaving(true);
      try {
        var response = await api('DELETE','/maps/' + editId);
        if (response.status !== 200) throw Error();
        var next = blankDraft();
        closeSheet();setDraft(next);setEditId(null);setPublic(false);setActive(0);setUndo([]);
        setSavedSignature(JSON.stringify([next,false]));flash('Map deleted.');
      } catch (_) { setSheetError('Could not delete this map. Try again.'); }
      finally { busy.current = false; setSaving(false); }
    }
    function downloadJson() {
      var filename = (json.name || 'map').replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').toLowerCase() || 'map';
      var url = URL.createObjectURL(new Blob([JSON.stringify(json,null,2)],{type:'application/json'}));
      var link = document.createElement('a'); link.href=url; link.download=filename+'.json';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function() { URL.revokeObjectURL(url); },0);
    }

    var hint = mode === 'path' ? road.waypoints.length ? 'Add the next aligned point. Connect back to the loop to finish.'
      : 'Place the first point. Add a second point in the same row or column.'
      : mode === 'start' ? draft.start ? 'Choose another road cell to move Start.' : 'Pick the road cell where a lap begins.'
      : mode === 'checkpoint' ? 'Add or remove a checkpoint on the road.'
      : mode === 'erase' ? 'Choose a point on the current road, Start or a checkpoint.'
      : 'Drag the canvas to pan. Use arrow keys to move the view.';

    return html`<main class="setup mapmaker laptop-setup">
      <${ScreenHeader} title="Map Maker" onBack=${props.onBack} />
      <nav class="editor-toolbar editor-file-actions" aria-label="Map file">
        ${[['new','New map'],['open','Open map'],['import','Import JSON']].map(function(entry) {
          return html`<button key=${entry[0]} class="btn-ghost" disabled=${saving} onClick=${function() { openSheet(entry[0]); }}>${entry[1]}</button>`;
        })}
        <button class="btn-ghost" onClick=${downloadJson}>Download JSON</button>
        <button class="btn-ghost" disabled=${saving} onClick=${function() { openSheet('share'); }}>Share</button>
      </nav>
      <div class="editor-layout">
        <section class="editor-board" aria-label="Track editor">
          <div class="editor-toolbar" role="group" aria-label="Map tools">
            ${EDITOR_TOOLS.map(function(tool) {
              return html`<button class="btn-ghost" key=${tool[0]} aria-pressed=${mode === tool[0]} disabled=${saving}
                onClick=${function() { setMode(tool[0]); setFeedback(null); }}>${tool[1]}</button>`;
            })}
            <button class="btn-ghost" onClick=${undoLast} disabled=${saving || !undo.length}>Undo</button>
            <button class="btn-ghost" onClick=${function() { openSheet('jump'); }}>Go to cell</button>
          </div>
          <div class="editor-caption" id="editor-hint"><span>${hint}</span><output>${cellLabel(cursor)}</output></div>
          <div class=${'mm-grid-wrap' + (mode === 'pan' ? ' is-panning' : '')} ref=${board}
            onPointerDown=${pointerStart} onPointerMove=${pointerMove} onPointerUp=${function() { drag.current=null; }}
            onPointerCancel=${function() { drag.current=null; }}>
            <div class="mm-grid" role="group" aria-label="Garden grid" aria-describedby="editor-hint"
              style=${{ gridTemplateColumns: 'repeat(' + EDITOR_SPAN[0] + ', var(--editor-cell))' }} onKeyDown=${gridKey}>
              ${grids(origin[1],1).map(function(y) { return grids(origin[0],0).map(function(x) {
                var point = [x,y], key = keyXY(x,y), route = shape.routes.get(key);
                var start = sameCell(point,draft.start), cp = draft.checkpoints.some(function(cell) { return sameCell(point,cell); });
                var arrows = route ? Array.from(route.outgoing).map(function(target) {
                  var t = shape.routes.get(target)?.point;
                  return !t ? '' : t[0] !== x ? t[0] > x ? '→' : '←' : t[1] > y ? '↓' : '↑';
                }).join('') : '';
                var cls = ['mm-cell',route ? 'mm-road' : plots.has(key) ? 'mm-plot' : x === 0 || y === 0 ? 'mm-axis' : '',
                  pointKeys.has(key) ? 'mm-wp' : '',start ? 'mm-start' : cp ? 'mm-cp' : ''].join(' ');
                return html`<button key=${key} type="button" class=${cls} data-cell=${key} tabIndex=${sameCell(cursor,point) ? 0 : -1}
                  aria-label=${'Cell ' + cellLabel(point) + (start ? ' · Start' : cp ? ' · Checkpoint' : route ? ' · Road ' + arrows : ' · Empty')}
                  onClick=${function() { onCell(point); }}>${start?'S':cp?'C':arrows.length===1?arrows:''}
                  ${arrows.length > 1 ? html`<small class="mm-branch" title="Fork">${arrows}</small>` : null}
                </button>`;
              }); })}
            </div>
          </div>
          ${feedback ? html`<p class=${'editor-feedback ' + (feedback.error ? 'note error' : 'field-note')}
            role=${feedback.error ? 'alert' : 'status'}>${feedback.text}</p>` : null}
        </section>

        <aside class="editor-controls setup-decision" aria-label="Map settings and checks">
          <label class="field"><span class="field-label">Name</span>
            <input class="txt" value=${draft.name} maxlength="60" disabled=${saving} onInput=${function(e) { setDraft(Object.assign({},draft,{ name:e.target.value })); }} />
          </label>
          <div class="editor-toolbar">
            <span class="field-note" role="status">${dirty ? 'Unsaved changes' : editId ? 'Saved' : 'Blank draft'}</span>
            <span class="field-note">${isPublic ? 'Community map' : 'Private map'}</span>
            <button class="btn-ghost" onClick=${function() { openSheet('details'); }}>Map details</button>
          </div>
          <label class="field"><span class="field-label">Current road</span>
            <select class="txt" value=${active} disabled=${saving} onChange=${function(e) { setActive(Number(e.target.value)); setMode('path'); }}>
              ${draft.paths.map(function(path,i) { return html`<option key=${i} value=${i}>Road ${i+1} · ${path.waypoints.length} points</option>`; })}
            </select>
          </label>
          <div class="editor-toolbar">
            <button class="btn-ghost" disabled=${saving} onClick=${function() {
              update(Object.assign({},draft,{ paths:draft.paths.concat([emptyRoad()]) }),draft.paths.length); setMode('path');
            }}>New road</button>
            <button class="btn-ghost" disabled=${saving || !road.waypoints.length && draft.paths.length===1} onClick=${function() {
              var paths=draft.paths.filter(function(_,i) { return i!==active; });
              update(Object.assign({},draft,{ paths:paths.length?paths:[emptyRoad()] }),Math.max(0,active-1));
            }}>Remove road</button>
          </div>
          <label class="cfg-toggle"><input type="checkbox" disabled=${saving} checked=${road.closed}
            onChange=${function(e) { changeRoad(Object.assign({},road,{ closed:e.target.checked })); }} /> Loop back to first point</label>
          <section class="editor-checks" aria-labelledby="map-checks">
            <h2 id="map-checks">Map checks</h2>
            <ul>${checks.map(function(check) {
              return html`<li key=${check.title}><span>${check.title} · ${check.text ? 'Check' : 'Ready'}</span>
                ${check.text ? html`<button class="btn-ghost" aria-label=${'Locate ' + check.title + ' issue'} onClick=${function() { showIssue(check); }}>Locate</button>` : null}
              </li>`;
            })}</ul>
            <p class="field-note" id="editor-validation" role="status">${ready ? 'Ready to play'
              : checks.find(function(c) { return c.text; })?.text || validation?.error || 'Enter a name before saving.'}</p>
          </section>
          <${SetupActions}>
            <button class="btn-primary" disabled=${saving || !ready} aria-describedby="editor-validation" onClick=${save}>
              ${saving ? 'Saving…' : editId ? 'Save map' : 'Save new map'}</button>
            <button class="btn-ghost" disabled=${saving || !ready} aria-describedby="editor-validation"
              onClick=${function() { props.onTestPlay(json); }}>Test play</button>
          <//>
        </aside>
      </div>

      ${sheet === 'new' ? html`<${SetupSheet} title="New map" onClose=${closeSheet}>
        <div class="editor-toolbar">
          <button class="btn-ghost" disabled=${loadingSheet} onClick=${function() { replace(blankDraft(),null,'Blank grid opened.',true); }}>Blank grid</button>
          <button class="btn-primary" disabled=${loadingSheet} onClick=${openTemplate}>Use Acorn Patch template</button>
        </div>
        <p class="field-note">The template includes a split road, Start and checkpoints.</p>
        ${loadingSheet ? html`<p role="status">Loading template…</p>` : null}
        ${sheetError ? html`<p role="alert" class="note error">${sheetError}</p>` : null}
      <//>` : null}

      ${sheet === 'open' ? html`<${SetupSheet} title="Map library" onClose=${closeSheet}
        onApply=${openSaved} applyDisabled=${!chosen || loadingSheet}>
        ${sheetError ? html`<p role="alert" class="note error">${sheetError}</p><button class="btn-ghost" onClick=${loadRecords}>Retry library</button>` : null}
        ${records ? records.mine.length || records.public.length ? html`<label class="field"><span class="field-label">Open saved map</span>
          <select class="txt" value=${chosen} onChange=${function(e) { setChosen(e.target.value); }}>
            <option value="">Choose a saved map</option>
            <optgroup label="My maps">${records.mine.map(function(m) { return html`<option key=${m.id} value=${m.id}>${m.name}</option>`; })}</optgroup>
            <optgroup label="Community">${records.public.filter(function(m) { return !records.mine.some(function(own) { return own.id===m.id; }); })
              .map(function(m) { return html`<option key=${m.id} value=${m.id}>${m.name} · ${m.ownerName || 'Community'}</option>`; })}</optgroup>
          </select>
        </label>` : html`<p>No saved maps yet.</p>` : !sheetError ? html`<p role="status">Loading maps…</p>` : null}
        ${loadingSheet ? html`<p role="status">Opening map…</p>` : null}
      <//>` : null}

      ${sheet === 'import' ? html`<${SetupSheet} title="Import JSON" onClose=${closeSheet} onApply=${importJson} applyDisabled=${!raw.trim()}>
        <label class="field"><span class="field-label">Map JSON file</span><input type="file" accept=".json,application/json" onChange=${uploadFile} /></label>
        <label class="field"><span class="field-label">Map JSON</span><textarea class="txt mm-json" rows="7" spellcheck="false" value=${raw}
          onInput=${function(e) { setRaw(e.target.value); setSheetError(''); }}></textarea></label>
        ${sheetError ? html`<p role="alert" class="note error">${sheetError}</p>` : null}
      <//>` : null}

      ${sheet === 'share' ? html`<${SetupSheet} title="Share map" onClose=${closeSheet}
        onApply=${function() { setPublic(visibility); closeSheet(); flash('Visibility changed in this draft. Save to publish it.'); }}>
        <fieldset class="editor-share"><legend>Visibility after saving</legend>
          <label class="pick-option"><input type="radio" name="map-visibility" checked=${!visibility} onChange=${function() { setVisibility(false); }} /> Private</label>
          <label class="pick-option"><input type="radio" name="map-visibility" checked=${visibility} onChange=${function() { setVisibility(true); }} /> Community</label>
        </fieldset>
        <p class="field-note">${visibility ? 'Other players can find this map under Community, use it in an Online lobby and open a copy in Map Maker.'
          : 'This map stays in My maps. You can still select it as the host of an Online room.'}</p>
      <//>` : null}

      ${sheet === 'details' ? html`<${SetupSheet} title="Map details" onClose=${closeSheet}>
        <label class="field"><span class="field-label">Description (optional)</span><textarea class="txt" rows="2" maxlength="120" value=${draft.blurb}
          onInput=${function(e) { setDraft(Object.assign({},draft,{ blurb:e.target.value })); }}></textarea></label>
        <label class="cfg-toggle"><input type="checkbox" checked=${draft.requireCheckpoints}
          onChange=${function(e) { setDraft(Object.assign({},draft,{ requireCheckpoints:e.target.checked })); }} /> Require every checkpoint to complete a lap</label>
        ${editId ? html`<button class="btn-ghost danger" disabled=${saving} onClick=${function() {
          setReplacement({ text:'Delete this saved map from your library?', action:deleteMap, yes:'Delete map' });
        }}>Delete map</button>` : null}
        ${sheetError ? html`<p role="alert" class="note error">${sheetError}</p>` : null}
      <//>` : null}

      ${sheet === 'jump' ? html`<${SetupSheet} title="Go to cell" onClose=${closeSheet}>
        <form class="editor-jump" onSubmit=${function(e) {
          e.preventDefault();
          closeSheet();
          requestAnimationFrame(function() { moveCursor(jump.map(Number),true); });
        }}>
          ${['X','Y'].map(function(axis,i) { return html`<label class="field" key=${axis}>${axis}<input class="txt" type="number" required
            min="-100000" max="100000" value=${jump[i]} onInput=${function(e) { setJump(jump.map(function(old,j) { return i===j ? e.target.value : old; })); }} /></label>`; })}
          <button class="btn-primary" type="submit">Move view</button>
        </form>
      <//>` : null}

      ${replacement ? html`<${ConfirmDialog} confirm=${{ icon:'❓',text:replacement.text,yes:replacement.yes || 'Discard changes',no:'Keep editing' }}
        onYes=${function() { var action=replacement.action; setReplacement(null); action(); }}
        onCancel=${function() { setReplacement(null); }} />` : null}
    </main>`;
  }

  // Spectator flow (§15.2): own connection, but no seat — enter a code, then render the shared
  // Game view read-only from the server's broadcasts. No session is saved (viewers don't resume).
  function SpectateGame(props) {
    var netRef = useRef(null);
    var [conn, setConn] = useState('connecting');
    var [code, setCode] = useState(props.code || '');
    var [room, setRoom] = useState(null);
    var [game, setGame] = useState(null);
    var [error, setError] = useState('');
    var watching = useRef(props.autoWatch && props.code?.length === 5 ? props.code : '');
    var errors = {
      no_such_room: 'No room matches that code. Check it and try again.',
      not_watchable: 'This game has not started or has already finished. Ask the host before trying again.',
      spectate_disabled: 'The host has turned off watching for this room.',
      room_closed: 'This room has closed. Enter another room code.'
    };

    useEffect(function() {
      var net = new window.GGNet();
      netRef.current = net;
      var leaving = false, timer = null;
      function reconnect() {
        if (leaving || timer !== null) return;
        setConn('offline');
        timer = setTimeout(function() { timer = null; connect(); }, 1200);
      }
      function connect() { net.connect().catch(reconnect); }
      var off = net.on(function(msg) {
        if (msg.t === '_open') {
          setConn(watching.current ? 'syncing' : 'online');
          if (watching.current) net.spectate({ code: watching.current });
        } else if (msg.t === '_closed') reconnect();
        else if (msg.t === 'room') {
          setRoom(msg);
          setError('');
          props.onCode?.(watching.current, false);
        } else if (msg.t === 'state' || msg.t === 'step') {
          setGame(function(previous) { return roomGame(previous, msg.game, msg.seq); });
          setConn('online');
        } else if (msg.t === 'error') {
          watching.current = '';
          setError(msg.code === 'not_watchable' && msg.phase === 'lobby' ? 'This room is still in its lobby. Try again after the host starts.'
            : msg.code === 'not_watchable' && msg.phase === 'ended' ? 'This match has already finished. Enter another room code.'
            : errors[msg.code] || 'Could not open this game. Check the code and try again.');
          setRoom(null);
          setGame(null);
          setConn('online');
        }
      });
      connect();
      return function() { leaving = true; clearTimeout(timer); off(); net.close(); };
    }, []);

    function watch(e) {
      e.preventDefault();
      if (conn !== 'online' || code.length !== 5 || watching.current) return;
      setError('');
      watching.current = code;
      setConn('syncing');
      netRef.current.spectate({ code: code });
    }
    function stop() {
      if (watching.current) netRef.current?.unspectate();
      props.onQuit();
    }

    if (room && game) {
      return html`<${Game} net=${netRef.current} connection=${conn} room=${room} game=${hydrateAvatars(game, room)}
        youPlayerId=${null} spectator=${true} spectators=${room.spectators} roomCode=${room.code} onQuit=${stop} />`;
    }
    return html`<main class="setup laptop-setup spectate-setup">
      <${ScreenHeader} title="Watch a game" onBack=${stop} />
      <form class="setup-decision setup-join" onSubmit=${watch} aria-busy=${conn === 'syncing'}>
        <div class="setup-settings-line"><strong>Spectator access</strong><${ConnectionStatus} conn=${conn} /></div>
        <${RoomCodeField} code=${code} disabled=${conn === 'syncing'} error=${error ? 'watch-error' : null}
          onChange=${function(value) { setCode(value); setError(''); props.onCode?.(value, false); }} />
        <p class="field-note">Watch a match in progress. You won’t take a seat or control a player.</p>
        ${error ? html`<p class="note error" id="watch-error" role="alert">${error}</p>` : null}
        <button class="btn-primary setup-submit" type="submit" disabled=${conn !== 'online' || code.length !== 5}>${conn === 'syncing' ? 'Opening game…' : 'Watch'}</button>
      </form>
    </main>`;
  }

  // The catalogue and running games use the same resolved Campaign rules.
  function CampaignStars(props) {
    var d = window.GGCampaignProgress.display(props.solo || 0, props.coop || 0);
    return html`<span class="campaign-stars" role="img" aria-label=${d.blue + ' Solo blue stars, ' + d.gold + ' Co-op gold stars, ' + d.empty + ' Not earned'}>
      ${d.slots.map(function (kind, i) { var label = kind === 'blue' ? 'Solo' : kind === 'gold' ? 'Co-op' : 'Not earned'; return html`<span key=${i} class=${'campaign-star ' + kind} title=${'Star ' + (i + 1) + ': ' + label} aria-hidden="true">${kind === 'blue' ? '★' : kind === 'gold' ? '✦' : '☆'}</span>`; })}
    </span>`;
  }

  function CampaignLobby(props) {
    var room = props.room, c = room.campaign, net = props.net;
    var isHost = room.youSlot === room.hostSlot, mine = room.seats[room.youSlot];
    var humans = room.seats.filter(function(s) { return s.kind === 'human'; });
    var host = room.seats[room.hostSlot];
    var connected = props.conn === 'online';
    var [copyNote, setCopyNote] = useState('');
    var [showInvite, setShowInvite] = useState(false);
    var [showRules, setShowRules] = useState(false);
    var [draft, setDraft] = useState(null);
    var [pending, setPending] = useState(null);
    var [slow, setSlow] = useState(false);
    var [mutationError, setMutationError] = useState('');
    var [roomChange, setRoomChange] = useState('');
    var pendingRef = useRef(null), serial = useRef(0), stageHeading = useRef(null);
    var lastRoom = useRef({ revision: c.revision, host: host?.name });
    var inviteField = useRef(null);
    var link = location.origin + location.pathname + '?campaign=' + room.code;

    function clearPending() {
      pendingRef.current = null;
      setPending(null);
      setSlow(false);
    }

    function sendChange(kind, fields) {
      if (pendingRef.current || !connected || net.status !== 'open') return;
      var action = { kind: kind, requestId: ++serial.current, revision: c.revision };
      pendingRef.current = action;
      props.onRequest();
      setMutationError('');
      window.GGNet.mark('click', { type: kind });
      setPending(action);
      action.traceId = net.campaignLobby(kind, Object.assign({ requestId: action.requestId, revision: action.revision }, fields));
    }

    useEffect(function() {
      return net.on(function(message) {
        if (message.t !== 'campaign_lobby_ack') return;
        if (message.operation === 'campaign_lobby_preview') {
          setDraft(function(current) {
            if (!current || message.requestId !== current.requestId) return current;
            if (message.code) return Object.assign({}, current, { requestId: null, error: message.message });
            return Object.assign({}, current, { requestId: null, preview: message.preview, challengeIds: message.preview.selectedChallengeIds });
          });
          return;
        }
        var request = pendingRef.current;
        if (!request || message.requestId !== request.requestId || message.operation !== request.kind) return;
        if (message.code) setMutationError(message.message);
        window.GGNet.mark('lobby.ack', { type: message.operation, revision: message.revision, seq: message.seq, traceId: message.traceId });
        clearPending();
      });
    }, [net]);

    React.useLayoutEffect(function() {
      if (!pending) return;
      window.GGNet.mark('pending.commit', { type: pending.kind, traceId: pending.traceId, revision: pending.revision });
      var timer = setTimeout(function() { setSlow(true); }, 4000);
      return function() { clearTimeout(timer); };
    }, [pending]);

    useEffect(function() {
      if (connected) return;
      clearPending();
      setDraft(function(current) {
        return current?.requestId ? Object.assign({}, current, { requestId: null, error: 'Connection lost. Retry loading this stage when you reconnect.' }) : current;
      });
    }, [connected]);

    useEffect(function() {
      var previous = lastRoom.current;
      var notices = [];
      if (previous.host !== host?.name && host) notices.push(host.name + ' is now the host.');
      if (previous.revision !== c.revision) {
        var reason = { stage: 'The host changed the stage.', challenges: 'The host changed the challenges.',
          order: 'The host changed the player order.', joined: 'A player joined.', left: 'A player left.' }[c.change];
        if (reason) notices.push(reason + ' Ready was cleared.');
      }
      if (notices.length) setRoomChange(notices.join(' '));
      lastRoom.current = { revision: c.revision, host: host?.name };
    }, [c.revision, host?.name]);

    var disconnected = humans.filter(function(s) { return !s.connected; }).map(function(s) { return s.name; });
    var waiting = humans.filter(function(s) { return s.connected && !s.ready; }).map(function(s) { return s.name; });
    var conditions = [];
    if (humans.length < 2) conditions.push('Invite one or two friends to start.');
    if (c.hostStatus === 'checking') conditions.push('Checking ' + (host?.name || 'the host') + '’s stage access…');
    else if (c.hostStatus === 'error') conditions.push('Could not check the host’s access. Reconnect or choose another stage.');
    else if (!c.hostQualified) conditions.push((host?.name || 'The host') + ' needs the prerequisite stars. The host can choose an earlier stage.');
    if (disconnected.length) conditions.push('Waiting for ' + disconnected.join(', ') + ' to reconnect.');
    if (waiting.length) conditions.push('Waiting for ' + waiting.join(', ') + ' to Ready.');
    var pendingText = pending && ({
      campaign_config: 'Updating rules…', campaign_start: 'Starting stage…',
      campaign_ready: 'Updating Ready…', campaign_reorder: 'Updating player order…'
    })[pending.kind];
    var editable = isHost && connected && !pending;
    var staleDraft = draft && (draft.revision !== c.revision || !isHost);
    var draftNeedsReview = draft?.preview && (draft.preview.lockedStages.length || draft.preview.bossAvailable === false);
    var canApply = editable && draft?.preview && !staleDraft && !draftNeedsReview &&
      (draft.stageId !== c.stageId || draft.challengeIds.slice().sort().join(',') !== c.challengeIds.slice().sort().join(','));

    function editCurrentStage() {
      setDraft({ stageId: c.stageId, revision: c.revision, challengeIds: c.challengeIds.slice(),
        preview: { stageName: c.stageName, mapName: c.mapName, laps: room.targetLaps,
          lockedStages: c.hostStatus === 'locked' ? (c.prerequisiteNames || c.prerequisites) : [],
          challengeOptions: c.challengeOptions } });
    }

    function previewStage(stageId) {
      if (!editable || net.status !== 'open') return;
      var requestId = ++serial.current;
      setDraft({ stageId: stageId, revision: c.revision, requestId: requestId });
      net.campaignLobby('campaign_lobby_preview', { stageId: stageId, revision: c.revision, requestId: requestId });
    }

    function applyGroup() {
      if (!canApply) return;
      sendChange('campaign_config', { stageId: draft.stageId, challengeIds: draft.challengeIds });
      setDraft(null);
    }

    function showInviteAddress() {
      setShowInvite(true);
      setCopyNote('Select the invite link to copy it.');
    }

    useEffect(function() {
      if (showInvite) inviteField.current?.focus({ preventScroll: true });
    }, [showInvite]);

    return html`<main class="setup campaign-lobby laptop-setup">
      <${ScreenHeader} title="Campaign group" back="Back to stages" onBack=${props.onLeave} />
      <div class="laptop-grid">
        <section class="setup-decision lobby-roster" aria-label="Seats and invitation">
          <div class="campaign-invite">
            <span>Room code</span><${CopyCode} code=${room.code} />
            <button class="btn-ghost" onClick=${function() {
              if (!navigator.clipboard?.writeText) { showInviteAddress(); return; }
              navigator.clipboard.writeText(link).then(function() { setCopyNote('Invite link copied.'); }).catch(showInviteAddress);
            }}>Copy invite link</button>
            <button class="btn-ghost" onClick=${function() { setShowInvite(true); }}>Show invite address</button>
          </div>
          ${copyNote ? html`<p class="field-note" role="status">${copyNote}</p>` : null}
          <section class="campaign-group" aria-label="Campaign players">
            ${room.seats.filter(function(s) { return s.kind !== 'open'; }).map(function(s) {
              var index = humans.indexOf(s);
              function move(offset) {
                sendChange('campaign_reorder', { fromSlot: s.slot, toSlot: humans[index + offset].slot });
              }
              return html`<div class="campaign-member" key=${s.slot}>
                <span class="avatar-badge">${avatarInner(s.avatar,s)}</span>
                <span><strong>${s.name}</strong><small>${s.kind === 'ai' ? 'Fixed boss' : !s.connected ? 'Disconnected' : s.ready ? 'Ready' : 'Not ready'}${s.slot === room.hostSlot ? ' · Host' : ''}${s.slot === room.youSlot ? ' · You' : ''}</small></span>
                ${isHost && s.kind === 'human' ? html`<span class="campaign-order">
                  <button class="btn-ghost" aria-label=${'Move '+s.name+' earlier'} disabled=${index === 0 || !editable} onClick=${function() { move(-1); }}>↑</button>
                  <button class="btn-ghost" aria-label=${'Move '+s.name+' later'} disabled=${index === humans.length - 1 || !editable} onClick=${function() { move(1); }}>↓</button>
                </span>` : null}
              </div>`;
            })}
            ${humans.length < 3 ? html`<p class="field-note">${3 - humans.length} open ${humans.length === 2 ? 'seat' : 'seats'} for friends</p>` : null}
          </section>
        </section>
        <section class="setup-decision" aria-label="Stage and ready">
          <div>
            <h2 ref=${stageHeading} tabIndex="-1">${c.stageName}</h2>
            <p class="field-note">${c.mapName} · ${room.targetLaps} laps</p>
          </div>
          <div class="group-current-challenges">
            <h3>${c.challengeIds.length}/4 challenges</h3>
            ${c.challenges.length ? html`<ul>${c.challenges.map(function(ch) { return html`<li key=${ch.id}>${ch.title}</li>`; })}</ul>`
              : html`<p class="field-note">No challenges selected.</p>`}
            <p class="campaign-reward">${c.challengeIds.length + 1} gold ${c.challengeIds.length ? 'stars' : 'star'} on a team win</p>
          </div>
          <div class="setup-settings-line">
            ${isHost ? html`<button class="btn-ghost" disabled=${!editable} onClick=${editCurrentStage}>Edit stage and challenges</button>` : null}
            <button class="btn-ghost" onClick=${function() { setShowRules(true); }}>Stage rules</button>
          </div>
          <div class="setup-ready">
            ${roomChange ? html`<p class="field-note campaign-group-change" role="status">${roomChange}</p>` : null}
            ${mutationError || props.error ? html`<p class="note error" role="alert">${mutationError || props.error}</p>` : null}
            <${SetupActions} status=${!connected ? 'Reconnecting…' : pendingText ? pendingText + (slow ? ' Still waiting for the server.' : '') : conditions.join(' ') || (!isHost ? 'Waiting for the host to Start.' : '')}>
              <button class=${isHost ? 'btn-ghost' : 'btn-primary'} disabled=${!connected || !!pending} aria-pressed=${!!mine?.ready}
                onClick=${function() { sendChange('campaign_ready', { ready: !mine.ready }); }}>${mine?.ready ? 'Not ready' : 'Ready'}</button>
              ${isHost ? html`<button class="btn-primary" disabled=${!connected || conditions.length > 0 || !!pending}
                onClick=${function() { sendChange('campaign_start'); }}>${pending?.kind === 'campaign_start' ? 'Starting stage…' : 'Start stage'}</button>` : null}
            <//>
          </div>
        </section>
      </div>
      ${showInvite ? html`<${SetupSheet} title="Invite address" onClose=${function() { setShowInvite(false); }}>
        <label class="field"><span class="field-label">Invite link</span>
          <input class="txt" ref=${inviteField} readOnly value=${link} onFocus=${function(e) { e.target.select(); }} />
        </label>
      <//>` : null}
      ${showRules ? html`<${SetupSheet} title="Stage rules" onClose=${function() { setShowRules(false); }}>
        <p>${c.stageName} · ${c.mapName} · ${room.targetLaps} laps</p>
        ${c.challenges.length ? html`<dl class="setup-rule-list">${c.challenges.map(function(ch) {
          return html`<div key=${ch.id}><dt>${ch.title}</dt><dd>${ch.description}</dd></div>`;
        })}</dl>` : html`<p>No challenges selected.</p>`}
        <p>Anyone in the group can win for the team. Disconnecting during play petrifies your token. Your plants keep working.</p>
        <p>Changing stage, challenges or player order clears Ready.</p>
      <//>` : null}
      ${draft ? html`<${SetupSheet} title="Stage and challenges" applyDisabled=${!canApply}
        onClose=${function() { setDraft(null); }} onApply=${applyGroup}
        restoreFocus=${function() { stageHeading.current?.focus({ preventScroll: true }); }}>
        <label class="field"><span class="field-label">Stage</span>
          <select class="txt" value=${draft.stageId} disabled=${!editable || staleDraft} onChange=${function(e) { previewStage(e.target.value); }}>
            ${c.stageOptions.map(function(stage) { return html`<option key=${stage.id} value=${stage.id}>${stage.name}</option>`; })}
          </select>
        </label>
        ${draft.requestId ? html`<p role="status">Loading stage rules…</p>` : null}
        ${draft.error ? html`<p class="note error" role="alert">${draft.error}</p>
          <button class="btn-ghost" disabled=${!editable || staleDraft} onClick=${function() { previewStage(draft.stageId); }}>Retry loading stage</button>` : null}
        ${draft.preview ? html`<p class="field-note">${draft.preview.mapName} · ${draft.preview.laps} laps</p>
          ${draft.preview.lockedStages.length ? html`<p class="note warn">Requires prerequisite stars in ${draft.preview.lockedStages.join(', ')}.</p>` : null}
          ${draft.preview.bossAvailable === false ? html`<p class="note warn">This boss is unavailable.</p>` : null}
          <fieldset class="campaign-challenges"><legend>${draft.challengeIds.length}/4 challenges</legend>
            ${draft.preview.challengeOptions.map(function(ch) {
              return html`<label class="campaign-challenge" key=${ch.id}>
                <input type="checkbox" checked=${draft.challengeIds.includes(ch.id)} disabled=${!editable || staleDraft || draftNeedsReview}
                  onChange=${function(e) {
                    var ids = draft.challengeIds.filter(function(id) { return id !== ch.id; });
                    if (e.target.checked) ids.push(ch.id);
                    setDraft(Object.assign({}, draft, { challengeIds: ids }));
                  }} />
                <span><strong>${ch.title}</strong><small>${ch.description}</small></span>
              </label>`;
            })}
          </fieldset>` : null}
        <p class="field-note" role="status">${!isHost ? 'Only the new host can make changes.'
          : staleDraft ? 'The group changed while you were editing.' : !connected ? 'Wait for the group to reconnect.' : 'Applying changes clears Ready for everyone.'}</p>
        ${staleDraft && editable ? html`<button class="btn-ghost" onClick=${editCurrentStage}>Review current rules</button>` : null}
      <//>` : null}
    </main>`;
  }

  function prepareCampaignConnection() {
    var auth = loadAuth();
    if (!auth?.accessToken) return null;
    var net = new window.GGNet();
    var warm = { net: net, authenticated: false, token: auth.accessToken, taken: false };
    var off = net.on(function (msg) {
      if (msg.t === '_open') net.send({ t: 'auth', token: warm.token });
      if (msg.t === 'authed') warm.authenticated = true;
      if (msg.t === 'error' || msg.t === '_closed') warm.failed = true;
    });
    warm.take = function () { warm.taken = true; off(); return warm; };
    warm.dispose = function () { if (!warm.taken) { off(); net.close(); } };
    warm.discard = function () { off(); net.close(); };
    net.connect().catch(function () { warm.failed = true; });
    return warm;
  }

  // Reuse one validated public catalogue per page session, keyed by the
  // advertised identity. Account progress is fetched separately per visit.
  var publicCampaign = null;
  async function loadPublicCampaign() {
    var cached = publicCampaign;
    var headers = cached?.etag ? { 'If-None-Match': cached.etag } : {};
    var response = await fetch('/campaign/catalog', { headers: headers });
    if (response.status === 304 && cached) return cached.value;
    var value = await Campaign.load({ fetch: function () { return response; } });
    publicCampaign = { etag: response.headers.get('ETag'), value: value };
    return value;
  }

  function CampaignBossPortrait(props) {
    var boss = props.boss;
    var [missing, setMissing] = useState(false);
    var custom = Profiles.get(boss.profileId);
    var fallback = Appearance.botAvatar(D.AI_LEVELS.indexOf(boss.aiLevel));
    return html`<span class="avatar-badge campaign-boss-portrait" aria-hidden="true">
      ${custom?.id === 'eris' && !missing
        ? html`<img class="av-img" src=${custom.portrait} width="40" height="40" alt=""
            draggable="false" decoding="async" onError=${function() { setMissing(true); }} />`
        : avatarInner(fallback)}
    </span>`;
  }

  function campaignModifierSummary(modifier) {
    var value = modifier.value;
    switch (modifier.type) {
      case 'startingGold': return 'Starting sun ' + (modifier.operation === 'multiply' ? '×' : value > 0 ? '+' : '') + value;
      case 'diceStepsOffset': return (value > 0 ? '+' : '') + value + (Math.abs(value) === 1 ? ' tile' : ' tiles') + ' per dice move';
      case 'incomeMultiplier': return 'Passive and plant income ×' + value;
      case 'forbidShopUnlock': return 'Shop stays locked';
      case 'forbidPlants': return 'Cannot plant ' + modifier.plantIds.map(function(id) { return E.fortDef(id).name; }).join(', ');
      case 'initialEffect': return D.EFFECTS[modifier.effect].name + ' for ' + modifier.turns + ' turns';
      case 'initialItemCount': return E.itemDef(modifier.itemId).name + ' ×' + modifier.count + ' at start';
      case 'plantRechargeOverride': return E.fortDef(modifier.plantId).name + ' recharges in ' + modifier.turns + ' turns';
      case 'plantCostOverride': return E.fortDef(modifier.plantId).name + ' costs ' + modifier.cost + ' sun';
      case 'forbidItemUse': return 'Cannot use ' + modifier.itemIds.map(function(id) { return E.itemDef(id).name; }).join(', ');
      case 'startingCheckpoint': return 'Start at checkpoint ' + modifier.checkpointIndex;
      case 'initialMaxHpRatio': return 'Boss max HP ×' + value + ' at start';
    }
  }

  function CampaignCatalogue(props) {
    var [camp, setCamp] = useState({ value: publicCampaign?.value || null, status: 'loading' });
    var [progress, setProgress] = useState({ value: null, status: 'loading' });
    var [selection, setSelection] = useState(null);
    var [retry, setRetry] = useState(0);
    var [joinCode, setJoinCode] = useState(function() { return cleanCampaignCode(campaignInviteCode() || props.entry?.joinCode || props.code || ''); });
    var [receiptCheck, setReceiptCheck] = useState(null);
    var [showRules, setShowRules] = useState(false);
    var [run, setRun] = useState(function() {
      var code = campaignInviteCode();
      if (props.entry) return props.entry;
      if (code) return { joinCode: code };
      return props.resumeOnEntry && loadSession()?.mode === 'campaign' ? {} : null;
    });
    var warm = useRef(null), entryKey = useRef(0);
    var focusAfterLoad = useRef(null);
    var viewingCatalogue = !run;

    useEffect(function() {
      if (!viewingCatalogue) return;
      var candidate = prepareCampaignConnection();
      warm.current = candidate;
      return function() { candidate?.dispose(); };
    }, [viewingCatalogue]);

    useEffect(function() {
      if (!viewingCatalogue) return;
      var live = true;
      loadPublicCampaign().then(function(value) {
        if (live) setCamp({ value: value, status: 'ready' });
      }).catch(function() {
        if (live) setCamp(function(current) { return { value: current.value, status: 'error' }; });
      });
      api('GET', '/campaign/progress').then(function(response) {
        if (response.status !== 200 || !Array.isArray(response.json.progress)) throw Error('progress unavailable');
        if (live) setProgress({ value: response.json.progress, status: 'ready' });
      }).catch(function() {
        if (live) setProgress(function(current) { return { value: current.value, status: 'error' }; });
      });
      return function() { live = false; };
    }, [retry, viewingCatalogue]);

    useEffect(function() {
      if (run || camp.status !== 'ready' || progress.status !== 'ready' || !focusAfterLoad.current) return;
      var detail = document.querySelector('.campaign-stage-details');
      var target = focusAfterLoad.current === 'code' ? document.getElementById('campaign-room-code')
        : focusAfterLoad.current === 'challenge' && (detail?.querySelector('.campaign-challenge input:checked:not(:disabled)')
        || detail?.querySelector('.campaign-challenge input:not(:disabled)')) || detail?.querySelector('h2');
      if (target && (document.activeElement === document.body || detail?.contains(document.activeElement))) {
        target.focus({ preventScroll: true });
      }
      focusAfterLoad.current = null;
    }, [camp.status, progress.status, run]);

    useEffect(function() {
      if (!viewingCatalogue || !receiptCheck || receiptCheck.paused) return;
      var live = true, timer, reads = 0;
      function again() {
        if (!live) return;
        if (reads < 8) timer = setTimeout(check, 1500);
        else setReceiptCheck({ id: receiptCheck.id, paused: true });
      }
      function check() {
        reads++;
        api('GET', '/campaign/attempts/' + encodeURIComponent(receiptCheck.id)).then(function(response) {
          if (!live) return;
          if (response.status === 200 && response.json.attempt?.receipt) {
            setReceiptCheck(null);
            refresh();
          } else again();
        }).catch(again);
      }
      check();
      return function() { live = false; clearTimeout(timer); };
    }, [viewingCatalogue, receiptCheck]);

    function refresh() {
      setCamp(function(current) { return { value: current.value, status: 'loading' }; });
      setProgress(function(current) { return { value: current.value, status: 'loading' }; });
      setRetry(function(n) { return n + 1; });
    }

    function openRun(next) {
      var candidate = warm.current;
      if (candidate && !candidate.failed) {
        // Keep the pre-auth listener active until the OnlineGame effect starts.
        candidate.taken = true;
        next.warm = candidate;
      }
      setRun(next);
    }

    function backFromRun(campaign, change, pendingWin) {
      if (campaign?.stageId) setSelection({ stageId: campaign.stageId, challengeIds: campaign.challengeIds || [] });
      if (pendingWin && campaign?.attemptId) setReceiptCheck({ id: campaign.attemptId, paused: false });
      focusAfterLoad.current = !campaign && run?.joinCode ? 'code' : change ? 'challenge' : 'stage';
      setShowRules(false);
      refresh();
      setRun(null);
    }

    if (run) return html`<${OnlineGame} key=${run.key || 0} campaign=${run} warm=${run.warm} onQuit=${backFromRun}
      onRetry=${function() { setRun({ request: run.request, joinCode: run.joinCode, key: ++entryKey.current }); }}
      onRequireAuth=${function(next) { props.onRequireAuth({ request: next.request, joinCode: next.joinCode }); }} />`;

    var loaded = camp.value;
    var catalog = loaded?.catalog;
    var runtime = loaded?.runtime;
    var stages = catalog?.listStages() || [];
    var records = new Map((progress.value || []).map(function(record) { return [record.stageId, record]; }));
    function record(id) { return records.get(id) || window.GGCampaignProgress.empty(id); }
    function hasWin(id) {
      var saved = record(id);
      return Math.max(saved.soloBest, saved.coopBest) > 0;
    }
    function missingStages(entry) {
      return entry.prerequisites.filter(function(id) { return !hasWin(id); });
    }
    function hasBoss(entry) { return runtime.profiles.includes(entry.boss.profileId); }
    function canSelectStage(entry) {
      return hasBoss(entry) && (!entry.prerequisites.length || !!progress.value && !missingStages(entry).length);
    }

    var eligible = progress.value && (runtime?.solo || runtime?.coop) ? stages.filter(canSelectStage) : [];
    var nextStage = eligible.find(function(entry) { return !hasWin(entry.id); })
      || eligible.find(function(entry) { return record(entry.id).soloBest < 5; });
    var stage = stages.find(function(entry) { return entry.id === selection?.stageId && canSelectStage(entry); })
      || nextStage || eligible.at(-1) || stages.find(canSelectStage) || stages[0];
    var challengeIds = stage && stage.id === selection?.stageId ? stage.challenges.filter(function(challenge) {
      return selection.challengeIds.includes(challenge.id);
    }).map(function(challenge) { return challenge.id; }) : [];
    var resolved = stage && catalog.resolve(stage.id, challengeIds);
    var map = stage && catalog.maps[stage.mapId];
    var orderedStages = nextStage ? [nextStage].concat(stages.filter(function(entry) { return entry !== nextStage; })) : stages;
    var maxChallenges = catalog?.source.rules.maxChallenges;
    var maxStars = catalog?.source.rules.maxStars;
    var statusFailed = camp.status === 'error' || progress.status === 'error';
    var checking = camp.status === 'loading' || progress.status === 'loading';
    var missing = stage && progress.value ? missingStages(stage).map(function(id) { return catalog.getStage(id); }) : [];
    var campaignDisabled = camp.status === 'ready' && !runtime.solo && !runtime.coop;
    var supported = function(challenge) {
      return challenge.modifiers.every(function(modifier) { return runtime.modifiers[modifier.type] === true; });
    };
    var gateNotes = [];
    if (campaignDisabled) gateNotes.push('Campaign is temporarily disabled on this server. Your records and unlocked bots are preserved.');
    else if (stage && !checking && !statusFailed) {
      if (missing.length) gateNotes.push('To host this stage, earn at least one star in each prerequisite: ' + missing.map(function(entry) { return entry.name; }).join(', ') + '.');
      if (!hasBoss(stage)) gateNotes.push(bossLabel(stage.boss) + ' is unavailable on this server.');
      if (!resolved.selectedChallenges.every(supported)) gateNotes.push('Remove the unavailable challenges to start.');
    }
    var blocked = gateNotes.join(' ');
    var modeNotice = camp.status === 'ready' && !campaignDisabled && !blocked
      ? !runtime.solo ? 'Solo is unavailable.' : !runtime.coop ? 'Co-op is unavailable.' : '' : '';
    var canPlay = !!stage && !checking && !statusFailed && !blocked;
    var session = loadSession();
    var resumable = session?.mode === 'campaign' && session.code && session.token;
    var earned = stages.reduce(function(total, entry) {
      var saved = record(entry.id), earned = window.GGCampaignProgress.display(saved.soloBest, saved.coopBest);
      return total + earned.blue + earned.gold;
    }, 0);

    function selectStage(entry) {
      setSelection({ stageId: entry.id, challengeIds: entry.id === stage?.id ? challengeIds : [] });
    }
    function toggle(id, checked) {
      var ids = challengeIds.filter(function(value) { return value !== id; });
      if (checked) ids.push(id);
      setSelection({ stageId: stage.id, challengeIds: ids });
    }
    function play(mode) {
      if (!canPlay || !runtime[mode]) return;
      window.GGNet.mark('click', { type: 'create_campaign', mode: mode });
      openRun({ request: { stageId: stage.id, challengeIds: challengeIds.slice(), runType: mode } });
    }
    function join(e) {
      e.preventDefault();
      if (joinCode.length !== 5 || (camp.status === 'ready' && !runtime.coop)) return;
      window.GGNet.mark('click', { type: 'join_room' });
      openRun({ joinCode: joinCode });
    }

    function items(v){var names=Object.keys(v).filter(function(id){return v[id]>0;}).map(function(id){return E.itemDef(id).name+' ×'+v[id];});return names.length?names.join(', '):'None';}
    function notes(role){var a=resolved.actors[role],v=[];if(a.diceStepsOffset)v.push((a.diceStepsOffset>0?'+':'')+a.diceStepsOffset+' tile per dice move');if(a.incomeMultiplier!==1)v.push('Passive and plant income ×'+a.incomeMultiplier+', rounded down per upkeep');if(a.bans.shopUnlock)v.push('Shop unlock unavailable');if(a.bans.plants.length)v.push('Cannot plant: '+a.bans.plants.map(function(id){return E.fortDef(id).name;}).join(', '));if(a.bans.itemUse.length)v.push('Cannot use: '+a.bans.itemUse.map(function(id){return E.itemDef(id).name;}).join(', '));Object.keys(a.plantCostOverrides||{}).forEach(function(id){v.push(E.fortDef(id).name+' base planting price: '+a.plantCostOverrides[id]+' sun');});Object.keys(a.plantRechargeOverrides).forEach(function(id){v.push(E.fortDef(id).name+' planting recharge: '+a.plantRechargeOverrides[id]+' own turns');});a.initialEffects.forEach(function(e){v.push(D.EFFECTS[e.effect].name+': '+e.turns+' own turns from the start');});var cp=map.checkpoints.indexOf(a.startingPosition.tileId);if(cp>=0)v.push('Starts at checkpoint '+(cp+1)+' with '+Object.keys(a.startingPosition.cpVisited).length+'/'+map.checkpoints.length+' checkpoints visited');return v;}
    return html`<main class="setup campaign-catalogue laptop-setup">
      <${ScreenHeader} title="Campaign" autoFocus=${!focusAfterLoad.current} onBack=${props.onBack} />
      <div class="campaign-entry-bar">
        ${resumable ? html`<button class="btn-primary" onClick=${function() { openRun({}); }}>Resume stage${session.stageName ? ' · ' + session.stageName : ''}</button>` : null}
        <form class="campaign-join" aria-label="Join a friend's group" aria-describedby="campaign-join-note" onSubmit=${join}>
          <label>Join by code<input id="campaign-room-code" class="txt code-input" aria-label="Campaign room code" value=${joinCode}
            maxLength=${5} placeholder="ABCDE" autocapitalize="characters" autocomplete="off"
            onInput=${function(e) { setJoinCode(cleanCampaignCode(e.target.value)); }}
            onPaste=${function(e) {
              var text = e.clipboardData?.getData('text/plain');
              if (!text) return;
              e.preventDefault();
              var input = e.target;
              setJoinCode(cleanCampaignCode(input.value.slice(0, input.selectionStart) + text + input.value.slice(input.selectionEnd)));
            }} /></label>
          <button class="btn-ghost" type="submit" disabled=${joinCode.length !== 5 || (camp.status === 'ready' && !runtime.coop)}>Join group</button>
        </form>
        <p class="field-note" id="campaign-join-note">An invite lets you play the host’s stage at any progress.</p>
      </div>
      ${checking || statusFailed ? html`<div class="campaign-load-status">
        ${checking ? html`<p role="status" class="field-note">${camp.status === 'loading' ? 'Loading Campaign stages…' : 'Checking your Campaign progress…'}</p>` : null}
        ${statusFailed ? html`<p role="alert" class="note error">
          ${camp.status === 'error' ? 'Could not load campaign stages.' : ''} ${progress.status === 'error' ? 'Could not load your Campaign progress.' : ''}
        </p><button class="btn-ghost" onClick=${refresh}>Try again</button>` : null}
      </div>` : null}
      ${receiptCheck ? html`<div class="campaign-load-status campaign-receipt-status">
        <p role="status" class="field-note">${receiptCheck.paused ? 'Your result is still waiting to save.' : 'Checking for saved Campaign stars…'}</p>
        ${receiptCheck.paused ? html`<button class="btn-ghost" onClick=${function() {
          setReceiptCheck({ id: receiptCheck.id, paused: false });
        }}>Check stars</button>` : null}
      </div>` : null}
      <div class="campaign-layout">
        <aside class="campaign-sidebar" aria-label="Stage selection">
          ${stages.length ? html`
            <nav class="campaign-stages" aria-label="Campaign stages">
              ${orderedStages.map(function(entry) {
                var saved = record(entry.id);
                var available = hasBoss(entry), selectable = canSelectStage(entry);
                var locked = available && !selectable && !!progress.value;
                var label = !available ? 'Unavailable' : locked ? 'Locked' : !selectable ? 'Progress unverified'
                  : entry === nextStage ? 'Up next' : '';
                var requirements = locked ? missingStages(entry).map(function(id) { return catalog.getStage(id).name; }) : [];
                return html`<button key=${entry.id} class="campaign-stage btn-ghost" data-stage=${entry.id}
                  aria-pressed=${entry.id === stage.id} disabled=${!selectable} onClick=${function() { selectStage(entry); }}>
                  <${CampaignBossPortrait} boss=${entry.boss} />
                  <span class="campaign-stage-name"><strong>${entry.order}. ${entry.name}</strong>
                    ${requirements.length ? html`<small class="stage-requirements">Win each: ${requirements.join(', ')}</small>`
                      : progress.value ? html`<${CampaignStars} solo=${saved.soloBest} coop=${saved.coopBest} />` : null}
                  </span>
                  ${label ? html`<small class="stage-lock">${locked ? html`<span aria-hidden="true">🔒︎</span>` : null}${label}</small>` : null}
                </button>`;
              })}
            </nav>
            <div class="campaign-star-legend">
              ${progress.value ? html`<strong>${earned}/${stages.length * maxStars} stars</strong>` : null}
              <span><span class="campaign-star blue" aria-hidden="true">★</span> Solo · <span class="campaign-star gold" aria-hidden="true">✦</span> Co-op</span>
              <span class="field-note">Solo stars replace Co-op stars.</span>
            </div>
          ` : camp.status === 'loading' ? html`<div class="campaign-stages" aria-hidden="true">
            ${Array.from({ length: 5 }, function(_, i) {
              return html`<div key=${i} class="campaign-stage campaign-placeholder"><span class="avatar-badge campaign-boss-portrait"></span></div>`;
            })}
          </div>` : null}
        </aside>
        ${stage ? html`<section class="campaign-stage-details match-fieldset" aria-labelledby="campaign-stage-title" data-stage=${stage.id}>
          <header class="campaign-stage-heading">
            <div class="campaign-boss-heading">
              <${CampaignBossPortrait} boss=${stage.boss} key=${stage.boss.profileId} />
              <div>
                <h2 id="campaign-stage-title" tabIndex="-1">Stage ${stage.order} · ${stage.name}</h2>
                <p class="field-note">${map.name} · Race · ${stage.settings.targetLaps} ${stage.settings.targetLaps === 1 ? 'lap' : 'laps'}</p>
                ${stage.unlockBotId ? html`<p class="field-note">${record(stage.id).soloBest === maxStars
                  ? bossLabel(stage.boss) + ' unlocked for Local and Online Race / 2v2.'
                  : 'Earn five Solo stars here to unlock ' + bossLabel(stage.boss) + ' for Race / 2v2.'}</p>` : null}
              </div>
            </div>
            <${MapThumbnail} map=${map} />
          </header>
          <fieldset class="campaign-challenges"><legend>Challenges</legend>
            <div class="campaign-challenge-grid">
              ${stage.challenges.map(function(challenge) {
                var ok = supported(challenge);
                var checked = challengeIds.includes(challenge.id);
                var scopes = Array.from(new Set(challenge.modifiers.map(function(modifier) { return modifier.target === 'boss' ? 'Boss' : 'You'; })));
                var summary = challenge.modifiers.map(campaignModifierSummary).filter(Boolean).join(' · ') || challenge.description;
                return html`<label key=${challenge.id} class="campaign-challenge" title=${challenge.title + ' — ' + summary}>
                  <input type="checkbox" checked=${checked} disabled=${!ok && !checked}
                    onChange=${function(e) { toggle(challenge.id, e.target.checked); }} />
                  <span class="campaign-challenge-copy">
                    <strong class="campaign-challenge-title">${challenge.title}</strong>
                    <small class="challenge-description">${summary}</small>
                    <small class="challenge-scope" title=${scopes.includes('You') ? 'You and every invited player' : null}>${ok ? scopes.join(' + ') : 'Unavailable'}</small>
                  </span>
                </label>`;
              })}
            </div>
          </fieldset>
          <div class="campaign-stage-footer">
            <p class="campaign-star-preview" role="status">${challengeIds.length}/${maxChallenges} challenges selected · ${challengeIds.length+1} ${challengeIds.length ? 'stars' : 'star'} on a win</p>
            ${blocked || modeNotice ? html`<p class="field-note" role="status">${blocked || modeNotice}</p>` : null}
            <${SetupActions}>
              <button class="btn-primary" disabled=${!canPlay || !runtime.solo} onClick=${function() { play('solo'); }}>Play solo</button>
              <button class="btn-ghost" disabled=${!canPlay || !runtime.coop} onClick=${function() { play('coop'); }}>Invite friends</button>
              <button class="btn-ghost" onClick=${function() { setShowRules(true); }}>Stage rules</button>
            <//>
          </div>
        </section>` : null}
      </div>
      ${showRules && stage ? html`<${SetupSheet} title="Stage rules" onClose=${function() { setShowRules(false); }}>
        <h3>${stage.name}</h3>
        <p class="field-note"><${MapStats} map=${map} /></p>
        ${stage.boss.profileId === 'eris' ? html`<p>Eris grows Sunflower and Twin Sunflower, protects Chomper with Nuts, and uses the item shop. Unavailable in Survival.</p>` : null}
        <dl class="setup-rule-list">${stage.challenges.map(function(challenge){
          return html`<div key=${challenge.id}><dt>${challenge.title}</dt><dd>${challenge.description}</dd></div>`;
        })}</dl>
        <div class="campaign-resources"><table><caption>Starting resources, before the first upkeep</caption><thead><tr><th>Stat</th><th>Each player</th><th>Boss</th></tr></thead><tbody>
          ${Object.entries({maxHp:'Maximum HP',startGold:'Starting sun',startRerolls:'Rerolls'}).map(function(pair){return html`<tr key=${pair[0]} data-stat=${pair[0]}><th scope="row">${pair[1]}</th><td>${resolved.actors.humans[pair[0]]}</td><td>${resolved.actors.boss[pair[0]]}</td></tr>`;})}
          <tr data-stat="passiveIncome"><th scope="row">Passive sun / own turn</th><td>${Math.floor(resolved.actors.humans.passiveIncome*resolved.actors.humans.incomeMultiplier)}</td><td>${Math.floor(resolved.actors.boss.passiveIncome*resolved.actors.boss.incomeMultiplier)}</td></tr><tr><th scope="row">Starting items</th><td>${items(resolved.actors.humans.startItems)}</td><td>${items(resolved.actors.boss.startItems)}</td></tr>
        </tbody></table></div>
        ${['humans','boss'].map(function(role){var ns=notes(role);return ns.length?html`<section class="campaign-rule-notes" key=${role}><h3>${role==='boss'?'Boss changes':'Player changes'}</h3><ul>${ns.map(function(n){return html`<li key=${n}>${n}</li>`;})}</ul></section>`:null;})}
        <section class="campaign-world-settings"><h3>World settings</h3><dl><div><dt>Maximum HP gain per knockout</dt><dd>${stage.settings.deathHpBonus}</dd></div><div><dt>Item shop unlock</dt><dd>${stage.settings.shopUnlockCost} sun</dd></div><div><dt>Shovel unlock / first upgrade</dt><dd>${stage.settings.shovelCost} / ${stage.settings.shovelUpgradeBase} sun</dd></div><div><dt>Repeat-use item price threshold</dt><dd>Below ${stage.settings.spammableUnder} sun</dd></div><div><dt>Tile mix</dt><dd>${stage.settings.tileMix}</dd></div>${D.TILE_KINDS.map(function(k){return html`<div key=${k.kind}><dt>${TILE_LABELS[k.kind]} weight</dt><dd>${stage.settings.tileWeights[k.kind]}</dd></div>`;})}</dl></section>
      <//>` : null}
    </main>`;
  }

  var SCREEN_NAMES = {
    local: 'Local hotseat', online: 'Online multiplayer', join: 'Join an Online room',
    watch: 'Watch a game', campaign: 'Campaign', account: 'Your account', maker: 'Map Maker'
  };
  var ROUTES = ['home','rooms','local','online','join','watch','campaign','account','maker'];

  function HomeMenu(props) {
    var user = props.account;
    var saved = loadSession();
    return html`<main class="setup home laptop-setup">
      <${ScreenHeader} title="Garden Gauntlet" />
      ${user && saved?.code ? html`<section class="setup-decision home-resume" aria-label="Continue playing">
        <div><h2>${saved.mode === 'campaign' ? 'Continue Campaign' : 'Continue your Online room'}</h2>
          <p class="field-note">${saved.stageName || 'Room ' + saved.code}</p></div>
        <button class="btn-primary" onClick=${function() { props.onPick(saved.mode === 'campaign' ? 'campaign' : 'online', '', true); }}>Resume</button>
      </section>` : null}
      <${PlayEntries} onPick=${props.onPick} />
      <div class="home-utility">
        <button class="btn-ghost" onClick=${function() { props.onPick('rooms'); }}>Use a room code</button>
        <nav class="home-links" aria-label="More options">
          <button class="btn-ghost" onClick=${function() { props.onPick('maker'); }}>Map Maker</button>
          <button class="btn-ghost" onClick=${props.onHelp}>How to play</button>
          <button class="btn-ghost account-link" onClick=${function() { props.onPick('account'); }}>
            ${user ? html`<span class="acc-avatar tiny">${avatarInner(user.avatar || '🌱')}</span><span>Account · ${user.displayName}</span>` : 'Sign in'}
          </button>
        </nav>
      </div>
    </main>`;
  }

  function RoomAccess(props) {
    var [code, setCode] = useState(props.code || '');
    function update(value) { setCode(value); props.onCode(value); }
    return html`<main class="setup laptop-setup">
      <${ScreenHeader} title="Use a room code" onBack=${props.onBack} />
      <form class="setup-decision setup-join" onSubmit=${function(e) {
        e.preventDefault();
        if (code.length !== 5) return;
        props.onPick(e.nativeEvent.submitter?.value === 'watch' ? 'watch' : 'join', code, true);
      }}>
        <${RoomCodeField} code=${code} onChange=${update} />
        <p class="field-note">Join to take a seat in an Online room. Watch to view a live match without a seat. Campaign invites open their group directly.</p>
        <${SetupActions}>
          <button class="btn-primary" type="submit" value="join" disabled=${code.length!==5}>Join a room</button>
          <button class="btn-ghost" type="submit" value="watch" disabled=${code.length!==5}>Watch a game</button>
        <//>
      </form>
    </main>`;
  }

  function RoomCodeField(props) {
    var code = props.code;
    return html`<label class="field"><span class="field-label">Room code</span>
      <input class="txt code-input" name="code" value=${code} maxlength="5" autocapitalize="characters" autocomplete="off"
        disabled=${props.disabled} placeholder="ABCDE"
        aria-invalid=${props.error ? true : null} aria-describedby=${props.error || null}
        onInput=${function(e) { props.onChange(cleanCampaignCode(e.target.value)); }}
        onPaste=${function(e) {
          var text = e.clipboardData?.getData('text/plain');
          if (!text) return;
          e.preventDefault();
          var input = e.target;
          props.onChange(cleanCampaignCode(code.slice(0, input.selectionStart) + text + code.slice(input.selectionEnd)));
        }} />
    </label>`;
  }

  function ConnectionStatus(props) {
    return html`<span class=${'conn-status ' + (props.conn === 'online' ? 'on' : 'wait')} role="status">
      ${props.conn === 'online' ? 'Connected' : props.conn === 'offline' ? 'Reconnecting…' : props.conn === 'syncing' ? 'Syncing the room…' : 'Connecting…'}
    </span>`;
  }

  function initialRoute() {
    var params = new URLSearchParams(location.search), saved = loadSession();
    var invite = cleanCampaignCode(params.get('room') || '');
    if (params.has('campaign')) return { mode: 'campaign', code: '', scroll: 0 };
    if (params.has('room')) return { mode: 'join', code: invite, auto: invite.length === 5, scroll: 0 };
    if (ROUTES.includes(params.get('screen'))) return { mode: params.get('screen'), code: '', scroll: 0 };
    return { mode: saved?.mode === 'campaign' ? 'campaign' : saved ? 'online' : 'home', code: '', scroll: 0 };
  }

  function useUnsavedGuard(register, dirty, message) {
    React.useLayoutEffect(function() {
      if (!dirty) return;
      return register(message);
    }, [register, dirty, message]);
  }

  function App() {
    var [game, setGame] = useState(null);
    var [authTick, setAuthTick] = useState(0);
    var [campaignEntry, setCampaignEntry] = useState(null);
    var [route, setRoute] = useState(function() {
      var next = history.state?.gg || initialRoute();
      return Object.assign({ index: 0 }, next, next.mode === 'campaign' && loadSession()?.mode === 'campaign'
        ? { resume: true } : null);
    });
    var [showGuide, setShowGuide] = useState(false);
    var [retry, setRetry] = useState(0);
    var [assets, setAssets] = useState({ mode: '' });
    var readyModes = useRef(new Set());
    var routeRef = useRef(route);
    var unsaved = useRef(null), popGuard = useRef(null);
    var [navigation, setNavigation] = useState(null);
    var registerGuard = React.useCallback(function(message) {
      var guard = { message: message };
      unsaved.current = guard;
      return function() { if (unsaved.current === guard) unsaved.current = null; };
    }, []);
    function requestLeave(action) {
      if (unsaved.current) setNavigation({ action: action, message: unsaved.current.message });
      else action();
    }
    var leavePrompt = navigation ? html`<${ConfirmDialog}
      confirm=${{ icon: '❓', yes: 'Discard changes', no: 'Keep editing', text: navigation.message }}
      onYes=${function() { unsaved.current = null; setNavigation(null); navigation.action(); }}
      onCancel=${function() { setNavigation(null); }} />` : null;
    var auth = loadAuth();
    var mode = route.mode;
    var needsAuth = ['online','join','campaign','account','maker'].includes(mode);
    var needsAssets = ['local','online','join','watch','campaign','maker'].includes(mode) && (!needsAuth || auth);
    var loading = needsAssets && !readyModes.current.has(mode);
    var mayFocus = !loading || assets.mode === mode && assets.error;

    useEffect(function() {
      history.scrollRestoration = 'manual';
      history.replaceState(Object.assign({}, history.state, { gg: routeRef.current }), '', location.href);
      function onPop(event) {
        var next = event.state?.gg || initialRoute();
        var from = routeRef.current;
        if (popGuard.current) {
          var blocked = popGuard.current;
          popGuard.current = null;
          setNavigation(blocked);
          return;
        }
        var delta = next.index - from.index;
        if (unsaved.current && delta) {
          popGuard.current = { message: unsaved.current.message, action: function() { history.go(delta); } };
          history.go(-delta);
          return;
        }
        routeRef.current = next;
        setGame(null);
        setShowGuide(false);
        setRoute(next);
      }
      function beforeUnload(event) {
        if (!unsaved.current) return;
        event.preventDefault();
        event.returnValue = '';
      }
      function saveScroll() {
        if (scrollY === routeRef.current.scroll) return;
        routeRef.current = Object.assign({}, routeRef.current, { scroll: scrollY });
        history.replaceState(Object.assign({}, history.state, { gg: routeRef.current }), '', location.href);
      }
      addEventListener('popstate', onPop);
      addEventListener('scroll', saveScroll, { passive: true });
      addEventListener('beforeunload', beforeUnload);
      return function() {
        removeEventListener('popstate', onPop);
        removeEventListener('scroll', saveScroll);
        removeEventListener('beforeunload', beforeUnload);
      };
    }, []);

    useEffect(function() {
      if (!needsAssets || readyModes.current.has(mode)) return;
      var live = true;
      setAssets({ mode: mode, error: false });
      loadFeature(mode).then(function() {
        readyModes.current.add(mode);
        if (live) setAssets({ mode: mode, error: false });
      }).catch(function() {
        if (live) setAssets({ mode: mode, error: true });
      });
      return function() { live = false; };
    }, [mode, retry, !!needsAssets]);

    React.useLayoutEffect(function() {
      if (!mayFocus) return;
      var title = document.querySelector('main.setup .title');
      if (title && !(mode === 'account' && location.hash === '#recent-games')) title.focus({ preventScroll: true });
      if (!(mode === 'account' && location.hash === '#recent-games')) window.scrollTo(0, route.scroll || 0);
    }, [route, authTick, mayFocus]);

    function go(nextMode, code, auto) {
      requestLeave(function() { navigate(nextMode, code, auto); });
    }
    function navigate(nextMode, code, auto) {
      var next = { mode: nextMode, code: code || '', auto: !!auto, resume: nextMode === 'campaign' && !!auto,
        scroll: 0, index: (routeRef.current.index || 0) + 1 };
      var url = new URL(location.href);
      url.searchParams.delete('campaign');
      url.searchParams.delete('room');
      url.searchParams.set('screen', nextMode);
      url.hash = '';
      history.replaceState(Object.assign({}, history.state, { gg: Object.assign({}, routeRef.current, { scroll: scrollY }) }), '', location.href);
      history.pushState({ gg: next }, '', url);
      routeRef.current = next;
      setShowGuide(false);
      setGame(null);
      setCampaignEntry(null);
      setRoute(next);
    }
    function rememberCode(code, auto) {
      routeRef.current = Object.assign({}, routeRef.current, { code: code, auto: !!auto });
      history.replaceState(Object.assign({}, history.state, { gg: routeRef.current }), '', location.href);
    }
    function home() { go('home'); }

    function start(mapId, players, laps, overrides) {
      var ps = players;
      if (overrides && overrides.randomOrder && overrides.gameMode !== '2v2' && players.length > 1) {
        ps = players.slice();
        for (var i = ps.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = ps[i]; ps[i] = ps[j]; ps[j] = t; }
      }
      setGame(E.runUpkeep(E.createGame(mapId, ps, laps, overrides)));
    }
    function testPlayMap(json) {
      var built = window.GGMaps.buildMap(json); built.id = '__draft'; D.MAPS['__draft'] = built;
      var players = D.PLAYERS.slice(0, 2).map(function(b) { return { name: b.name, color: b.color, accent: b.accent, avatar: b.avatar, kind: 'human' }; });
      start('__draft', players, D.CONFIG.defaultTargetLaps);
    }

    if (needsAuth && !auth) {
      var inviteCode = campaignInviteCode();
      var inviteEntry = campaignEntry || (inviteCode ? { joinCode: inviteCode } : null);
      return html`<${AuthGate} campaignEntry=${inviteEntry} title=${SCREEN_NAMES[mode]} roomCode=${mode === 'join' ? routeRef.current.code : ''}
        onBack=${home} onAuthed=${function() { setAuthTick(function(n) { return n + 1; }); }} />`;
    }

    if (loading) return html`<main class="setup laptop-setup">
      <${ScreenHeader} title=${SCREEN_NAMES[mode]} onBack=${home} />
      <section class="setup-decision">
        ${assets.mode === mode && assets.error ? html`<p class="note error" role="alert">This screen could not open. Check your connection and try again.</p>
          <button class="btn-primary setup-submit" onClick=${function() { setRetry(retry + 1); }}>Try again</button>`
          : html`<p role="status">Opening ${SCREEN_NAMES[mode]}…</p>`}
      </section>
    </main>`;

    if (mode === 'account') return html`<${React.Fragment}>
      <${AccountPage} onBack=${home} registerGuard=${registerGuard} requestLeave=${requestLeave}
        onLogout=${function() { clearSession(); navigate('home'); }} />
      ${leavePrompt}
    <//>`;

    if (mode === 'online' || mode === 'join') return html`<${OnlineGame} key=${mode} onQuit=${home}
      entry=${mode} code=${routeRef.current.code} autoJoin=${routeRef.current.auto} onCode=${rememberCode}
      onEntry=${function(destination) { go(destination, routeRef.current.code); }}
      onRequireAuth=${function() { setAuthTick(function(n) { return n + 1; }); }} />`;

    if (mode === 'campaign') return html`<${CampaignCatalogue} resumeOnEntry=${route.resume} entry=${campaignEntry} code=${route.code} onCode=${rememberCode} onBack=${home}
      onRequireAuth=${function(next) { setCampaignEntry(next); setAuthTick(function(n) { return n + 1; }); }} />`;

    if (mode === 'watch') return html`<${SpectateGame} code=${route.code} autoWatch=${route.auto} onCode=${rememberCode} onQuit=${home} />`;
    if (mode === 'rooms') return html`<${RoomAccess} code=${route.code} onCode=${rememberCode} onBack=${home} onPick=${go} />`;

    if (mode === 'maker') return html`<${React.Fragment}>
      <div class="editor-route" hidden=${!!game}><${MapMaker} onBack=${home} onTestPlay=${testPlayMap} registerGuard=${registerGuard} /></div>
      ${leavePrompt}
      ${game ? html`<${Game} initial=${game} onQuit=${function() { setGame(null); }} />` : null}
    <//>`;

    if (mode === 'local') {
      if (!game) return html`<${Setup} onStart=${start} onBack=${home} />`;
      return html`<${Game} initial=${game} onQuit=${function() { setGame(null); }} />`;
    }

    return html`<${React.Fragment}>
      <${HomeMenu} account=${auth?.user} onPick=${go} onHelp=${function() { setShowGuide(true); }} />
      ${showGuide ? html`<${GardenGuide} onClose=${function() { setShowGuide(false); }} />` : null}
    <//>`;
  }

  ReactDOM.createRoot(document.getElementById('root')).render(html`<${App} />`);
  window.GGAppReady = true;
})();
