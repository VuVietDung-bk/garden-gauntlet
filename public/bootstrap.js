(function () {
  'use strict';

  var requests = new Map();
  function script(path, global) {
    if (window[global]) return Promise.resolve();
    if (!requests.has(path)) {
      var promise = new Promise(function(resolve, reject) {
        var tag = document.createElement('script');
        tag.src = path;
        tag.onload = function() {
          if (window[global]) resolve();
          else { tag.remove(); reject(new Error(path)); }
        };
        tag.onerror = function() { tag.remove(); reject(new Error(path)); };
        document.head.appendChild(tag);
      }).catch(function(error) { requests.delete(path); throw error; });
      requests.set(path, promise);
    }
    return requests.get(path);
  }

  window.GGBoot = { script: script };
  var message = document.getElementById('boot-message');
  var retry = document.getElementById('boot-retry');
  function start() {
    retry.hidden = true;
    message.textContent = 'Opening Garden Gauntlet…';
    Promise.all([
      script('/game/react.js', 'React').then(function() { return script('/game/react-dom.js', 'ReactDOM'); }),
      script('/game/htm.js', 'htm'),
      script('/game/data.js', 'GGData'),
      script('/game/appearance.js', 'GGAppearance')
    ]).then(function() { return script('/app.js', 'GGAppReady'); }).catch(function() {
      message.textContent = 'Garden Gauntlet could not open. Check your connection and try again.';
      retry.hidden = false;
    });
  }
  retry.addEventListener('click', start);
  start();
})();
