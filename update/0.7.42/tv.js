/* Sofa Club TV layer, part 2: runs after the shared UI script (index.html, same file as the Mac app).
   - Remote control: D-pad moves focus between anything clickable, OK clicks, Back goes back.
   - Playback goes to the native Fire TV player (ExoPlayer + FFmpeg, plays Dolby/DTS/MKV with sound).
   - Progress, "Continue watching", watched marks, intro learning and Year in review stay in the shared UI data.
   It only overrides globals by name, so index.html stays identical across Mac, web and TV. */
(function(){
  "use strict";
  if (!window.TaeTV) return;
  const TV = window.TaeTV;
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* ---------------- make every clickable thing reachable with the remote ---------------- */
  const NATIVE = /^(BUTTON|A|INPUT|SELECT|TEXTAREA|LABEL|OPTION)$/;
  if (typeof window.el === "function"){
    const _el = window.el;
    window.el = function(tag, attrs){
      const e = _el.apply(this, arguments);
      if (attrs && attrs.onclick && !NATIVE.test(e.tagName) && !e.hasAttribute("tabindex")) e.tabIndex = 0;
      if (attrs && attrs.onmouseenter) e.__tvEnter = attrs.onmouseenter;      // hover prefetch on focus
      return e;
    };
  }
  // Anything with a click role that was created some other way
  const CLICKY = ".card,.pcard,.tcard,.ep,.stream:not(.dis),.chip[role=button],[data-click]";
  const tagClickables = (root) => {
    const list = $$(CLICKY, root);
    if (root.matches && root.matches(CLICKY)) list.push(root);
    list.forEach(e => { if (!e.hasAttribute("tabindex") && !NATIVE.test(e.tagName)) e.tabIndex = 0; });
  };
  new MutationObserver(muts => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) tagClickables(n);
    scheduleAutofocus();
  }).observe(document.body, {childList:true, subtree:true});
  tagClickables(document);

  /* ---------------- spatial navigation ---------------- */
  const SEL = 'button,a[href],input:not([type=hidden]),select,textarea,[tabindex]';
  const isText = e => e && ((e.tagName === "INPUT" && /^(text|search|password|url|email|number|tel)$/i.test(e.type || "text")) || e.tagName === "TEXTAREA");
  // Focus stays inside the top overlay: a dialog (.modal), the sign-in screen (.tfgate), or any
  // full-screen fixed layer that has buttons in it.
  function scope(){
    const vw = innerWidth, vh = innerHeight;
    const layers = $$(".modal,.tfgate,body > *").filter(m => {
      if (!m.isConnected || !m.getClientRects().length) return false;
      if (m.matches(".modal,.tfgate")) return true;
      const cs = getComputedStyle(m);
      if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden") return false;
      const r = m.getBoundingClientRect();
      return r.width * r.height > vw * vh * 0.6 && !!m.querySelector(SEL);
    });
    if (!layers.length) return document.body;
    const z = m => parseInt(getComputedStyle(m).zIndex) || 0;
    return layers.reduce((a, b) => (z(b) >= z(a) ? b : a));
  }
  function usable(e){
    if (e.disabled || e.tabIndex < 0 || e.closest("[inert]")) return false;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(e);
    return cs.visibility !== "hidden" && cs.pointerEvents !== "none" && +cs.opacity !== 0;
  }
  const candidates = () => $$(SEL, scope()).filter(usable);

  function pick(dir, from){
    const a = from.getBoundingClientRect();
    const acx = a.left + a.width / 2, acy = a.top + a.height / 2;
    let best = null, bestScore = Infinity, bestAligned = null, bestAlignedScore = Infinity;
    for (const e of candidates()){
      if (e === from || e.contains(from) || from.contains(e)) continue;
      const b = e.getBoundingClientRect();
      const bcx = b.left + b.width / 2, bcy = b.top + b.height / 2;
      let primary, cross, overlap, score;
      if (dir === "right" || dir === "left"){
        if (dir === "right" ? bcx <= acx + 1 || b.right <= a.right - 1 : bcx >= acx - 1 || b.left >= a.left + 1) continue;
        primary = dir === "right" ? Math.max(0, b.left - a.right) : Math.max(0, a.left - b.right);
        overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        cross = overlap > 0 ? 0 : -overlap;
        score = primary + cross * 4 + Math.abs(bcy - acy) * 0.3;
      } else {
        if (dir === "down" ? bcy <= acy + 1 || b.bottom <= a.bottom - 1 : bcy >= acy - 1 || b.top >= a.top + 1) continue;
        primary = dir === "down" ? Math.max(0, b.top - a.bottom) : Math.max(0, a.top - b.bottom);
        overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        cross = overlap > 0 ? 0 : -overlap;
        score = primary * 1.2 + cross * 2 + Math.abs(bcx - acx) * 0.15;
        // stay in the side menu when moving up/down inside it
        if (!!from.closest("nav") !== !!e.closest("nav")) score += 5000;
      }
      if (score < bestScore){ bestScore = score; best = e; }
      // something in the same row (or column) always beats a closer item diagonally
      if (overlap > 0 && score < bestAlignedScore){ bestAlignedScore = score; bestAligned = e; }
    }
    return bestAligned || best;
  }

  function firstIn(root){
    const vh = innerHeight;
    const list = $$(SEL, root).filter(usable).filter(e => !e.closest("nav") || root.tagName === "NAV");
    const onScreen = list.filter(e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < vh; });
    const pool = onScreen.length ? onScreen : list;
    // prefer the big Watch / Play button, then the first poster, over the search bar
    return pool.find(e => e.closest("[class*=hero]") && e.matches(".btn,button")) || pool.find(e => !e.closest(".top")) || pool[0] || null;
  }

  function scrollParentX(e){
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement){
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 2) return p;
    }
    return null;
  }
  function scrollParentY(e){
    for (let p = e.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement){
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 2) return p;
    }
    return null;
  }
  function reveal(e){
    const px = scrollParentX(e);
    if (px){
      const r = e.getBoundingClientRect(), pr = px.getBoundingClientRect(), pad = Math.min(80, pr.width * 0.08);
      if (r.left < pr.left + pad) px.scrollBy({left: r.left - pr.left - pad, behavior:"smooth"});
      else if (r.right > pr.right - pad) px.scrollBy({left: r.right - pr.right + pad, behavior:"smooth"});
    }
    if (e.closest("nav")) return;
    const py = scrollParentY(e);
    if (py){
      const r0 = e.getBoundingClientRect(), pr = py.getBoundingClientRect();
      if (r0.top < pr.top + 20 || r0.bottom > pr.bottom - 20) py.scrollBy({top: (r0.top + r0.height / 2) - (pr.top + pr.height / 2), behavior:"auto"});
      if (py.closest(".modal")) return;
    }
    const r = e.getBoundingClientRect();
    const vh = innerHeight;
    if (r.top < vh * 0.15 || r.bottom > vh * 0.88){
      const target = r.height > vh * 0.6 ? r.top - 40 : (r.top + r.height / 2) - vh * 0.5;
      window.scrollBy({top: target, behavior:"smooth"});
    }
  }

  function focusEl(e){
    if (!e) return false;
    const prev = document.activeElement;
    try{ e.focus({preventScroll:true}); }catch(x){ e.focus(); }
    reveal(e);
    if (prev && prev.__tvLeave) prev.__tvLeave();
    return true;
  }
  document.addEventListener("focusin", (ev) => {
    const e = ev.target;
    if (e.__tvEnter){ try{ e.__tvEnter(); }catch(x){} }
    lastFocus = e;
    if (isText(e)){ lastText = e; showHint(); } else hideHint();
  });
  let lastFocus = null, lastText = null;

  function needsFocus(){
    const a = document.activeElement;
    return !a || a === document.body || a === document.documentElement || !a.isConnected || !scope().contains(a) || !usable(a);
  }
  let afT = 0;
  function scheduleAutofocus(){
    clearTimeout(afT);
    afT = setTimeout(() => {
      if (!needsFocus()) return;
      if (restoreSaved()) return;
      const s = scope();
      focusEl(firstIn(s === document.body ? (document.getElementById("main") || s) : s) || firstIn(s));
    }, 120);
  }

  function move(dir){
    if (needsFocus()){
      const s = scope();
      return focusEl(firstIn(s === document.body ? document.getElementById("main") : s) || firstIn(s));
    }
    const next = pick(dir, document.activeElement);
    if (next) return focusEl(next);
    if (dir === "up" && !document.activeElement.closest("nav")) window.scrollTo({top:0, behavior:"smooth"});
    return false;
  }

  window.addEventListener("keydown", (e) => {
    const dir = {ArrowUp:"up", ArrowDown:"down", ArrowLeft:"left", ArrowRight:"right"}[e.key];
    const a = document.activeElement;
    if (!dir){
      if ((e.key === "Enter" || e.key === " ") && a && a !== document.body){
        if ((a.tagName === "INPUT" && /^(checkbox|radio)$/i.test(a.type)) || (!NATIVE.test(a.tagName) && a.tabIndex >= 0)){
          e.preventDefault(); e.stopPropagation(); a.click();
        }
      }
      return;
    }
    if (isText(a) && (dir === "left" || dir === "right")){
      try{
        const atStart = a.selectionStart === 0 && a.selectionEnd === 0;
        const atEnd = a.selectionStart === a.value.length;
        if ((dir === "left" && !atStart) || (dir === "right" && !atEnd)) return;   // move the caret
      }catch(x){}
    }
    if (a && a.type === "range" && (dir === "left" || dir === "right")) return;
    e.preventDefault(); e.stopPropagation();
    move(dir);
  }, true);

  /* remember where focus was before playing, to put it back afterwards */
  let saved = null;
  function describe(e){
    if (!e || e === document.body) return null;
    const same = $$(e.tagName + (e.className ? "." + String(e.className).trim().split(/\s+/).join(".") : ""));
    return {tag:e.tagName, cls:e.className, text:(e.textContent || "").trim().slice(0, 60), idx:same.indexOf(e), y:scrollY};
  }
  function restoreSaved(){
    if (!saved) return false;
    const s = saved; saved = null;
    const list = $$(s.tag + (s.cls ? "." + String(s.cls).trim().split(/\s+/).join(".") : "")).filter(usable);
    const m = list.find(e => (e.textContent || "").trim().slice(0, 60) === s.text) || list[s.idx];
    if (!m) return false;
    window.scrollTo({top:s.y});
    focusEl(m);
    return true;
  }

  /* ---------------- Back / Menu / Search keys (called by the Android app) ---------------- */
  window.__tvBack = function(){
    const a = document.activeElement;
    const layer = scope();
    if (layer !== document.body && !layer.matches(".modal")) return false;   // sign-in screen: Back twice exits
    const modal = layer !== document.body ? layer : null;
    if (modal){
      if (!document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}))){ scheduleAutofocus(); return true; }     // the dialog went one step back by itself
      if (modal.isConnected){ const c = $$("button", modal).find(b => /^(cancel|close|no|not now|later)$/i.test(b.textContent.trim())); if (c) c.click(); else modal.remove(); }
      scheduleAutofocus();
      return true;
    }
    const upd = document.querySelector(".updbar");
    if (upd && upd.contains(a)){ upd.remove(); scheduleAutofocus(); return true; }
    if (typeof route !== "undefined" && route.name && route.name !== "home" && !(route.name === "profiles" && !sessionStorage.getItem("tf_picked"))){
      if (history.length > 1) history.back(); else go("home");
      return true;
    }
    if (a && !a.closest("nav")){
      focusEl(document.querySelector("nav button.active") || document.querySelector("nav button"));
      return true;
    }
    return false;
  };
  window.__tvMenu = function(){
    const a = document.activeElement;
    return isText(a) ? "text" : "";
  };
  window.__tvSearch = function(){
    if (typeof go === "function") go("search", {q:""});
    setTimeout(() => { const i = document.querySelector(".top input"); if (i) focusEl(i); }, 250);
  };
  window.__tvInsert = function(text){
    const t = (lastText && lastText.isConnected) ? lastText : (isText(document.activeElement) ? document.activeElement : null);
    if (!t){ toast("Select a text box on the TV first, then press ☰"); return; }
    const setter = Object.getOwnPropertyDescriptor(t.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set;
    setter.call(t, String(text).trim());
    t.dispatchEvent(new Event("input", {bubbles:true}));
    t.dispatchEvent(new Event("change", {bubbles:true}));
    focusEl(t);
    toast("Typed from your phone ✓");
  };

  /* hint shown while a text box is selected */
  let hint = null;
  function showHint(){
    if (!hint){ hint = document.createElement("div"); hint.className = "tvhint"; hint.innerHTML = "<b>OK</b> to type &nbsp;·&nbsp; <b>☰</b> to type from your phone"; }
    document.body.append(hint);
  }
  function hideHint(){ if (hint) hint.remove(); }

  /* ---------------- playback: native player ---------------- */
  window.prefPlayer = () => "builtin";               // never the Mac's IINA/VLC
  if (typeof streamInfo === "function"){
    const _si = window.streamInfo;
    window.streamInfo = function(s){ const r = _si(s); r.inApp = true; r.dolbyTv = r.dolby; r.dolby = false; return r; };   // the TV player has sound for Dolby/DTS
  }
  let cur = null;
  const subLangCode = () => (LS.get("subLang", "eng") || "eng").toLowerCase();
  // Online subtitles, asked for as soon as an episode's or film's streams are on screen, so pressing one doesn't wait for them
  const subWaits = new Map();
  function subsFor(type, videoId){
    const k = type + "/" + videoId;
    if (!subWaits.has(k)){
      if (subWaits.size > 20) subWaits.clear();
      subWaits.set(k, fetchSubtitleList(type, videoId).then(l => { if (!l.length) subWaits.delete(k); return l; }, () => { subWaits.delete(k); return []; }));
    }
    return subWaits.get(k);
  }
  if (typeof loadStreams === "function"){
    const _ls = window.loadStreams;
    window.loadStreams = function(box, type, videoId){ try{ subsFor(type, videoId); }catch(e){} return _ls.apply(this, arguments); };
  }
  // The sound picked for a show, per profile: the next episode starts with it
  const audioKey = id => (typeof activeProfile !== "undefined" ? activeProfile : "") + "/" + id;
  window.TF_TV_SOUND = true;                           // Settings can offer a language for everything else
  const audioPicks = () => { try{ return JSON.parse(localStorage.getItem("tvaudio")) || {}; }catch(e){ return {}; } };
  async function tvOpenPlayer(o){
    const {url, title, meta, videoId, type, info} = o;
    const lib = library[meta.id];
    const resumeAt = lib && lib.progress && lib.progress.videoId === videoId && lib.progress.t > 30 && (!lib.progress.d || lib.progress.t < lib.progress.d - 60) ? lib.progress.t : 0;
    const isEpisode = !!(type === "series" && meta.videos && meta.videos.length);
    const eps = isEpisode ? meta.videos.filter(v => v.id && (v.season || 0) > 0 && (v.id === videoId || !(Date.parse(v.released) > Date.now()))).sort((a, b) => (a.season - b.season) || ((a.episode || a.number || 0) - (b.episode || b.number || 0))) : [];
    const epIdx = eps.findIndex(v => v.id === videoId);
    const nextEp = epIdx >= 0 ? eps[epIdx + 1] || null : null;
    saved = describe(document.activeElement);
    toast("Opening…", 1500);
    // online subtitles (OpenSubtitles etc.), preferred language first; embedded ones are read by the player
    let subs = [];
    try{ subs = await Promise.race([subsFor(type, videoId), new Promise(r => setTimeout(() => r([]), 3500))]) || []; }catch(e){}
    const pref = langName(subLangCode());
    const per = {};
    const count = {};
    subs.forEach(s => { const k = langName(s.lang); count[k] = (count[k] || 0) + 1; });
    subs = subs.slice().sort((a, b) => (langName(a.lang) === pref ? -1 : 0) - (langName(b.lang) === pref ? -1 : 0))
      .map(s => { const k = langName(s.lang), n = per[k] = (per[k] || 0) + 1; return {n, url:s.url, lang:s.lang || "", label:k + (count[k] > 1 ? " " + n : "")}; })
      .filter(s => s.n <= 3).slice(0, 18).map(({url, lang, label}) => ({url, lang, label}));
    cur = {url, title, meta, videoId, type, info, nextEp, resumeAt};
    try{ localStorage.setItem("tvcur", JSON.stringify(cur)); }catch(e){}   // survives the page being reloaded while the player runs
    if (!library[meta.id]){ library[meta.id] = {id:meta.id, type, name:meta.name, poster:meta.poster, added:Date.now()}; saveLib(); }
    TV.play(JSON.stringify({
      url, title, resumeAt, isEpisode, subs,
      subAuto: wantSubs(meta), subLang: subLangCode(),
      subSize: LS.get("subSize", "m"), subColor: LS.get("subColor", "white"), subBg: LS.get("subBg", "box"),
      autoplay: LS.get("autoplay", true), follows: !!o.follows, matchRate: LS.get("tvMatchRate", false),
      audioLang: audioPicks()[audioKey(meta.id)] || LS.get(isAnimeMeta(meta) ? "audioLangAnime" : "audioLang", null) || "",      // Settings › Viewing
      next: nextEp ? `S${nextEp.season}E${nextEp.episode ?? nextEp.number} · ${nextEp.name || nextEp.title || "Next episode"}` : null,
      introEnd: isEpisode ? Math.max(0, LS.raw.get("intro_" + meta.id, 0)) : 0,
      skipMode: isEpisode ? skipMode(meta.id) : undefined,                      // Options in the player can change it (app 1.10+)
      external: LS.get("tvPlayer", "builtin") === "external", videoId
    }));
    const mine = cur;
    if (TV.who) whoNative(mine, () => cur === mine, d => TV.who(d));      // the cast, for when it's paused (app 1.6+)
  }
  window.openPlayer = tvOpenPlayer;

  const current = () => { if (!cur) try{ cur = JSON.parse(localStorage.getItem("tvcur") || "null"); }catch(e){} return cur; };
  window.__tvProgress = function(t, d, watched){
    const c = current(); if (!c || !d || typeof library === "undefined") return;
    const now = Date.now();
    const item = library[c.meta.id] || {id:c.meta.id, type:c.type, name:c.meta.name, poster:c.meta.poster, added:now};
    item.progress = {videoId:c.videoId, t, d, at:now};
    if (t / d > 0.9 || creditsRoll(c.skips, t, d)){ item.watched = item.watched || {}; item.watched[c.videoId] = now; }
    if (c.meta.genres && !item.genres) item.genres = (c.meta.genres || []).slice(0, 4);
    library[c.meta.id] = item; saveLib();
    if (watched > 0 && typeof addWatchTime === "function") addWatchTime(c.meta, c.type, Math.min(watched, 60));
  };
  window.__tvIntro = function(sec){ const c = current(); if (c) learnIntro(c.meta.id, sec); };
  // The player says how long the episode is, and gets back where its intro and credits are and what to skip by itself (app 1.10+)
  window.TF_AUTOSKIP = () => !!TV.skips && LS.get("tvPlayer", "builtin") !== "external";
  window.__tvSkipMode = m => { const c = current(); if (c) setSkipMode(c.meta.id, m); };
  window.__tvLength = async function(sec){
    const c = current(); if (!c || c.type !== "series" || !TV.skips) return;
    const k = await findSkips(c.videoId, null, {meta:c.meta, type:c.type, duration:sec}).catch(() => null);
    if (!k || cur !== c) return;
    c.skips = k; TV.skips(JSON.stringify({...k, id:c.videoId, mode:skipMode(c.meta.id)}));
  };
  window.__tvSub = (k, v) => LS.set(k, v);              // subtitle look changed in the player
  window.__tvPicked = function(what, lang){
    const c = current(); if (!c) return;
    if (what === "audio"){
      const all = audioPicks(), k = audioKey(c.meta.id);
      delete all[k]; if (lang) all[k] = lang;                 // newest last
      const keys = Object.keys(all); keys.slice(0, Math.max(0, keys.length - 200)).forEach(x => delete all[x]);
      localStorage.setItem("tvaudio", JSON.stringify(all));
    } else if (lang === "off") LS.set("subAuto", false);        // same as picking subtitles in the Mac app
    else { LS.set("subAuto", true); if (lang) LS.set("subLang", lang); }
  };
  // Finds the next episode's stream and subtitles: early, when the "Up next" card shows, or when Next is pressed.
  let ready = null;
  const target = c => c && (c.pick || c.nextEp);       // pick: chosen from the list of episodes
  function findNext(c, v){
    if (ready && ready.id === v.id) return ready.best;
    const mine = ready = {id:v.id};
    subsFor(c.type, v.id);
    return mine.best = fetchBestStream(c.type, v.id, c.info, c.meta).catch(() => null).then(b => { if (!b && ready === mine) ready = null; return b; });
  }
  window.__tvPrepareNext = function(){ const c = current(); if (c && c.nextEp && !c.pick) findNext(c, c.nextEp); };
  // The player keeps going while this looks, and only closes if there is something to play
  window.__tvFindNext = async function(id){
    const c = current(), v = c && (c.pick = id ? (c.meta.videos || []).find(x => x.id === id) || null : null) || c && !id && c.nextEp;
    const best = v ? await findNext(c, v) : null;
    if (c && target(c) !== v && v) return;                  // another one was picked meanwhile
    if (!best && c) c.pick = null;
    TV.nextReady(!!best);
  };
  // The list of episodes in the player asks for this when a video starts (app 1.7+)
  window.__tvEpisodes = function(){
    const c = current(), seasons = c && c.type === "series" && episodeChoices(c.meta, c.videoId);
    if (seasons && TV.episodes) TV.episodes(JSON.stringify({id:c.videoId, seasons}));
  };
  window.__tvDone = async function(reason){
    const c = current();
    if (reason !== "next") cur = null;                     // closed: nothing left to send it
    if (window.TFAccount && TFAccount.flush) try{ TFAccount.flush(); }catch(e){}      // other devices can pick up from here
    const v = target(c);
    if (reason === "next" && v){
      if (!ready) toast("Finding a stream for the next episode…", 4000);
      const best = await findNext(c, v);
      if (current() !== c) return;            // something else was opened meanwhile
      ready = null;
      if (!best){ c.pick = null; toast("No stream found for that episode", 4000); return; }
      const ttl = `${c.meta.name} · S${v.season}E${v.episode ?? v.number} ${v.name || v.title || ""}`;
      return tvOpenPlayer({url:best.s.url, title:ttl, meta:c.meta, videoId:v.id, type:c.type, stream:best.s, info:best.info, follows:true});
    }
    if (reason === "error") toast("That stream didn't play. Try another one (⚡ cached ones start fastest).", 5000);
    if (reason === "external") toast("Playing in your other player app");
    if (typeof route !== "undefined" && (route.name === "home" || route.name === "detail")) render();
    scheduleAutofocus();
  };

  /* ---------------- settings: TV player options instead of the Mac ones ---------------- */
  if (typeof renderSettings === "function"){
    const _rs = window.renderSettings;
    window.renderSettings = function(){
      const r = _rs.apply(this, arguments);
      try{
        const panel = $$("#main .panel").find(p => { const h = p.querySelector("h2"); return h && h.textContent.trim() === "Player"; });
        if (panel){
          const sel = el("select", {},
            [["builtin", "Sofa Club player (recommended): plays MKV, 4K/HDR, Dolby and DTS with sound"], ["external", "Another app on this Fire TV (VLC, Kodi, MX Player…)"]]
              .map(([v, t]) => el("option", {value:v, text:t, selected:LS.get("tvPlayer", "builtin") === v ? "selected" : null})));
          sel.addEventListener("change", () => { LS.set("tvPlayer", sel.value); toast("Saved"); });
          const auto = el("input", {type:"checkbox", checked:LS.get("autoplay", true) ? "" : null, style:{padding:0}, onchange:e => LS.set("autoplay", e.target.checked)});
          const match = el("input", {type:"checkbox", checked:LS.get("tvMatchRate", false) ? "" : null, style:{padding:0}, onchange:e => LS.set("tvMatchRate", e.target.checked)});
          panel.replaceChildren(
            el("h2", {style:{marginTop:0}, text:"Player"}),
            el("p", {class:"muted", text:"The Sofa Club player uses the Fire TV's hardware decoder. Dolby Digital, DD+, Atmos, TrueHD and DTS go straight to your TV or soundbar when it supports them, and are converted when it doesn't, so there's always sound. Subtitles from the subtitles addon and inside the file are both offered (CC button)."}),
            el("div", {class:"formrow"}, sel),
            el("label", {style:{display:"flex", gap:"10px", alignItems:"center", marginTop:"10px"}}, auto, el("span", {text:"Auto-play the next episode"})),
            el("label", {style:{display:"flex", gap:"10px", alignItems:"center", marginTop:"10px"}}, match, el("span", {text:"Match the TV to the film's frame rate (smoother motion; the screen goes black for a moment when a film starts)"})),
            el("p", {class:"muted", style:{fontSize:"13px", marginTop:"12px"}, text:"Remote: OK pauses, ◀ ▶ skip 10 s (hold to go faster), ⏪ ⏩ skip 30 s, ▲ ▼ show the controls, Back closes. Sleep timer and picture size are under Options, top right. With Alexa you can say pause, play, rewind 2 minutes or next."}));
        }
        main.append(el("div", {class:"panel", style:{marginTop:"14px"}},
          el("h2", {style:{marginTop:0}, text:"Play from your phone"}),
          el("p", {class:"muted", style:{margin:0}, text:"Keep Sofa Club open here. In the Android phone app, start a video, tap Cast and pick this TV. The first time, press Allow on the TV. Your phone must be on the same Wi-Fi."})));
        main.append(el("div", {class:"panel", style:{marginTop:"14px"}},
          el("h2", {style:{marginTop:0}, text:"Typing on the TV"}),
          el("p", {class:"muted", style:{marginTop:0}, text:"Select any text box (like a search or a password) and press ☰ on the remote. Scan the code with your phone and paste it there: it's typed straight into the TV."}),
          el("button", {class:"btn ghost", text:"Type from my phone", onclick:() => { if (lastText && lastText.isConnected) TV.phoneKeyboard(); else toast("Select a text box first, then press ☰ on the remote"); }})));
      }catch(e){}
      return r;
    };
  }

  /* ---------------- updates: show the banner when the app finds one ---------------- */
  window.taeflix.updates.onAvailable(u => { if (typeof showUpdateBanner === "function") { showUpdateBanner(u); const b = document.querySelector(".updbar button"); if (b) setTimeout(() => focusEl(b), 200); } });

  /* links that would open a browser tab: hand them to the Fire TV (Silk) instead */
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    const h = a.getAttribute("href") || "";
    if (/^https?:/i.test(h) && !h.startsWith(location.origin)){ e.preventDefault(); TV.openUrl(h); }
    else if (/^(iina|vlc):/i.test(h)){ e.preventDefault(); }
  }, true);

  // re-render once so the page picks up the TV overrides (stream badges, settings)
  if (typeof render === "function") setTimeout(() => { try{ if (Array.isArray(addons) && addons.length) render(); }catch(e){} }, 0);
  scheduleAutofocus();
})();
