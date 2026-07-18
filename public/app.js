/* Garden Gauntlet — React UI (htm, no build step). Drives window.GGEngine. */
(function () {
  'use strict';
  var html = htm.bind(React.createElement);
  var useState = React.useState;
  var useEffect = React.useEffect;
  var useRef = React.useRef;
  var D = window.GGData;
  var E = window.GGEngine;
  var TS = D.CONFIG.tileSize;

  // editable-per-game CONFIG keys (tileSize/plotReach are build/render constants, excluded)
  var CFG_NUM_FIELDS = [
    { key: 'maxHp', label: 'Max HP', min: 1, max: 9999, step: 1 },
    { key: 'startGold', label: 'Starting gold', min: 0, max: 999999, step: 10 },
    { key: 'startRerolls', label: 'Starting rerolls', min: 0, max: 99, step: 1 },
    { key: 'shovelCost', label: 'Shovel price', min: 0, max: 999999, step: 50 },
    { key: 'shovelUpgradeBase', label: 'Shovel upgrade base', min: 1, max: 999999, step: 50 }
    // shovel max level + refund% are hardcoded in engine (not per-game configurable)
  ];
  function cfgDefaults() {
    var o = { defaultTargetLaps: D.CONFIG.defaultTargetLaps };
    CFG_NUM_FIELDS.forEach(function (f) { o[f.key] = D.CONFIG[f.key]; });
    o.startItems = Object.assign({}, D.CONFIG.startItems || {});
    return o;
  }
  function loadSettings() {
    var d = cfgDefaults();
    try {
      var raw = window.localStorage.getItem('gg_settings');
      if (raw) { var s = JSON.parse(raw); return Object.assign(d, s, { startItems: Object.assign({}, d.startItems, s.startItems || {}) }); }
    } catch (e) {}
    return d;
  }
  function saveSettings(cfg) { try { window.localStorage.setItem('gg_settings', JSON.stringify(cfg)); } catch (e) {} }
  function clampNum(v, f) { if (isNaN(v)) v = f.min; return Math.max(f.min, Math.min(f.max, v)); }

  // avatar may be an emoji (default) or an uploaded image data-URL
  function isImgAvatar(av) { return typeof av === 'string' && av.indexOf('data:') === 0; }
  function avatarInner(av) { return isImgAvatar(av) ? html`<img class="av-img" src=${av} alt="" />` : av; }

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
    var fileRefs = useRef([]);
    // --- per-game settings (override CONFIG before starting) ---
    var _cfg = useState(loadSettings()); var cfg = _cfg[0], setCfg = _cfg[1];
    var _showCfg = useState(false); var showCfg = _showCfg[0], setShowCfg = _showCfg[1];
    function setCfgKey(k, v) { var n = Object.assign({}, cfg); n[k] = v; setCfg(n); }
    function setItemCount(id, v) { var it = Object.assign({}, cfg.startItems); if (v <= 0) delete it[id]; else it[id] = v; setCfg(Object.assign({}, cfg, { startItems: it })); }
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
      for (var i = 0; i < count; i++) players.push({ name: names[i] || D.PLAYERS[i].name, color: D.PLAYERS[i].color, accent: D.PLAYERS[i].accent, avatar: avatars[i] || D.PLAYERS[i].avatar });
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
              </div>`;
            })}
          </div>
        </section>
        <section class="setup-block">
          <h2>Laps to win</h2>
          <div class="count-row">${[2, 3, 4, 5, 6].map(function (c) { return html`<button key=${c} class=${'chip' + (cfg.defaultTargetLaps === c ? ' sel' : '')} onClick=${function () { setCfgKey('defaultTargetLaps', c); }}>${c}</button>`; })}</div>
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
            <button class="btn-ghost small" onClick=${function () { setCfg(cfgDefaults()); }}>↺ Reset to defaults</button>
          </div>` : html`<div class="note small">HP ${cfg.maxHp} · gold ${cfg.startGold} · shovel ${cfg.shovelCost}. Click Customize to change.</div>`}
        </section>

        <button class="btn-primary big" onClick=${start}>Start Game →</button>
        <p class="tiphint">Follow the arrows — roads are one-way. Attack plants fire in the direction they face.</p>
      </div>`;
  }

  // ===================================================================
  //  CODEX BOOK
  // ===================================================================
  function Book(props) {
    return html`<div class="overlay" onClick=${props.onClose}>
      <div class="book" onClick=${function (e) { e.stopPropagation(); }}>
        <div class="book-head"><h2>📖 Garden Almanac</h2><button class="btn-ghost small" onClick=${props.onClose}>Close ✕</button></div>
        <div class="book-body">
          <h3>Fortress plants</h3>
          <div class="book-grid">
            ${D.FORTRESSES.map(function (f) {
              return html`<div class="book-card" key=${f.id}>
                <div class="bc-head"><span class="bc-sprite">${f.sprite}</span><span class="bc-name">${f.name}</span><span class="bc-cost">💰 ${f.cost}</span></div>
                <div class="bc-tags">
                  <span class="tag">${f.category}</span>
                  ${f.global ? html`<span class="tag">global</span>`
                    : f.directional ? html`<span class="tag">straight line ${f.range}</span>`
                    : f.area === 'plus' ? html`<span class="tag">plus (${f.range * 4} cells)</span>`
                    : f.range ? html`<span class="tag">radius ${f.range}</span>` : null}
                  ${f.damage ? html`<span class="tag">dmg ${f.damage}</span>` : null}
                  ${f.cooldown ? html`<span class="tag">fire cd ${f.cooldown}</span>` : null}
                  ${f.recharge ? html`<span class="tag">recharge ${f.recharge}</span>` : null}
                  ${f.costPerOwned ? html`<span class="tag">+${f.costPerOwned}/owned</span>` : null}
                  ${f.income ? html`<span class="tag">+${f.income} gold</span>` : null}
                </div>
                <div class="bc-desc">${f.desc}</div>
              </div>`;
            })}
          </div>
          <h3>Support items</h3>
          <div class="book-grid">
            ${D.SUPPORT_ITEMS.map(function (it) {
              return html`<div class="book-card" key=${it.id}>
                <div class="bc-head"><span class="bc-sprite">${it.icon}</span><span class="bc-name">${it.name}</span></div>
                <div class="bc-tags"><span class="tag">target: ${it.target}</span>${it.id === 'mine' ? html`<span class="tag">${(it.radius * 2 + 1)}×${(it.radius * 2 + 1)} · fuse ${it.fuse} rounds</span>` : null}</div>
                <div class="bc-desc">${it.desc}</div>
              </div>`;
            })}
          </div>
          <h3>🎁 Gifts <span class="h3-note">(drawn on gift & mixed tiles)</span></h3>
          <div class="book-rows">
            ${(function () { var tot = 0; D.GIFTS.forEach(function (g) { tot += g.w; }); return D.GIFTS.slice().sort(function (a, b) { return b.w - a.w; }).map(function (g) {
              return html`<div class="book-row good" key=${g.id}><span class="br-text">${g.text}</span><span class="br-odds">${Math.round(g.w / tot * 100)}%</span></div>`;
            }); })()}
          </div>
          <h3>☣️ Hazards <span class="h3-note">(drawn on hazard & mixed tiles)</span></h3>
          <div class="book-rows">
            ${(function () { var tot = 0; D.DEBUFFS.forEach(function (d) { tot += d.w; }); return D.DEBUFFS.slice().sort(function (a, b) { return b.w - a.w; }).map(function (d) {
              return html`<div class="book-row bad" key=${d.id}><span class="br-text">${d.text}</span><span class="br-odds">${Math.round(d.w / tot * 100)}%</span></div>`;
            }); })()}
          </div>
          <h3>Status effects <span class="h3-note">(applied by plants, tiles & items)</span></h3>
          <div class="book-rows">
            ${Object.keys(D.EFFECTS).map(function (k) {
              var e = D.EFFECTS[k];
              return html`<div class=${'book-row ' + (e.good ? 'good' : 'bad')} key=${k}>
                <span class="br-eff"><span class=${'eff ' + (e.good ? 'good' : 'bad')}>${e.icon} ${e.name}</span></span>
                <span class="br-text">${e.desc}</span>
                <span class="br-odds">${e.good ? 'buff' : 'debuff'}</span>
              </div>`;
            })}
          </div>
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
    var drag = useRef(null);
    var _boom = useState(null); var boom = _boom[0], setBoom = _boom[1];

    var W = (map.bounds.maxX - map.bounds.minX + 1) * TS;
    var H = (map.bounds.maxY - map.bounds.minY + 1) * TS;
    var TG = Math.round(TS * 0.09), PG = Math.round(TS * 0.19);
    function tileBox(o) { return { left: (cLeft(map, o.x) + TG) + 'px', top: (cTop(map, o.y) + TG) + 'px', width: (TS - 2 * TG) + 'px', height: (TS - 2 * TG) + 'px' }; }
    function plotBox(o) { return { left: (cLeft(map, o.x) + PG) + 'px', top: (cTop(map, o.y) + PG) + 'px', width: (TS - 2 * PG) + 'px', height: (TS - 2 * PG) + 'px' }; }

    var activeTile = game.players[game.current].tile;
    useEffect(function () {
      var vp = vpRef.current; if (!vp) return; var t = idx[activeTile]; if (!t) return;
      setPan({ x: vp.clientWidth / 2 - cCx(map, t.x), y: vp.clientHeight / 2 - cCy(map, t.y) });
    }, [game.current, activeTile, game.mapId]);

    // explosion fx
    useEffect(function () {
      if (game.lastBoom) { setBoom(game.lastBoom); var t = setTimeout(function () { setBoom(null); }, 950); return function () { clearTimeout(t); }; }
    }, [game.lastBoom ? game.lastBoom.key : 0]);

    function onDown(e) { drag.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y }; }
    function onMove(e) { if (!drag.current) return; setPan({ x: drag.current.px + (e.clientX - drag.current.sx), y: drag.current.py + (e.clientY - drag.current.sy) }); }
    function onUp() { drag.current = null; }

    var preview = {};
    if (ui.mode === 'facing' && ui.plotId) {
      var plot = map.plots.filter(function (p) { return p.id === ui.plotId; })[0];
      if (plot) E.previewCoverage(game, plot, ui.typeId, ui.facing, game.current).forEach(function (id) { preview[id] = true; });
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
        <div class="board-canvas" style=${{ width: W + 'px', height: H + 'px', transform: 'translate(' + pan.x + 'px,' + pan.y + 'px)' }}>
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
                style=${{ left: (cCx(map, t.x) + off - 16) + 'px', top: (cCy(map, t.y) - 16) + 'px', background: p.color }}
                onClick=${tokenTarget && p.id !== game.current ? function (e) { e.stopPropagation(); props.onToken(p.id); } : null}>${avatarInner(p.avatar)}</div>`;
            });
          })}
        </div>
        <div class="board-hint">🖐 drag to pan · follow the arrows${canPlace ? ' · click a plot' : ''}${cellTarget ? ' · click any cell' : ''}${fortTarget ? ' · click an enemy fortress' : ''}${shovelTarget ? ' · click one of YOUR plants to dig up' : ''}${tokenTarget ? ' · click an opponent' : ''}${game.phase === 'fork' ? ' · pick a glowing fork' : ''}</div>
      </div>`;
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
    var p = props.p, target = props.targetable;
    return html`<div class=${'pcard' + (props.active ? ' active' : '') + (target ? ' targetable' : '')} style=${{ '--pc': p.color }}
        onClick=${target ? function () { props.onTarget(p.id); } : null}>
      <div class="pcard-head">
        <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span>
        <span class="pname">${p.name}</span>
        ${props.cpTotal ? html`<span class="cps" title="Checkpoints needed before a lap counts">⛳ ${props.cpDone}/${props.cpTotal}</span>` : null}
        <span class="laps">🏁 ${p.laps}</span>
      </div>
      <div class="hpbar"><div class="hpfill" style=${{ width: Math.max(0, p.hp / p.maxHp * 100) + '%' }}></div><span class="hptext">${p.hp}/${p.maxHp} HP</span></div>
      <div class="pcard-stats"><span>💰 ${p.gold}</span>${p.rerolls > 0 ? html`<span>🍀 ${p.rerolls}</span>` : null}</div>
      ${p.effects.length ? html`<div class="effects">${p.effects.map(function (e, i) { var m = D.EFFECTS[e.effect]; return html`<span key=${i} class=${'eff ' + (m.good ? 'good' : 'bad')} title=${m.name + ' (' + e.turns + ') — ' + m.desc}>${m.icon}${e.turns > 1 ? e.turns : ''}</span>`; })}</div>` : null}
    </div>`;
  }

  function ItemBar(props) {
    var game = props.game, ui = props.ui, p = game.players[game.current];
    var used = p.usedItemThisTurn;
    var totals = 0; D.SUPPORT_ITEMS.forEach(function (it) { totals += (p.items[it.id] || 0); });
    return html`<div class="item-bar">
      <div class="ib-head"><span>Support items</span>${used ? html`<span class="ib-used">used this turn</span>` : null}</div>
      ${totals === 0 ? html`<div class="note small">No items yet — find them on 🎁 and 🛒 tiles.</div>` : html`<div class="item-list">
        ${D.SUPPORT_ITEMS.map(function (it) {
          var n = p.items[it.id] || 0; if (n <= 0) return null;
          var active = (ui.itemId === it.id);
          return html`<button key=${it.id} class=${'item-btn' + (active ? ' sel' : '') + (used ? ' disabled' : '')} disabled=${used}
            title=${it.name + ' — ' + it.desc} onClick=${function () { props.onUseItem(it); }}>
            <span class="ib-icon">${it.icon}</span><span class="ib-name">${it.name}</span><span class="ib-count">×${n}</span>
          </button>`;
        })}
      </div>`}
      ${ui.mode && ui.mode.indexOf('item-') === 0 ? html`<div class="note small">Choose a target on the board. <button class="btn-ghost small" onClick=${props.onCancel}>Cancel</button></div>` : null}
    </div>`;
  }

  function BuildPanel(props) {
    var game = props.game, ui = props.ui, p = game.players[game.current];
    var buildlocked = E.hasEffect(p, 'buildlock');
    return html`<div class="build-panel">
      <h3>Build a fortress</h3>
      ${buildlocked ? html`<div class="note warn">Frost blocks building this turn.</div>` : null}
      <div class="fort-list">
        ${D.FORTRESSES.map(function (def) {
          var disc = E.hasEffect(p, 'discount');
          var cost = E.fortressCost(game, p.id, def.id);
          var rl = E.rechargeLeft(p, def.id);
          var afford = p.gold >= cost;
          var blocked = !afford || buildlocked || rl > 0;
          var sel = ui.typeId === def.id && (ui.mode === 'placing' || ui.mode === 'facing');
          return html`<button key=${def.id} class=${'fort-btn' + (sel ? ' sel' : '') + (blocked ? ' disabled' : '')}
            disabled=${blocked} onClick=${function () { props.onPickType(def.id); }} title=${def.desc}>
            <span class="fb-sprite">${def.sprite}</span>
            <span class="fb-main"><span class="fb-name">${def.name}</span><span class="fb-desc">${def.desc}</span></span>
            <span class="fb-right">
              <span class=${'fb-cost' + (disc ? ' disc' : '') + (def.costPerOwned ? ' scaled' : '')}>💰 ${cost}</span>
              ${rl > 0 ? html`<span class="fb-recharge" title="Recharging">🔁 ${rl}</span>` : null}
            </span>
          </button>`;
        })}
      </div>
      ${ui.mode === 'facing' ? html`<div class="facing-chooser">
        <div class="fc-title">Facing for ${E.fortDef(ui.typeId).name}</div>
        <div class="fc-arrows">${D.FACING_ORDER.map(function (fk) { return html`<button key=${fk} class=${'fc-arrow' + (ui.facing === fk ? ' sel' : '')} onClick=${function () { props.onFacing(fk); }}>${D.FACINGS[fk].arrow}</button>`; })}</div>
        <div class="fc-actions"><button class="btn-primary" onClick=${props.onConfirmBuild}>Plant it</button><button class="btn-ghost" onClick=${props.onCancel}>Cancel</button></div>
      </div>` : null}
      ${ui.mode === 'placing' ? html`<div class="note">Click a highlighted plot on the board. <button class="btn-ghost small" onClick=${props.onCancel}>Cancel</button></div>` : null}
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
          🪏 Buy Shovel — 💰 ${cfg.shovelCost}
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
          ⬆ Upgrade — 💰 ${upCost}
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
    gift: ['🎁', '💰', '🍀', '🛡️', '💨', '🍓', '🌀', '🎯'],
    debuff: ['☣️', '☠️', '🐌', '🕸️', '💣', '💔', '🌫️', '⛔'],
    mixed: ['🎭', '🎁', '☣️', '💰', '☠️', '🍀', '🐌'],
    shop: ['🛒', '💊', '🍓', '🌀', '💣', '🚀']
  };
  var KIND_ICON = { gift: '🎁', debuff: '☣️', mixed: '🎭', shop: '🛒' };
  var KIND_LABEL = { gift: 'Gift!', debuff: 'Hazard!', mixed: 'Mixed tile!', shop: 'Shop!' };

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
          ${ev.lines.map(function (l, i) { return html`<div key=${i} class=${'reveal-line ' + (l.good ? 'good' : 'bad')}>${(l.good ? '🎁 ' : '☣️ ') + l.text}</div>`; })}
        </div>` : html`<div class="reveal-title dim">Rolling…</div>`}
    </div>`;
  }

  // ===================================================================
  //  GAME
  // ===================================================================
  function Game(props) {
    var _g = useState(props.initial); var game = _g[0], setGame = _g[1];
    var _ui = useState({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null });
    var ui = _ui[0], setUi = _ui[1];
    var _rolling = useState(false); var rolling = _rolling[0], setRolling = _rolling[1];
    var _face = useState(1); var face = _face[0], setFace = _face[1];
    var _toast = useState(null); var toast = _toast[0], setToast = _toast[1];
    var _book = useState(false); var book = _book[0], setBook = _book[1];
    var _reveal = useState(null); var reveal = _reveal[0], setReveal = _reveal[1];
    var toastKey = useRef(0);
    var revealKey = useRef(0);
    var STEP_DELAY = 360;
    var resetUi = function () { setUi({ mode: 'idle', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); };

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
      if (def.directional) setUi(Object.assign({}, ui, { mode: 'facing', plotId: plotId }));
      else { setGame(E.buildFortress(game, plotId, ui.typeId, 'N')); resetUi(); }
    }
    function onFacing(fk) { setUi(Object.assign({}, ui, { facing: fk })); }
    function onConfirmBuild() { setGame(E.buildFortress(game, ui.plotId, ui.typeId, ui.facing)); resetUi(); }

    function startSnipe(fid) { setUi({ mode: 'sniper', typeId: null, plotId: null, facing: 'N', sniperFortId: fid, itemId: null }); }

    function onUseItem(it) {
      if (p.usedItemThisTurn) return;
      if (it.target === 'none') { setGame(E.useItem(game, it.id, null)); resetUi(); return; }
      var mode = it.target === 'player' ? 'item-player' : it.target === 'fortress' ? 'item-fortress' : 'item-cell';
      setUi({ mode: mode, typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: it.id });
    }
    function onToken(pid) {
      if (ui.mode === 'sniper') { setGame(E.fireSniper(game, ui.sniperFortId, pid)); resetUi(); }
      else if (ui.mode === 'item-player') { setGame(E.useItem(game, ui.itemId, { playerId: pid })); resetUi(); }
    }
    function onFortress(fid) { if (ui.mode === 'item-fortress') { setGame(E.useItem(game, ui.itemId, { fortressId: fid })); resetUi(); } }
    function onCell(x, y) { if (ui.mode === 'item-cell') { setGame(E.useItem(game, ui.itemId, { x: x, y: y })); resetUi(); } }
    function onShovel(fid) { if (ui.mode === 'shovel') { setGame(E.shovelFortress(game, fid)); resetUi(); } }
    function buyShovel() { setGame(E.buyShovel(game)); }
    function upgradeShovel() { setGame(E.upgradeShovel(game)); }
    function startDig() { setUi({ mode: 'shovel', typeId: null, plotId: null, facing: 'N', sniperFortId: null, itemId: null }); }

    function endTurn() { resetUi(); setGame(E.endTurn(game)); }

    var phase = game.phase;
    var myTurnActive = phase === 'roll' || phase === 'rolled' || phase === 'action';
    return html`
      <div class="game">
        <aside class="sidebar left">
          <div class="brand">🌱 Garden Gauntlet</div>
          <div class="players">
            ${game.players.map(function (pl) {
              var cpTotal = game.map.requireCheckpoints ? game.map.checkpoints.length : 0;
              return html`<${PlayerCard} key=${pl.id} p=${pl} active=${pl.id === game.current}
                cpTotal=${cpTotal} cpDone=${cpTotal ? cpTotal - E.missingCheckpoints(game, pl).length : 0}
                targetable=${(ui.mode === 'sniper' || ui.mode === 'item-player') && pl.id !== game.current} onTarget=${onToken} />`;
            })}
          </div>
          <button class="btn-ghost small" onClick=${function () { setBook(true); }}>📖 Almanac</button>
          <div class="goal">Goal: first to <strong>${game.targetLaps}</strong> laps · ${game.map.name}</div>
        </aside>

        <${Board} game=${game} ui=${ui} onPlotClick=${onPlotClick} onForkClick=${onForkClick}
          onToken=${onToken} onFortress=${onFortress} onCell=${onCell} onShovel=${onShovel} />

        <aside class="sidebar right">
          <div class="turn-banner" style=${{ '--pc': p.color }}>
            <span class="avatar-badge" style=${{ background: p.color }}>${avatarInner(p.avatar)}</span><strong>${p.name}'s turn</strong>
          </div>

          <div class="controls">
            ${rolling ? html`<div class="dice rolling">🎲 ${face}</div>` : null}
            ${!rolling && phase === 'roll' ? html`<button class="btn-primary big" onClick=${doRoll}>🎲 Roll</button>` : null}
            ${!rolling && phase === 'rolled' ? html`<div class="rolled">
              <div class="dice">🎲 ${game.dice}</div>
              <button class="btn-primary" onClick=${doMove}>Move ${game.dice}</button>
              ${p.rerolls > 0 ? html`<button class="btn-ghost" onClick=${doReroll}>🍀 Reroll (${p.rerolls})</button>` : null}
            </div>` : null}
            ${phase === 'fork' ? html`<div class="note">Pick a glowing fork on the board.</div>` : null}
            ${phase === 'action' ? html`<div class="action-controls">
              ${readySnipers.length && !noSniper ? html`<div class="snipe-box">${readySnipers.map(function (f) { return html`<button key=${f.id} class="btn-warn" onClick=${function () { startSnipe(f.id); }}>🏹 Fire ${E.fortDef(f.type).name}</button>`; })}</div>` : null}
              ${noSniper ? html`<div class="note small">🌫️ Fog blocks your snipers this turn.</div>` : null}
              <${ShovelPanel} game=${game} ui=${ui} onBuy=${buyShovel} onUpgrade=${upgradeShovel} onDig=${startDig} onCancel=${resetUi} />
              <button class="btn-primary big" onClick=${endTurn}>End turn ↵</button>
            </div>` : null}
          </div>

          ${myTurnActive ? html`<${ItemBar} game=${game} ui=${ui} onUseItem=${onUseItem} onCancel=${resetUi} />` : null}
          ${phase === 'action' ? html`<${BuildPanel} game=${game} ui=${ui} onPickType=${onPickType} onFacing=${onFacing} onConfirmBuild=${onConfirmBuild} onCancel=${resetUi} />` : null}

          <${LogPanel} log=${game.log} />
          <button class="btn-ghost small quit" onClick=${props.onQuit}>Quit to menu</button>
        </aside>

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
