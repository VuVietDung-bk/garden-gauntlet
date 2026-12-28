const timing = require('./campaign-timing');
/*
 * WebSocket message helpers: parse incoming JSON safely, and send typed messages.
 * The message vocabulary (create_room / join_room / intent / state / …) is defined in
 * ONLINE_PLAN.md §5; rooms.js and gameloop.js (added in later steps) produce/consume it.
 */

// Parse a raw WS frame into a message object, or return null if it is not valid JSON
// with a string `t` (message type). Never throws — bad input just becomes null.
function parse(raw) {
  var msg;
  try { msg = JSON.parse(raw); } catch (e) { return null; }
  if (!msg || typeof msg.t !== 'string') return null;
  return msg;
}

// Send a typed message to one socket. `t` is the type; `payload` is merged in.
function send(ws, t, payload) {
  if (!ws || ws.readyState !== 1 /* OPEN */) return;
  var msg = { t: t };
  if (payload) for (var k in payload) if (payload.hasOwnProperty(k)) msg[k] = payload[k];
  const traceId = timing.active();
  if (traceId) msg.traceId = traceId;
  try {
    const payload = JSON.stringify(msg);
    if (traceId) timing.frame(t, Buffer.byteLength(payload));
    ws.send(payload);
  } catch (e) { /* socket closing; ignore */ }
}

// Convenience for the standard error reply (see §5.3: rejected intents).
function error(ws, code, msg) { send(ws, 'error', { code: code, msg: msg || code }); }

module.exports = { parse: parse, send: send, error: error };
