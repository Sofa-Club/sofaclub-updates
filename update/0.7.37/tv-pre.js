/* Sofa Club TV layer, part 1: runs before the shared UI script.
   Exposes window.taeflix (the same API the Mac app has) backed by the Android app's TaeTV bridge.
   Only "updates" is provided: downloads, Cast and the Mac players stay hidden on TV. */
(function(){
  "use strict";
  if (!window.TaeTV) return;                 // opened in a normal browser: do nothing
  document.documentElement.classList.add("tv");
  window.TF_TV = true;                       // the account login labels this device as a TV
  if (window.TaeTV.qr) window.TF_QR = (text) => window.TaeTV.qr(String(text));   // QR for "sign in with your phone" (app 1.1+)
  const waits = {};
  let n = 0;
  window.__tvCb = (id, res) => { const f = waits[id]; delete waits[id]; if (f) f(res); };
  const call = (method) => new Promise(resolve => { const id = "c" + (++n); waits[id] = resolve; window.TaeTV[method](id); });
  const updListeners = [];
  window.__tvUpdateAvailable = (u) => { window.__tvLastUpdate = u; updListeners.forEach(fn => { try{ fn(u); }catch(e){} }); };
  window.taeflix = {
    tv: true,
    updates: {
      check: () => call("checkUpdate"),
      install: () => call("installUpdate"),
      version: () => Promise.resolve(JSON.parse(window.TaeTV.version())),
      onAvailable: fn => { updListeners.push(fn); if (window.__tvLastUpdate) fn(window.__tvLastUpdate); }
    }
  };
})();
