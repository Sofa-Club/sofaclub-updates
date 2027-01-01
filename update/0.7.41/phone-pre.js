/* Sofa Club phone layer, part 1: runs before the shared UI script.
   Exposes window.taeflix (the same API the Mac app has) backed by the Android app's SofaPhone bridge. */
(function(){
  "use strict";
  const N = window.SofaPhone;
  if (!N) return;                             // opened in a normal browser: do nothing
  window.TF_APP_NAME = "Android app";         // how this device is named in the account's device list
  const root = document.documentElement;
  root.classList.add("tfweb", "touch", "android", "phoneapp");   // same layout classes as the phone web app (mobile.css)
  // status bar, navigation bar and camera cut-out sizes, from Android
  window.__phInsets = (t, r, b, l) => { for (const [k, v] of [["t", t], ["r", r], ["b", b], ["l", l]]) root.style.setProperty("--safe-" + k, v + "px"); };

  const waits = {};
  let n = 0;
  window.__phCb = (id, res) => { const f = waits[id]; delete waits[id]; if (f) f(res); };
  const call = method => new Promise(resolve => { const id = "c" + (++n); waits[id] = resolve; N[method](id); });

  const updFns = [];
  window.__phUpdateAvailable = u => { window.__phLastUpdate = u; updFns.forEach(fn => { try{ fn(u); }catch(e){} }); };

  const dlFns = [];
  let dlTimer = null;
  const dlList = () => { let l = []; try{ l = JSON.parse(N.downloads()); }catch(e){} watch(l); return l; };
  // while something is downloading, refresh the progress bars
  function watch(list){
    clearTimeout(dlTimer);
    if (list.some(d => d.state === "progressing")) dlTimer = setTimeout(() => { if (document.visibilityState === "visible") dlFns.forEach(fn => fn()); else watch(list); }, 1500);
  }

  const linkFns = [], early = [];
  window.__phLink = hash => {
    const m = String(hash).match(/^#(invite|party)=([A-Za-z0-9_-]+)$/);
    if (!m) return;
    const d = {kind: m[1], code: m[2]};
    linkFns.length ? linkFns.forEach(fn => fn(d)) : early.push(d);
  };

  window.taeflix = {
    phone: true,
    updates: {
      check: () => call("checkUpdate"),
      install: () => call("installUpdate"),
      version: () => Promise.resolve(JSON.parse(N.version())),
      onAvailable: fn => { updFns.push(fn); if (window.__phLastUpdate) fn(window.__phLastUpdate); }
    },
    downloads: {
      list: async () => dlList(),
      start: async (url, info) => JSON.parse(N.download(url, JSON.stringify(info || {}))),   // phone.js adds what the Downloads page needs
      cancel: async id => { N.removeDownload(String(id)); dlFns.forEach(fn => fn()); },
      remove: async id => N.removeDownload(String(id)),
      onUpdate: fn => dlFns.push(fn)
    },
    onDeepLink: fn => { linkFns.push(fn); early.splice(0).forEach(fn); }
  };
})();
