/*
 * Garden Gauntlet — browser WebSocket client for online play (ONLINE_PLAN.md §2.2).
 * A thin transport over /ws: connect, send typed messages, and fan incoming messages out to
 * any number of listeners (App owns the lobby, the Game owns errors). The engine still lives
 * in the client for LOCAL hotseat; online, the client only sends intents and renders the state
 * the authoritative server broadcasts.
 */
(function (root) {
  'use strict';

  function defaultUrl() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function GGNet(url) {
    this.url = url || defaultUrl();
    this.ws = null;
    this.status = 'closed';        // closed | connecting | open
    this.listeners = [];
    this.queue = [];               // messages sent before the socket opens
  }

  GGNet.prototype.connect = function () {
    var self = this;
    this.status = 'connecting';
    return new Promise(function (resolve, reject) {
      var ws;
      try { ws = new WebSocket(self.url); } catch (e) { self.status = 'closed'; reject(e); return; }
      self.ws = ws;
      ws.onopen = function () {
        self.status = 'open';
        self.queue.forEach(function (m) { ws.send(m); });
        self.queue = [];
        self.emit({ t: '_open' });
        resolve();
      };
      ws.onmessage = function (e) {
        var msg; try { msg = JSON.parse(e.data); } catch (err) { return; }
        self.emit(msg);
      };
      ws.onclose = function () { self.status = 'closed'; self.emit({ t: '_closed' }); };
      ws.onerror = function () { self.emit({ t: '_error' }); if (self.status === 'connecting') reject(new Error('ws connect failed')); };
    });
  };

  // Register a listener; returns an unsubscribe function.
  GGNet.prototype.on = function (fn) {
    var self = this;
    this.listeners.push(fn);
    return function () { var i = self.listeners.indexOf(fn); if (i >= 0) self.listeners.splice(i, 1); };
  };

  GGNet.prototype.emit = function (msg) {
    this.listeners.slice().forEach(function (fn) { try { fn(msg); } catch (e) { /* a listener throwing must not kill the socket */ } });
  };

  GGNet.prototype.send = function (obj) {
    var s = JSON.stringify(obj);
    if (this.ws && this.status === 'open') this.ws.send(s);
    else this.queue.push(s);       // flushed on open
  };

  // Convenience wrappers matching the server protocol (§5.1).
  GGNet.prototype.createRoom = function (opts) { this.send(Object.assign({ t: 'create_room' }, opts)); };
  GGNet.prototype.joinRoom = function (opts) { this.send(Object.assign({ t: 'join_room' }, opts)); };
  GGNet.prototype.lobbySet = function (opts) { this.send(Object.assign({ t: 'lobby_set', aiLevelVersion: root.GGData.AI_LEVEL_VERSION, clientAiLevelVersion: root.GGData.AI_LEVEL_VERSION }, opts)); };
  GGNet.prototype.lobbyConfig = function (opts) { this.send(Object.assign({ t: 'lobby_config' }, opts)); };
  GGNet.prototype.start = function () { this.send({ t: 'start' }); };
  GGNet.prototype.createCampaign = function (opts) { this.send(Object.assign({ t: 'create_campaign' }, opts)); };
  GGNet.prototype.restartCampaign = function () { this.send({ t: 'campaign_restart' }); };
  GGNet.prototype.retryCampaignResult = function () { this.send({ t: 'campaign_retry_result' }); };
  GGNet.prototype.campaignReady = function (ready, revision) { this.send({ t:'campaign_ready', ready:ready, revision:revision }); };
  GGNet.prototype.campaignConfig = function (stageId, challengeIds) { this.send({t:'campaign_config',stageId:stageId,challengeIds:challengeIds}); };
  GGNet.prototype.campaignStart = function (revision) { this.send({t:'campaign_start',revision:revision}); };
  GGNet.prototype.campaignReorder = function (fromSlot,toSlot) { this.send({t:'campaign_reorder',fromSlot:fromSlot,toSlot:toSlot}); };
  GGNet.prototype.intent = function (a) {
    if (this.status !== 'open' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(Object.assign({ t: 'intent' }, a)));
    return true;
  };
  GGNet.prototype.spectate = function (opts) { this.send(Object.assign({ t: 'spectate' }, opts)); };
  GGNet.prototype.exportMatch = function () {
    if (this.status !== 'open' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: 'export_match' }));
    return true;
  };
  GGNet.prototype.unspectate = function () { this.send({ t: 'unspectate' }); };
  GGNet.prototype.leave = function () { this.send({ t: 'leave' }); };
  GGNet.prototype.kick = function (opts) { this.send(Object.assign({ t: 'kick' }, opts)); };
  GGNet.prototype.reorder = function (opts) { this.send(Object.assign({ t: 'reorder' }, opts)); };
  GGNet.prototype.close = function () { if (this.ws) { try { this.ws.close(); } catch (e) {} } };

  root.GGNet = GGNet;
})(window);
