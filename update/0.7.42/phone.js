/* Sofa Club phone layer, part 2: runs after the shared UI script (index.html, same file as the Mac app).
   Playback goes to the native player (ExoPlayer + FFmpeg: MKV, HEVC, Dolby/DTS). Progress, watched marks, intro
   learning, stats and the watch party stay in the shared UI, which talks to the player through a stand-in object.
   It only overrides globals by name, so index.html stays identical across Mac, web, TV and phone. */
(function(){
  "use strict";
  const N = window.SofaPhone;
  if (!N) return;

  /* ---------------- playback ---------------- */
  const external = () => LS.get("phonePlayer", "builtin") === "external";
  window.prefPlayer = () => "builtin";                // never the Mac's IINA/VLC
  // app 1.8+ skips intros and credits by itself
  const shell = (() => { try{ return JSON.parse(N.version()).shell || 0; }catch(e){ return 0; } })();
  window.TF_AUTOSKIP = () => shell >= 10 && !external();
  const _streamInfo = window.streamInfo;
  window.streamInfo = function(s){ const r = _streamInfo(s); r.inApp = true; r.dolby = false; r.hevc = false; return r; };   // the native player handles these: no warnings

  let cur = null;                                     // what the native player has open
  const curKey = "phoneNow";
  const current = () => { if (!cur) try{ cur = JSON.parse(localStorage.getItem(curKey) || "null"); }catch(e){} return cur; };
  const subLang = () => (LS.get("subLang", "eng") || "eng").toLowerCase();

  // Audio and subtitles picked while watching are kept for the profile, anime apart from the rest (as in the Mac app).
  const audioKey = meta => isAnimeMeta(meta) ? "audioLangAnime" : "audioLang";
  function audioLang(meta){
    const saved = LS.get(audioKey(meta), null);
    if (saved) return saved;
    const name = LANG_NAMES[streamLang(isAnimeMeta(meta))];     // the language filter for streams
    return Object.keys(LANGS).find(c => c.length === 3 && LANGS[c] === name) || "";
  }
  window.__phPick = function(kind, lang){
    const c = current(); if (!c) return;
    if (kind === "audio"){ if (lang) LS.set(audioKey(c.meta), lang); return; }
    LS.set(isAnimeMeta(c.meta) ? "subAutoAnime" : "subAuto", lang !== null);
    if (lang) LS.set("subLang", lang);
  };

  /* The shared UI's `player` object, backed by the native player. `video` has the few <video> members the watch party uses. */
  function standIn(o){
    const s = {pos: o.resumeAt || 0, at: Date.now(), paused: false, rate: 1, ready: false};
    const ev = new EventTarget();
    const t = () => s.pos + (s.paused || !s.ready ? 0 : (Date.now() - s.at) / 1000 * s.rate);
    const video = {
      get paused(){ return s.paused; },
      get currentTime(){ return t(); }, set currentTime(v){ p.seekTo(v); },
      get playbackRate(){ return s.rate; }, set playbackRate(v){ s.rate = v; N.player("rate", String(v)); },
      get readyState(){ return s.ready ? 4 : 0; },
      play(){ s.at = Date.now(); s.paused = false; N.player("play", ""); return Promise.resolve(); },
      pause(){ s.pos = t(); s.paused = true; N.player("pause", ""); },
      addEventListener: ev.addEventListener.bind(ev), removeEventListener: ev.removeEventListener.bind(ev),
      removeAttribute(){}, load(){}
    };
    const p = {native: true, box: document.createElement("div"), video, t, engine: () => false,
      meta: o.meta, videoId: o.videoId, type: o.type, title: o.title, info: o.info, stream: o.stream, url: o.url,
      seekTo(sec){ s.pos = Math.max(0, sec); s.at = Date.now(); N.player("seek", String(s.pos)); },
      seekBy(d){ p.seekTo(t() + d); },
      save(){}, stopSubs(){}, kill(){}, toggleCc(){}, pip(){},
      state(pos, paused, rate, ready){
        const jumped = Math.abs(pos - t()) > 1.5, changed = paused !== s.paused || rate !== s.rate || jumped, first = ready && !s.ready;
        Object.assign(s, {pos, at: Date.now(), paused, rate, ready: ready || s.ready});
        if (first) ev.dispatchEvent(new Event("loadeddata"));
        else if (changed && s.ready) partyLocal();
      }};
    return p;
  }

  let opening = 0;
  async function openNative(o, inPlace){
    const {title, meta, videoId, type, info} = o;
    const my = ++opening;
    // a finished download: the shared UI hands over the Mac engine's address, which carries the file's path
    const local = String(o.url).match(/^http:\/\/127\.0\.0\.1:[^/]*\/local\?f=(.+)$/);
    const url = local ? decodeURIComponent(local[1]) : o.url;
    const lib = library[meta.id];
    const resumeAt = lib && lib.progress && lib.progress.videoId === videoId && lib.progress.t > 30 && (!lib.progress.d || lib.progress.t < lib.progress.d - 60) ? lib.progress.t : 0;
    const isEpisode = type === "series";
    const eps = isEpisode && meta.videos ? meta.videos.filter(v => v.id && (v.season || 0) > 0 && (v.id === videoId || !(Date.parse(v.released) > Date.now()))).sort((a, b) => (a.season - b.season) || ((a.episode || a.number || 0) - (b.episode || b.number || 0))) : [];
    const i = eps.findIndex(v => v.id === videoId);
    const saved = local && allDownloads().find(d => d.file === url);
    const nextEp = local ? saved && nextSaved(saved) : i >= 0 ? eps[i + 1] || null : null;
    if (!inPlace) toast("Opening…", 1500);
    // online subtitles, preferred language first; the ones inside the file are read by the player
    let subs = [];
    if (!offline()) try{ subs = await Promise.race([fetchSubtitleList(type, videoId), new Promise(r => setTimeout(() => r([]), 3500))]) || []; }catch(e){}
    if (my !== opening) return;                       // something else was opened meanwhile
    const pref = langName(subLang()), per = {};
    subs = subs.sort((a, b) => (langName(b.lang) === pref) - (langName(a.lang) === pref))
      .filter(s => { const k = langName(s.lang); per[k] = (per[k] || 0) + 1; return per[k] <= 3; }).slice(0, 18)
      .map(s => ({url: s.url, lang: s.lang || "", label: langName(s.lang)}));
    if (saved && saved.subs) subs = saved.subs.concat(subs.filter(s => !saved.subs.some(x => langName(x.lang) === langName(s.lang))));
    if (!library[meta.id]){ library[meta.id] = {id: meta.id, type, name: meta.name, poster: meta.poster, added: Date.now()}; saveLib(); }
    cur = {url, title, meta, videoId, type, info, stream: o.stream, nextEp, resumeAt};
    try{ localStorage.setItem(curKey, JSON.stringify(cur)); }catch(e){}    // survives the page being rebuilt while the player runs
    const ext = external() && !party.code && !local && !inPlace;
    if (!ext){ player = standIn(cur); party.open = false; }
    N.play(JSON.stringify({
      url, title, resumeAt, isEpisode, subs, inPlace: !!inPlace, external: ext, party: !!party.code,
      subAuto: isAnimeMeta(meta) && LS.get("subAutoAnime", null) !== null ? LS.get("subAutoAnime") : wantSubs(meta), subLang: subLang(),
      audioLang: audioLang(meta),
      subSize: LS.get("subSize", "m"), subColor: LS.get("subColor", "white"), subBg: LS.get("subBg", "box"),
      autoplay: LS.get("autoplay", true),
      next: nextEp ? `S${nextEp.season}E${nextEp.episode ?? nextEp.number} · ${nextEp.name || nextEp.title || "Next episode"}` : null,
      poster: safeUrl(meta.poster) || "",             // shown on the TV and the lock screen when casting
      introEnd: isEpisode ? Math.max(0, LS.raw.get("intro_" + meta.id, 0)) : 0, videoId,
      skipMode: isEpisode ? skipMode(meta.id) : undefined              // the player's settings can change it (app 1.8+)
    }));
    const mine = cur;
    if (!ext) whoNative(mine, () => cur === mine, d => N.player("who", d));      // the cast, for when it's paused (app 1.3+)
    if (!ext) partyPlayerOpened();
  }
  // when a party member switches title, swap the video in the open player
  window.openPlayer = o => openNative(o, !!(party.remoteLoad && player && player.native));
  // the shared UI closes its player on every page change; the native one keeps going (picture-in-picture)
  window.closePlayer = function(){};

  window.__phState = (pos, paused, rate, ready) => { if (player && player.native) player.state(pos, paused, rate, ready); };
  window.__phProgress = function(t, d, watched){
    const c = current(); if (!c || !d) return;
    const now = Date.now();
    const item = library[c.meta.id] || {id: c.meta.id, type: c.type, name: c.meta.name, poster: c.meta.poster, added: now};
    item.progress = {videoId: c.videoId, t, d, at: now};
    if (t / d > 0.9 || creditsRoll(c.skips, t, d)){ item.watched = item.watched || {}; item.watched[c.videoId] = now; }
    if (c.meta.genres && !item.genres) item.genres = c.meta.genres.slice(0, 4);
    library[c.meta.id] = item; saveLib();
    if (watched > 0) addWatchTime(c.meta, c.type, Math.min(watched, 60));
  };
  window.__phIntro = sec => { const c = current(); if (c) learnIntro(c.meta.id, sec); };
  // The player says how long the episode is, and gets back where its intro and credits are and what to skip by itself (app 1.8+)
  window.__phSkipMode = m => { const c = current(); if (c) setSkipMode(c.meta.id, m); };
  window.__phLength = async sec => {
    const c = current(); if (!c || c.type !== "series") return;
    const k = await findSkips(c.videoId, null, {meta: c.meta, type: c.type, duration: sec}).catch(() => null);
    if (!k || cur !== c) return;
    c.skips = k; N.player("skips", JSON.stringify({...k, id: c.videoId, mode: skipMode(c.meta.id)}));
  };
  window.__phSub = (k, v) => LS.set(k, v);            // subtitle look changed in the player
  // The list of episodes in the player asks for this when a video starts (app 1.5+). A download only knows its own episode, so the
  // rest comes from the show's page, or without internet from what else is saved.
  window.__phEpisodes = async function(){
    const c = current(); if (!c || c.type !== "series") return;
    let show = c.meta;
    if (!(show.videos || []).length){
      const saved = myDownloads().filter(d => d.ready && d.meta.id === show.id && d.meta.season != null)
        .map(d => ({id: d.meta.videoId, season: d.meta.season, episode: d.meta.episode, name: d.meta.epName || ""}));
      const full = offline() ? null : await Promise.race([Promise.resolve(fetchMeta(c.type, show.id)).catch(() => null), new Promise(r => setTimeout(r, 8000))]);
      if (cur !== c) return;
      show = c.show = full && (full.videos || []).length ? full : {...show, videos: saved};
    }
    const seasons = episodeChoices(show, c.videoId);
    if (seasons) N.player("episodes", JSON.stringify({id: c.videoId, seasons}));
  };
  let search = 0;
  window.__phNext = async function(id){               // id: one picked from the list, otherwise the next
    const c = current(), my = ++search, show = c && c.show || c && c.meta, v = c && (id ? (show.videos || []).find(x => x.id === id) : c.nextEp);
    const kept = v && savedCopy(v.id);
    if (kept) return playDownload(kept, true);
    const best = v && await fetchBestStream(c.type, v.id, c.info, show).catch(() => null);
    if (cur !== c || my !== search) return;           // closed, replaced or another one picked while searching
    if (!best) return N.player("nonext", `No stream found for ${id && v ? `S${v.season} E${v.episode ?? v.number}` : "the next episode"}`);
    openNative({url: best.s.url, title: `${c.meta.name} · S${v.season}E${v.episode ?? v.number} ${v.name || v.title || ""}`, meta: show, videoId: v.id, type: c.type, stream: best.s, info: best.info}, true);
  };
  window.__phDone = function(reason){
    if (player && player.native) player = null;
    cur = null; localStorage.removeItem(curKey);
    if (reason === "error") toast("That stream didn't play. Try another one (⚡ instant ones start fastest).", 5000);
    if (reason === "external") toast("Playing in your other player app");
    const y = scrollY;
    if (route.name === "home" || route.name === "detail" || route.name === "downloads") Promise.resolve(render()).then(() => window.scrollTo(0, y));
  };

  /* ---------------- watch party: messages and reactions show over the native player ---------------- */
  const _toast = window.toast;
  window.toast = function(msg, ms){ if (player && player.native && party.code) N.player("toast", String(msg)); return _toast(msg, ms); };
  const _burst = window.partyBurst;
  window.partyBurst = function(emoji, name){ if (player && player.native) N.player("toast", name ? `${emoji}  ${name}` : emoji); return _burst(emoji, name); };
  window.__phParty = (kind, v) => partySend(kind === "react" ? {t: "react", emoji: v} : {t: "chat", text: v});
  const _paintParty = window.paintParty;
  let partyShown = "";
  window.paintParty = function(){
    const r = _paintParty.apply(this, arguments);
    if (party.code !== partyShown){ partyShown = party.code; if (player && player.native) N.player("party", party.code); }
    // sharing with another app beats copying on a phone
    const copy = [...document.querySelectorAll("#partyPanel button")].find(b => b.textContent === "Copy link");
    if (copy) copy.replaceWith(el("button", {class: "btn ghost sm", text: "Share link", onclick: () => N.share("Join my Sofa Club watch party: " + partyLink().web)}));
    return r;
  };

  /* ---------------- playing on a TV with the player screen closed: a small bar ---------------- */
  window.__phCast = function(c){
    let bar = document.getElementById("phCast");
    if (!c){ if (bar) bar.remove(); return; }
    if (!bar) document.body.append(bar = el("div", {id: "phCast"}));
    bar.replaceChildren(
      el("button", {class: "phcopen", onclick: () => N.openCast()}, el("small", {class: "muted", text: "Playing on " + c.tv}), el("b", {text: c.title})),
      el("button", {class: "btn ghost sm", text: "Stop", onclick: () => N.player("close", "")}));
  };

  /* ---------------- back button and back swipe (called by the Android app) ---------------- */
  window.__phBack = function(){
    const gate = document.querySelector(".tfgate");
    if (gate) return false;
    const modals = [...document.querySelectorAll(".modal")], modal = modals[modals.length - 1];
    if (modal){
      if (modal.matches(".who")){ document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true})); return true; }     // goes one step back by itself
      const c = [...modal.querySelectorAll("button")].find(b => /^(cancel|close|no|not now|later|done)$/i.test(b.textContent.trim()));
      if (c) c.click(); else modal.click();           // tapping outside closes these
      if (modal.isConnected) modal.remove();
      return true;
    }
    if (party.open){ party.open = false; paintParty(); return true; }
    if (route.name && route.name !== "home" && !(route.name === "profiles" && !sessionStorage.getItem("tf_picked"))){
      if (history.length > 1) history.back(); else go("home");
      return true;
    }
    return false;
  };

  /* ---------------- downloads ----------------
     One press saves a film, an episode or a season. Everything saved is on one page (My List › Downloads), which is also
     what the app shows when there's no internet. The files, pictures and subtitles are kept by Downloads.java. */
  const offline = () => N.online ? !N.online() : !navigator.onLine;
  const dlPref = {
    get wifi(){ return localStorage.getItem("phoneDlWifi") !== "0"; }, set wifi(v){ localStorage.setItem("phoneDlWifi", v ? "1" : "0"); },   // for this phone, so not synced
    get quality(){ return +localStorage.getItem("phoneDlQuality") || 1080; }, set quality(v){ localStorage.setItem("phoneDlQuality", v); }
  };
  const bytes = t => { const m = String(t || "").match(/([\d.]+)\s*(GB|MB)/i); return m ? Math.round(m[1] * (/GB/i.test(m[2]) ? 1e9 : 1e6)) : 0; };
  const epLabel = m => m.season != null ? `S${m.season} E${m.episode}` : "";
  function tidy(d){
    d.meta = d.meta || {id: d.id, type: "movie", name: d.name};
    const m = d.meta, at = m.season == null && m.type === "series" && String(m.videoId).match(/:(\d+):(\d+)$/);      // saved before 1.4
    if (at){ m.season = +at[1]; m.episode = +at[2]; }
    // TorBox answers with a short "still preparing" clip when a stream isn't ready
    if (d.state === "completed" && d.total < 6e7 && d.expect > d.total * 5){ d.state = "interrupted"; d.why = "notready"; }
    if (d.state === "completed" && d.exists === false) d.state = "interrupted";
    d.ready = d.state === "completed"; d.busy = d.state === "progressing";
    return d;
  }
  const allDownloads = () => { try{ return JSON.parse(N.downloads()).map(tidy); }catch(e){ return []; } };
  const mine = d => !isKids() || d.profile === activeProfile;           // kids profiles only see what they saved themselves
  const myDownloads = () => allDownloads().filter(mine);
  const savedCopy = videoId => myDownloads().find(d => d.ready && d.meta.videoId === videoId);
  const byEpisode = (a, b) => (a.meta.season - b.meta.season) || (a.meta.episode - b.meta.episode);
  function nextSaved(d){
    const {id, season: s, episode: e} = d.meta; if (s == null) return null;
    const n = myDownloads().find(x => x.ready && x.meta.id === id && (x.meta.season === s ? x.meta.episode === e + 1 : x.meta.season === s + 1 && x.meta.episode === 1));
    return n ? {id: n.meta.videoId, season: n.meta.season, episode: n.meta.episode, name: n.meta.epName || ""} : null;
  }
  async function playDownload(d, inPlace){
    if (!inPlace && !offline() && !await askSkips(d.meta, d.meta.type)) return;
    const {id, type, name, poster, genres, videoId} = d.meta;
    return openNative({url: "http://127.0.0.1:0/local?f=" + encodeURIComponent(d.file), title: d.name, meta: {id, type, name, poster, genres}, videoId: videoId || d.id, type: type || "movie"}, !!inPlace);
  }

  // details of what's on screen, and the size of each stream listed, for downloads started from the stream list
  const metas = new Map(), sizes = new Map();
  const _fetchMeta = window.fetchMeta;
  window.fetchMeta = async function(type, id){ const m = await _fetchMeta.apply(this, arguments); if (m) metas.set(id, m); return m; };
  const _info = window.streamInfo;
  window.streamInfo = function(s){ const r = _info(s); if (s && s.url) sizes.set(s.url, {expect: bytes(r.size), quality: r.label}); return r; };

  async function subtitlesFor(type, videoId){
    const want = langName(subLang());
    const all = await Promise.race([fetchSubtitleList(type, videoId).catch(() => []), new Promise(r => setTimeout(() => r([]), 4000))]);
    return all.filter(s => langName(s.lang) === want).slice(0, 2).map(s => ({url: s.url, lang: s.lang || "", label: langName(s.lang)}));
  }
  const _start = window.taeflix.downloads.start;
  async function save(url, info, quiet){
    const m = info.meta, full = metas.get(m.id) || {}, v = (full.videos || []).find(x => x.id === m.videoId), size = sizes.get(url) || {};
    const free = +N.freeSpace();
    if (free >= 0 && size.expect && free < size.expect + 3e8){ toast(`Not enough space: this needs ${fmtBytes(size.expect)} and ${fmtBytes(free)} is free.`, 5000); return {ok: false, full: true, cancelled: true}; }
    const old = myDownloads().find(d => d.meta.videoId === m.videoId);
    if (old && !quiet && old.state !== "interrupted" && !confirm("You already have this one. Replace it?")) return {ok: false, cancelled: true};
    const subs = await subtitlesFor(m.type, m.videoId);
    const r = await _start(url, {name: info.name, ...size, profile: activeProfile, wifiOnly: dlPref.wifi, subs,
      art: {poster: safeUrl(m.poster || full.poster) || "", thumb: v && safeUrl(v.thumbnail) || ""},
      meta: {...m, genres: (full.genres || full.genre || []).slice(0, 4), year: full.releaseInfo || full.year || "", runtime: full.runtime || "",
        ...(v ? {season: v.season ?? 1, episode: v.episode ?? v.number ?? 0, epName: v.name || v.title || ""} : {})}});
    if (r.ok && old) N.removeDownload(old.id);
    if (r.ok) changed();
    if (r.ok && !quiet){ toast(dlPref.wifi && N.onMobileData() ? "This will download when you're on Wi-Fi. Change that in Downloads › ⚙" : "Downloading. It's in My List › Downloads", 4000); return {ok: false, started: true, cancelled: true}; }   // said here, so the shared page doesn't
    return r;
  }
  window.taeflix.downloads.start = (url, info) => save(url, info);

  /** The copy to save: starts at once on TorBox, right language, nearest to the chosen quality, and not needlessly big. */
  async function pickCopy(type, videoId, meta){
    const lists = await Promise.all(addons.filter(a => supports(a, "stream", type, videoId)).map(a => addonReq(a, "stream", type, videoId, null).then(r => r.streams || []).catch(() => [])));
    const top = Math.min(dlPref.quality, effMaxQ() || 9999), anime = isAnimeMeta(meta) || String(videoId).startsWith("kitsu:"), lang = streamLang(anime);
    const roomy = (type === "movie" ? 9e9 : 3.5e9) * (top >= 1080 ? 1 : top >= 720 ? 0.5 : 0.25);
    return lists.flat().filter(s => safeUrl(s.url)).map((s, i) => { const info = streamInfo(s), size = bytes(info.size); return {s, i, info, lang: langMatch(streamLangs(s, anime), lang) ? 1 : 0, fits: !size || size <= roomy ? 1 : 0}; })
      .filter(x => x.info.cached && !x.info.hide && (!x.info.res || x.info.res <= top))
      .sort((a, b) => (b.lang - a.lang) || (b.fits - a.fits) || (b.info.res - a.info.res) || (b.info.seeds - a.info.seeds) || (a.i - b.i))[0] || null;
  }
  const finding = new Set();
  async function download(meta, type, v, quiet){
    const videoId = v ? v.id : meta.id;
    if (finding.has(videoId)) return {};
    finding.add(videoId); marks();
    try{
      const best = await pickCopy(type, videoId, meta);
      if (!best){ if (!quiet) toast(offline() ? "You're offline." : "No copy is ready to download. Press ⬇ on a stream in the list to try that one.", 5000); return {none: true}; }
      const name = v ? `${meta.name} · S${v.season ?? 1}E${v.episode ?? v.number} ${v.name || v.title || ""}`.trim() : meta.name;
      return await save(best.s.url, {name, meta: {id: meta.id, type, name: meta.name, poster: meta.poster, videoId}}, quiet);
    } finally { finding.delete(videoId); marks(); }
  }

  function sheet(title, text, ...buttons){
    const close = () => ov.remove();
    const ov = el("div", {class: "modal"}, el("div", {class: "panel dlsheet"}, el("h2", {text: title}), text ? el("p", {class: "muted", text}) : null,
      buttons.filter(Boolean).map(([label, fn, cls]) => el("button", {class: "btn " + (cls || "ghost"), text: label, onclick: () => { close(); fn(); }})), el("button", {class: "btn ghost", text: "Close", onclick: close})));
    ov.addEventListener("click", e => { if (e.target === ov) close(); });
    document.body.append(ov);
    return ov;
  }
  function removeAll(list, what){
    if (!confirm(`Delete ${what} from this phone?`)) return false;
    list.forEach(d => N.removeDownload(d.id)); changed(); return true;
  }

  /* download buttons on films and episodes: ⬇, then how far it is, then a tick */
  const marked = () => document.querySelectorAll("[data-dlv]");
  function mark(b, map){
    const d = map.get(b.dataset.dlv), busy = finding.has(b.dataset.dlv), wide = b.classList.contains("dlwide");
    const pct = d && d.busy && d.total ? Math.round(d.received / d.total * 100) : 0;
    const say = d && d.ready ? "Downloaded" : busy ? "Finding a copy" : d && d.busy ? "Downloading" : d ? "Download stopped" : "Download";
    b.classList.toggle("on", !!(d && d.ready)); b.classList.toggle("busy", busy || !!(d && d.busy));
    b.style.setProperty("--dl", pct + "%"); b.setAttribute("aria-label", say + (pct ? ` ${pct}%` : "")); b.title = say;
    const icon = d && d.ready ? "✓" : busy ? "…" : d && d.busy ? (pct ? pct + "%" : "…") : d ? "!" : "⬇";
    const text = wide ? (d && d.ready ? "✓ Downloaded" : say === "Download" ? "⬇ Download" : say + (pct ? ` ${pct}%` : busy ? "…" : "")) : icon;
    if (b.textContent !== text) b.textContent = text;
  }
  function marks(){ const all = marked(); if (all.length){ const map = new Map(myDownloads().map(d => [d.meta.videoId, d])); all.forEach(b => mark(b, map)); } }
  function dlButton(meta, type, v, cls){
    const id = v ? v.id : meta.id;
    return el("button", {class: cls, "data-dlv": id, onclick: e => {
      e.stopPropagation();
      const d = myDownloads().find(x => x.meta.videoId === id);
      if (!d) return download(meta, type, v);
      if (d.ready) return sheet(d.name, `On this phone · ${fmtBytes(d.total)}`, ["▶ Play", () => playDownload(d), "solid"], ["Delete download", () => removeAll([d], `“${d.name}”`)]);
      go("downloads", v ? {id: meta.id} : {});
    }});
  }
  const canSave = () => !limits().noDownloads;
  const isOut = v => !(Date.parse(v.released) > Date.now());
  function decorate(r){
    const meta = metas.get(r.id); if (!meta || route !== r || !canSave()) return;
    keepFresh();
    if (r.ep){
      const v = (meta.videos || []).find(x => x.id === r.ep), seen = main.querySelector(".epscreen > .btn");
      if (v && seen && isOut(v)){ seen.after(dlButton(meta, r.type, v, "btn ghost dlwide")); marks(); }
      return;
    }
    if (r.type === "movie"){
      const list = main.querySelector(".hero .listbtn") || [...main.querySelectorAll(".hero button")].find(b => /watchlist$/i.test(b.textContent));
      if (list){ list.after(dlButton(meta, r.type, null, "btn ghost dltitle")); marks(); }
      return;
    }
    const list = main.querySelector(".eps"), sel = list && list.parentElement.querySelector("select"); if (!list) return;
    const add = () => {
      let n = 0;
      for (const row of list.querySelectorAll(".ep[data-ep]")){
        if (row.querySelector(".dlep")) continue;
        const v = meta.videos.find(x => x.id === row.dataset.ep);
        if (v && isOut(v)){ row.append(dlButton(meta, r.type, v, "dlep")); n++; }
      }
      if (n) marks();
    };
    new MutationObserver(add).observe(list, {childList: true}); add();
    if (sel) sel.parentElement.append(el("button", {class: "btn ghost sm dlseason", text: "⬇", title: "Download this season", "aria-label": "Download this season", onclick: () => saveSeason(meta, r.type, +sel.value)}));
  }
  function saveSeason(meta, type, season){
    const have = new Set(myDownloads().filter(d => d.state !== "interrupted").map(d => d.meta.videoId));
    const eps = meta.videos.filter(v => v.id && (v.season ?? 0) === season && isOut(v) && !have.has(v.id)).sort((a, b) => (a.episode ?? a.number ?? 0) - (b.episode ?? b.number ?? 0));
    const name = season ? "season " + season : "the specials";
    if (!eps.length) return toast(`You already have all of ${name}.`);
    const free = +N.freeSpace();
    sheet(`Download ${name}?`, `${eps.length} episode${eps.length === 1 ? "" : "s"} of ${meta.name}. ${free >= 0 ? fmtBytes(free) + " is free on this phone." : ""}`, [`⬇ Download ${eps.length === 1 ? "it" : "all " + eps.length}`, async () => {
      toast(`Finding ${eps.length} episode${eps.length === 1 ? "" : "s"}. Keep Sofa Club open for a moment.`, 5000);
      let ok = 0, none = 0, full = false;
      // one after the other, so they download in order and the space left is checked each time
      let need = 0;
      for (const v of eps){
        const r = await download(meta, type, v, true).catch(() => ({none: true}));
        if (r.full){ full = true; break; }
        if (r.ok) ok++; else none++;
        const d = r.ok && allDownloads().find(x => x.meta.videoId === v.id);
        need += d ? d.expect || 0 : 0;
        if (free >= 0 && need > free - 3e8){ full = ok < eps.length; break; }
      }
      toast(full ? `Added ${ok}. There's no space for the rest.` : none ? `Added ${ok}. ${none} had no copy ready: open those to pick a stream.` : dlPref.wifi && N.onMobileData() ? `Added ${ok}. They start on Wi-Fi.` : `Downloading ${ok} episode${ok === 1 ? "" : "s"}. See My List › Downloads`, 6000);
    }, "solid"]);
  }
  const _renderDetail = window.renderDetail;
  window.renderDetail = async function(r){ const x = await _renderDetail.apply(this, arguments); try{ decorate(r); }catch(e){ console.error(e); } return x; };
  // the big Play button: a saved copy beats streaming the same thing again
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest(".playbtn"), meta = b && route.name === "detail" && metas.get(route.id); if (!meta) return;
    const v = route.type !== "movie" && typeof upNext === "function" ? upNext(meta) : null, d = savedCopy(v ? v.id : meta.id);
    if (d){ e.stopPropagation(); e.preventDefault(); playDownload(d); }
  }, true);

  /* the Downloads page */
  let editing = false, pageKey = null, live = [];
  const art = (d, kind) => d[kind] ? "/" + d[kind] : safeUrl(kind === "poster" ? d.meta.poster : "") || "";
  const WHY = {wifi: "Waiting for Wi-Fi", network: "Waiting for internet", queued: "Waiting to start", space: "Stopped: this phone is full", link: "Stopped: the link didn't work", notready: "Still being prepared. Try again later"};
  function stateLine(d){
    if (d.ready){
      const p = library[d.meta.id] && library[d.meta.id].progress, on = p && p.videoId === d.meta.videoId && p.d, seen = library[d.meta.id] && library[d.meta.id].watched && library[d.meta.id].watched[d.meta.videoId];
      return [d.quality, fmtBytes(d.total), seen || on && p.t > p.d * 0.9 ? "✓ Watched" : on && p.t > 30 ? fmtTime(p.d - p.t) + " left" : ""].filter(Boolean).join(" · ");
    }
    if (d.busy) return d.why && d.why !== "queued" || !d.received ? (WHY[d.why] || "Starting…") : d.total ? `${Math.round(d.received / d.total * 100)}% · ${fmtBytes(d.received)} of ${fmtBytes(d.total)}` : fmtBytes(d.received);
    return WHY[d.why] || "Stopped";
  }
  function barOf(d){
    if (d.busy) return d.total ? d.received / d.total * 100 : 0;
    const p = library[d.meta.id] && library[d.meta.id].progress;
    return d.ready && p && p.d && p.videoId === d.meta.videoId ? Math.min(100, p.t / p.d * 100) : 0;
  }
  const picture = (src, wide) => el("div", {class: "dlpic" + (wide ? " wide" : "")}, src ? el("img", {src, alt: "", onerror: function(){ this.remove(); }}) : null);
  function itemRow(d, inShow){
    const line = el("div", {class: "muted"}), bar = el("i"), m = d.meta;
    const title = inShow ? `${m.episode}. ${m.epName || "Episode " + m.episode}` : m.season != null ? `${m.name} ${epLabel(m)}` : m.name || d.name;
    const act = editing ? ["✕", "Delete", () => removeAll([d], `“${title}”`)]
      : d.ready ? ["▶", "Play", () => playDownload(d)]
      : d.busy ? ["✕", "Cancel download", () => removeAll([d], `“${title}”`)]
      : ["↻", "Try again", () => again(d)];
    const row = el("div", {class: "dlrow" + (d.ready ? " ready" : ""), onclick: () => { if (d.ready && !editing) playDownload(d); }},
      picture(inShow ? art(d, "thumb") || art(d, "poster") : art(d, "poster"), inShow),
      el("div", {class: "dltext"}, el("b", {text: title}), line, el("div", {class: "dlline"}, bar)),
      el("button", {class: "dlact" + (editing ? " del" : ""), title: act[1], "aria-label": `${act[1]}: ${title}`, text: act[0], onclick: e => { e.stopPropagation(); act[2](); }}));
    row.upd = x => { const t = stateLine(x), w = barOf(x); if (line.textContent !== t) line.textContent = t; bar.parentElement.style.visibility = w ? "" : "hidden"; bar.style.width = w + "%"; };
    row.dl = d.id; row.upd(d); live.push(row);
    return row;
  }
  function showRow(list){
    const m = list[0].meta, line = el("div", {class: "muted"});
    const openIt = () => { if (!editing) go("downloads", {id: m.id}); };
    const row = el("div", {class: "dlrow ready", onclick: openIt}, picture(art(list.find(d => d.poster) || list[0], "poster")),
      el("div", {class: "dltext"}, el("b", {text: m.name}), line),
      editing ? el("button", {class: "dlact del", "aria-label": `Delete: ${m.name}`, text: "✕", onclick: e => { e.stopPropagation(); removeAll(list, `all ${list.length} episode${list.length === 1 ? "" : "s"} of ${m.name}`); }})
        : el("button", {class: "dlact go", "aria-label": `Episodes of ${m.name}`, text: "›", onclick: e => { e.stopPropagation(); openIt(); }}));
    row.upd = all => { const l = all.filter(d => d.meta.id === m.id), busy = l.filter(d => d.busy).length, bad = l.filter(d => !d.busy && !d.ready).length;
      const t = [`${l.length} episode${l.length === 1 ? "" : "s"}`, fmtBytes(l.reduce((n, d) => n + d.received, 0)), busy ? `${busy} downloading` : "", bad ? `${bad} stopped` : ""].filter(Boolean).join(" · "); if (line.textContent !== t) line.textContent = t; };
    row.all = true; live.push(row);
    return row;
  }
  async function again(d){
    if (offline()) return toast("You're offline. Try again when you have internet.");
    if (!d.again || !N.retryDownload(d.id, dlPref.wifi)) return toast("Delete this one and download it again.", 4000);
    toast("Trying again"); changed();
  }
  const keepFresh = () => window.taeflix.downloads.list();        // while something is downloading this comes back through onUpdate
  const isShow = d => d.meta.type === "series" && d.meta.season != null;
  function options(){
    const wifi = el("input", {type: "checkbox", checked: dlPref.wifi ? "" : null, onchange: () => {
      dlPref.wifi = wifi.checked;
      if (!wifi.checked) allDownloads().filter(d => d.busy && d.why === "wifi" && d.again).forEach(d => N.retryDownload(d.id, false));   // let the ones that were waiting start
      changed();
    }});
    const q = el("select", {style: {width: "100%"}, onchange: () => { dlPref.quality = q.value; }}, [[1080, "Best (1080p)"], [720, "Smaller files (720p)"], [480, "Smallest files (480p)"]].map(([v, t]) => el("option", {value: v, text: t, selected: dlPref.quality === v ? "selected" : null})));
    const ov = sheet("Download settings", ""), h = ov.querySelector("h2");
    h.after(el("label", {class: "phtick"}, wifi, el("span", {}, el("b", {text: "Wi-Fi only"}), el("small", {class: "muted", text: "Downloads wait until you're on Wi-Fi."}))),
      el("label", {class: "phfield"}, el("span", {text: "Quality"}), q));
  }
  function paintDownloads(){
    const page = main.querySelector(".dlpage"); if (!page) return;
    const all = myDownloads(), show = page.dataset.show, list = show ? all.filter(d => d.meta.id === show) : all;
    if (show && !list.length) return go("downloads");
    const key = JSON.stringify([editing, list.map(d => [d.id, d.state, !!d.poster, !!d.thumb])]);
    if (key === pageKey && page.childElementCount){ live.forEach(r => { if (r.all) r.upd(list); else { const d = list.find(x => x.id === r.dl); if (d) r.upd(d); } }); return; }
    pageKey = key; live = [];
    const rows = [];
    if (show){
      let s = null;
      for (const d of [...list].sort(byEpisode)){ if (d.meta.season !== s){ s = d.meta.season; rows.push(el("h2", {text: s ? "Season " + s : "Specials"})); } rows.push(itemRow(d, true)); }
    } else {
      const done = new Set();
      for (const d of list){
        if (!isShow(d)){ rows.push(itemRow(d)); continue; }
        if (done.has(d.meta.id)) continue;
        done.add(d.meta.id); rows.push(showRow(list.filter(x => x.meta.id === d.meta.id && isShow(x))));
      }
    }
    if (!list.length){
      rows.push(el("div", {class: "dlempty"}, el("div", {class: "dlbig", text: "⬇"}), el("b", {text: "Nothing downloaded yet"}),
        el("p", {class: "muted", text: "Press ⬇ on a film or an episode to keep it on this phone and watch it without internet."}),
        offline() ? null : el("button", {class: "btn", text: "Find something to download", onclick: () => go("home")})));
    } else {
      const free = +N.freeSpace(), used = all.reduce((n, d) => n + d.received, 0);
      if (!show) rows.push(el("p", {class: "muted dlspace", text: `Downloads use ${fmtBytes(used)}` + (free >= 0 ? ` · ${fmtBytes(free)} free` : "")}));
    }
    page.replaceChildren(...rows);
    live.forEach(r => { if (r.all) r.upd(list); });
    const edit = main.querySelector(".dledit"); if (edit){ edit.style.display = list.length ? "" : "none"; edit.textContent = editing ? "Done" : "Edit"; }
  }
  function renderDownloadsPage(r, noNet){
    const show = !noNet && r.id, first = show && myDownloads().find(d => d.meta.id === show);
    editing = false; pageKey = null;
    main.append(el("div", {class: "dlhead"},
      noNet ? null : el("button", {class: "btn ghost dlback", title: "Back", "aria-label": "Back", text: "‹", onclick: () => { if (history.length > 1) history.back(); else go("library"); }}),
      el("h1", {text: first ? first.meta.name : "Downloads"}),
      el("button", {class: "btn ghost sm dledit", text: "Edit", onclick: () => { editing = !editing; paintDownloads(); }}),
      show ? null : el("button", {class: "btn ghost sm", title: "Download settings", "aria-label": "Download settings", text: "⚙", onclick: options})));
    if (noNet) main.append(el("div", {class: "dloff"}, el("span", {text: "You're offline. You can still watch your downloads."}), el("button", {class: "btn ghost sm", text: "Try again", onclick: () => { if (offline()) toast("Still offline"); render(); }})));
    main.append(el("div", {class: "dlpage", "data-show": show || ""}));
    paintDownloads(); keepFresh();
  }
  const NEEDS_NET = ["home", "discover", "anime", "friends", "search", "collection"];
  let stoodIn = false;                                 // showing downloads in place of a page that needs internet
  const _render = window.render;
  window.render = function(){
    const r = route;
    const saved = r.name === "detail" && offline() && myDownloads().filter(d => d.meta.id === r.id);
    if (saved && saved.length && isShow(saved[0])) { stoodIn = true; return drawDl({name: "downloads", id: r.id}); }
    stoodIn = offline() && (NEEDS_NET.includes(r.name) || !!(saved && saved.length));
    if (stoodIn) return drawDl(r, true);
    return r.name === "downloads" ? drawDl(r) : _render.apply(this, arguments);
  };
  function drawDl(r, noNet){
    setAmbient(null); paintProfileChip();
    document.querySelectorAll("nav button").forEach(b => b.classList.toggle("active", b.dataset.nav === (noNet ? route.name : "library")));
    main.innerHTML = ""; window.scrollTo(0, 0);
    renderDownloadsPage(r, noNet);
  }
  window.addEventListener("online", () => setTimeout(() => { if (stoodIn && !offline()) render(); }, 500));

  // My List: one card at the top that opens the page
  window.renderDownloads = function(){
    const card = el("button", {class: "dlcard", onclick: () => go("downloads")}), h = main.querySelector("h1");
    const paint = () => {
      const all = myDownloads(), busy = all.filter(d => d.busy).length, titles = new Set(all.map(d => d.meta.id)).size;
      const pics = [...new Map(all.map(d => [d.meta.id, art(d, "poster")])).values()].filter(Boolean).slice(0, 3);
      const key = JSON.stringify([pics, busy, all.length, all.map(d => d.state)]); if (card.key === key) return; card.key = key;
      card.replaceChildren(el("span", {class: "dlicon", text: "⬇"}), el("span", {class: "dltext"}, el("b", {text: "Downloads"}),
        el("small", {class: "muted", text: !all.length ? "Watch without internet" : busy ? `${busy} downloading` : `${titles} title${titles === 1 ? "" : "s"} · ${fmtBytes(all.reduce((n, d) => n + d.received, 0))}`})),
        el("span", {class: "dlstack"}, pics.map(src => el("img", {src, alt: "", onerror: function(){ this.remove(); }}))), el("span", {class: "muted dlgo", text: "›"}));
    };
    card.paint = paint; paint();
    if (h) h.after(card); else main.append(card);
    keepFresh();
  };
  function changed(){ keepFresh(); paintDownloads(); marks(); const c = main.querySelector(".dlcard"); if (c) c.paint(); }
  window.taeflix.downloads.onUpdate(() => { if (main.querySelector(".dlpage,.dlcard,[data-dlv]")) changed(); });

  /* ---------------- settings ---------------- */
  const _renderSettings = window.renderSettings;
  window.renderSettings = function(){
    const r = _renderSettings.apply(this, arguments);
    const panel = [...document.querySelectorAll("#main .panel")].find(p => { const h = p.querySelector("h2"); return h && h.textContent.trim() === "Player"; });
    if (!panel) return r;
    const pick = (key, def, opts) => {
      const s = el("select", {style: {width: "100%"}}, opts.map(([v, t]) => el("option", {value: v, text: t, selected: String(LS.get(key, def)) === v ? "selected" : null})));
      s.addEventListener("change", () => { LS.set(key, s.value); toast("Saved"); });
      return s;
    };
    const tick = (key, def, title, note) => el("label", {class: "phtick"},
      el("input", {type: "checkbox", checked: LS.get(key, def) ? "" : null, onchange: e => { LS.set(key, e.target.checked); toast("Saved"); }}),
      el("span", {}, el("b", {text: title}), el("small", {class: "muted", text: note})));
    const langs = [...new Map(Object.entries(LANGS).filter(([c]) => c.length === 3).map(([c, name]) => [name, c])).entries()].map(([name, c]) => [c, name]).sort((a, b) => a[1].localeCompare(b[1]));
    const curLang = langs.find(([, name]) => name === langName(subLang()));
    if (curLang) curLang[0] = subLang();
    const field = (label, ctl) => el("label", {class: "phfield"}, el("span", {text: label}), ctl);
    panel.replaceChildren(
      el("h2", {style: {marginTop: 0}, text: "Player"}),
      field("Play videos in", pick("phonePlayer", "builtin", [["builtin", "Sofa Club's player"], ["external", "Another app on this phone (VLC, MX Player…)"]])),
      tick("autoplay", true, "Auto-play the next episode", "A countdown shows for the last half minute, and you can cancel it."),
      tick("subAuto", false, "Turn subtitles on by itself", "Uses the language below when there is one."),
      field("Subtitle language", pick("subLang", "eng", langs)),
      field("Subtitle size", pick("subSize", "m", [["s", "Small"], ["m", "Medium"], ["l", "Large"]])),
      field("Subtitle colour", pick("subColor", "white", [["white", "White"], ["yellow", "Yellow"], ["cyan", "Cyan"]])),
      field("Subtitle background", pick("subBg", "box", [["box", "Dark box"], ["outline", "Outline"], ["none", "Shadow only"]])),
      el("p", {class: "muted", style: {fontSize: "13px", margin: "14px 0 0"}, text: "While watching: double-tap a side to skip 10 seconds, hold for 2× speed, slide up or down on the left for brightness and on the right for volume, slide sideways to move through the video, and pinch to fill the screen. More has a sleep timer and a touch lock. Go to your home screen and the video keeps playing in a small window. Cast plays it on a Chromecast, or on a Fire TV that has Sofa Club open."}));
    return r;
  };

  /* ---------------- small things ---------------- */
  window.taeflix.updates.onAvailable(u => showUpdateBanner(u));
  // status bar icons: dark on light themes
  const _applyTheme = window.applyTheme;
  const paintBars = () => {
    const c = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    if (/^#[0-9a-f]{3,8}$/i.test(c)){ const [r, g, b] = hexRgb(c.length === 4 ? "#" + [...c.slice(1)].map(x => x + x).join("") : c); N.lightTheme(0.299 * r + 0.587 * g + 0.114 * b > 150); }
  };
  window.applyTheme = function(){ const r = _applyTheme.apply(this, arguments); paintBars(); return r; };
  paintBars();

  // Android closed the app while a video was open, then brought back only the player: save how far it got since
  if (N.lateProgress){ const p = JSON.parse(N.lateProgress()); if (p) __phProgress(p.t, p.d, p.watched); }
  // the page was rebuilt while the native player was open: pick the watch back up
  if (N.playing() && current()) player = standIn(cur); else localStorage.removeItem(curKey);
  // draw again so the page picks up these overrides
  setTimeout(() => { try{ if (Array.isArray(addons) && addons.length) render(); }catch(e){} }, 0);
})();
