"use strict";

/* ===== CONFIG: edit these two lines when publishing =====
   apkUrl:      link to the Android APK. Keep "APlay.apk" if you upload the
                APK file next to index.html with that exact name, or paste a
                full https link. Leave "" to hide the download button.
   telegramUrl: your Telegram channel link, e.g. "https://t.me/yourchannel".
                Leave "" to hide the Telegram button. */
const CONFIG = {
  apkUrl: "APlay.apk",
  telegramUrl: ""
};

const CATEGORIES = ["Favourites", "Bangla", "News", "Sports", "Cinema", "Hindi",
  "Cartoon", "Informative", "Islamic", "Music", "Others", "Recent", "All Channels"];
const PAGE_SIZE = 120;

/* ---------- pure logic (also tested in Node) ---------- */
function channelKey(ch) { return ch.name; }

function filterChannels(channels, category, query, favourites, recent) {
  let list;
  if (category === "Favourites") list = channels.filter(c => favourites.has(channelKey(c)));
  else if (category === "Recent") {
    const byName = new Map(channels.map(c => [channelKey(c), c]));
    list = recent.map(n => byName.get(n)).filter(Boolean);
  } else if (category === "All Channels") list = channels.slice();
  else list = channels.filter(c => c.cat === category);
  const q = (query || "").trim().toLowerCase();
  if (q) list = list.filter(c => c.name.toLowerCase().includes(q));
  return list;
}

function categoryCounts(channels, favourites, recent) {
  const counts = {};
  for (const cat of CATEGORIES) counts[cat] = 0;
  for (const c of channels) if (counts[c.cat] !== undefined) counts[c.cat]++;
  counts["Favourites"] = channels.filter(c => favourites.has(channelKey(c))).length;
  const names = new Set(channels.map(channelKey));
  counts["Recent"] = recent.filter(n => names.has(n)).length;
  counts["All Channels"] = channels.length;
  return counts;
}

/* On an https page, http streams are blocked as mixed content, so try the
   https backup links first. */
function orderedUrls(ch, pageIsHttps) {
  const urls = (ch.urls || []).slice();
  if (!pageIsHttps) return urls;
  return urls.filter(u => u.startsWith("https://"))
    .concat(urls.filter(u => !u.startsWith("https://")));
}

/* http-only channels cannot play on the https website (mixed content);
   they still work in the Android app. */
function isAppOnly(ch, pageIsHttps) {
  return !!pageIsHttps && !(ch.urls || []).some(u => u.startsWith("https://"));
}

/* Logo files in the channel list are full-size (often 100 KB+ each);
   a grid of them loads slowly and tiles sit blank showing only the
   fallback letter. Ask for a small version instead: Imgur serves a
   320px thumbnail when "m" is added before the extension, other hosts
   go through the wsrv.nl image resizer (160px WebP, a few KB).
   If the small version fails, the tile retries the original URL. */
function logoUrl(logo) {
  if (!logo) return "";
  const imgur = logo.match(/^(https:\/\/i\.imgur\.com\/[A-Za-z0-9]+)(\.(?:png|jpe?g|gif|webp))$/i);
  if (imgur) return imgur[1] + "m" + imgur[2];
  if (logo.startsWith("https://"))
    return "https://wsrv.nl/?url=" + encodeURIComponent(logo) +
      "&w=176&h=120&fit=inside&output=webp";
  return logo;
}

function isBanglaTrack(track) {
  const lang = ((track && (track.lang || track.language)) || "").toLowerCase();
  const name = ((track && track.name) || "").toLowerCase();
  return lang.startsWith("bn") || lang.startsWith("ben") ||
    name.includes("bangla") || name.includes("bengali");
}

/* Channel data is stored encoded (channels.dat) so stream URLs are not
   plain-readable in the repo/page source. Decoded in memory only.
   Honest limit: playing a stream always reveals its URL in the
   browser's network traffic; this stops casual copying only.
   Keep in sync with encode_channels.py / DataCodec.java. */
async function decodeData(text) {
  let t = (text || "").trim();
  if (t.startsWith("{")) {           // policy wrapper + encoded payload
    const obj = JSON.parse(t);
    if (obj.encoded) t = obj.encoded.trim();
    else return JSON.stringify(obj.channels || []);
  }
  if (!t.startsWith("APD1:")) return t;
  const key = ["ap","lay","-ch","ann","el-","dat","a-v","1"].join("");
  const bin = atob(t.slice(5));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i) ^ key.charCodeAt(i % key.length) ^ (i & 0xFF);
  }
  const stream = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

function toggleFavourite(favourites, name) {
  const next = new Set(favourites);
  if (next.has(name)) next.delete(name); else next.add(name);
  return next;
}

function pushRecent(recent, name, max) {
  return [name].concat(recent.filter(n => n !== name)).slice(0, max || 30);
}

/* ---------- TV / remote logic (pure, tested in Node) ---------- */
/* Smart TVs that cannot install APKs (Samsung Tizen, LG webOS, etc.) use
   this website with a remote. The TV layout is the DIRECT default on
   wide screens (TV or laptop, >=1024px) — nobody has to add ?tv=1.
   Small/phone screens get the compact layout. ?tv=1 forces TV layout,
   ?tv=0 forces normal. Mouse users can click everything in TV layout. */
const TV_UA = /tizen|web0s|webos|smarttv|smart-tv|hbbtv|android ?tv|google ?tv|bravia|viera|netcast|roku|fire ?tv|crkey|philips|hisense|vidaa|tcl|xiaomi ?tv|mi ?tv|opera ?tv|sonybravia|lg ?tv|samsung/i;
function isTvUserAgent(ua, search) {
  const q = search || "";
  if (/[?&]tv=1\b/.test(q)) return true;
  if (/[?&]tv=0\b/.test(q)) return false;
  return TV_UA.test(ua || "");
}
/* Full layout decision. opts: {ua, search, width, touchPoints,
   coarsePointer}. Wide screen = TV layout directly; TV user-agent =
   TV layout at any size; otherwise compact. */
function tvLayoutMode(opts) {
  const o = opts || {};
  const q = o.search || "";
  if (/[?&]tv=1\b/.test(q)) return true;
  if (/[?&]tv=0\b/.test(q)) return false;
  if (TV_UA.test(o.ua || "")) return true;
  if ((o.width || 0) >= 1024) return true;
  return false;
}
/* First remote/arrow keypress on any device switches to TV layout
   (unless the user forced normal with ?tv=0). */
function shouldSwitchToTvOnKey(action, search, alreadyTv) {
  if (alreadyTv) return false;
  if (/[?&]tv=0\b/.test(search || "")) return false;
  return action === "left" || action === "right" ||
    action === "up" || action === "down" ||
    action === "channel-up" || action === "channel-down";
}

/* Map keyboard / remote keys to actions. Covers standard keys plus
   Samsung Tizen (Back 10009, ChannelUp 427, ChannelDown 428,
   MediaPlay 415, MediaPause 19, MediaPlayPause 10252, MediaStop 413) and
   LG webOS (Back 461, ChannelUp 33, ChannelDown 34). */
function keyAction(key, keyCode) {
  const k = key || "";
  if (k === "ArrowLeft" || keyCode === 37) return "left";
  if (k === "ArrowRight" || keyCode === 39) return "right";
  if (k === "ArrowUp" || keyCode === 38) return "up";
  if (k === "ArrowDown" || keyCode === 40) return "down";
  if (k === "Enter" || k === "OK" || keyCode === 13) return "ok";
  if (k === "Escape" || k === "Backspace" || k === "BrowserBack" ||
      k === "GoBack" || keyCode === 10009 || keyCode === 461 ||
      keyCode === 27 || keyCode === 8 || keyCode === 4) return "back";
  if (k === "ChannelUp" || k === "PageUp" || keyCode === 427 || keyCode === 33)
    return "channel-up";
  if (k === "ChannelDown" || k === "PageDown" || keyCode === 428 || keyCode === 34)
    return "channel-down";
  if (k === "MediaPlayPause" || keyCode === 179 || keyCode === 10252)
    return "play-pause";
  if (k === "MediaPlay" || keyCode === 415) return "play";
  if (k === "MediaPause" || keyCode === 19) return "pause";
  if (k === "MediaStop" || keyCode === 413) return "stop";
  return null;
}

/* Spatial focus: given rects [{x,y,w,h}], current index and direction,
   return the best next index or -1. Candidates must lie in that direction;
   score favours alignment on the cross axis so rows/columns feel natural. */
function spatialNext(rects, current, direction) {
  if (!rects.length || current < 0 || current >= rects.length) return -1;
  const c = rects[current];
  const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  let best = -1, bestScore = Infinity;
  for (let i = 0; i < rects.length; i++) {
    if (i === current) continue;
    const r = rects[i];
    const rx = r.x + r.w / 2, ry = r.y + r.h / 2;
    const dx = rx - cx, dy = ry - cy;
    let primary, cross;
    if (direction === "right") { if (dx <= 4) continue; primary = dx; cross = Math.abs(dy); }
    else if (direction === "left") { if (dx >= -4) continue; primary = -dx; cross = Math.abs(dy); }
    else if (direction === "down") { if (dy <= 4) continue; primary = dy; cross = Math.abs(dx); }
    else if (direction === "up") { if (dy >= -4) continue; primary = -dy; cross = Math.abs(dx); }
    else return -1;
    const score = primary + cross * 2.5;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/* Back key behaviour: leave fullscreen first, then go to the grid,
   then to the category rail, then let the TV/browser handle it. */
function backAction(state) {
  if (state.fullscreen) return "exit-fullscreen";
  if (state.zone === "search" || state.zone === "controls" ||
      state.zone === "error" || state.zone === "more") return "focus-grid";
  if (state.zone === "grid") return "focus-rail";
  return "none";
}

/* TV browsers (Samsung/LG) play HLS natively and often more reliably than
   MSE/hls.js, so prefer native on TV when available. */
function choosePlaybackEngine(opts) {
  if (opts.isTv && opts.nativeHls) return "native";
  if (opts.hlsSupported) return "hlsjs";
  if (opts.nativeHls) return "native";
  return "none";
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CONFIG, CATEGORIES, filterChannels, categoryCounts,
    orderedUrls, isAppOnly, isBanglaTrack, logoUrl, toggleFavourite, pushRecent, decodeData,
    isTvUserAgent, tvLayoutMode, shouldSwitchToTvOnKey, keyAction,
    spatialNext, backAction, choosePlaybackEngine, starSvg };
}

/* Monochrome star icon (no text glyphs / emoji). */
function starSvg(filled) {
  return "<svg viewBox='0 0 24 24' width='18' height='18' aria-hidden='true'>" +
    "<path d='M12 3.6l2.5 5.2 5.7.7-4.2 4 1.1 5.6L12 16.4l-5.1 2.7L8 13.5 3.8 9.5l5.7-.7z' " +
    (filled ? "fill='currentColor'" : "fill='none' stroke='currentColor' stroke-width='1.6'") +
    "/></svg>";
}

/* ---------- browser app ---------- */
if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const video = $("video"), grid = $("grid"), searchBox = $("search");

  let channels = [];
  let category = "Bangla";
  let visible = [];
  let shownCount = PAGE_SIZE;
  let current = null;        // channel object now playing
  let currentList = [];      // list prev/next walks through
  let urlIndex = 0;
  let hls = null;
  let userPickedAudio = false;

  let favourites = new Set(JSON.parse(localStorage.getItem("aplay-favourites") || "[]"));
  let recent = JSON.parse(localStorage.getItem("aplay-recent") || "[]");
  const saveFavourites = () => localStorage.setItem("aplay-favourites", JSON.stringify([...favourites]));
  const saveRecent = () => localStorage.setItem("aplay-recent", JSON.stringify(recent));

  /* TV layout is direct on wide screens; remote keys also switch it on. */
  let isTv = tvLayoutMode({
    ua: navigator.userAgent, search: location.search,
    width: window.innerWidth || 0,
    touchPoints: navigator.maxTouchPoints || 0,
    coarsePointer: !!(window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches)
  });
  if (isTv) document.documentElement.classList.add("tv");
  function enableTvMode() {
    if (isTv) return;
    isTv = true;
    document.documentElement.classList.add("tv");
  }
  /* Burger button: shows/hides the category rail (Favourites, Bangla,
     News, ... plus download/contact/install at its bottom). The button
     lives in the top bar so it stays reachable while the rail is hidden.
     State is remembered. */
  const menuBtn = $("menuBtn"), rail = document.querySelector(".rail");
  function setRailHidden(hidden, moveFocus) {
    if (!rail || !menuBtn) return;
    rail.hidden = hidden;
    document.querySelector(".layout").classList.toggle("rail-hidden", hidden);
    menuBtn.setAttribute("aria-expanded", String(!hidden));
    try { localStorage.setItem("aplay-rail-hidden", hidden ? "1" : "0"); } catch (e) {}
    if (hidden && moveFocus) focusEl(menuBtn);
  }
  if (menuBtn && rail) {
    let startHidden = false;
    try { startHidden = localStorage.getItem("aplay-rail-hidden") === "1"; } catch (e) {}
    setRailHidden(startHidden, false);
    menuBtn.addEventListener("click", () => setRailHidden(!rail.hidden, true));
  }
  let engine = "none";       // "hlsjs" | "native" | "none"

  /* ---------- remote / D-pad focus ---------- */
  const FOCUSABLE = "#menuBtn, .cat-btn, #apkBtn, #telegramBtn, #search, " +
    ".controls button, .controls select, .err-actions button, .tile, #moreBtn";
  function focusables() {
    return [...document.querySelectorAll(FOCUSABLE)].filter(el =>
      !el.hidden && el.offsetParent !== null &&
      getComputedStyle(el).visibility !== "hidden");
  }
  function focusEl(el) {
    if (!el) return false;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    if (el.scrollIntoView) {
      try { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }); }
      catch (e) { el.scrollIntoView(); }
    }
    return document.activeElement === el;
  }
  function zoneOf(el) {
    if (!el) return "none";
    if (el.id === "search") return "search";
    if (el.classList && el.classList.contains("tile")) return "grid";
    if (el.id === "moreBtn") return "more";
    if (el.closest && el.closest(".err-actions")) return "error";
    if (el.closest && el.closest(".controls")) return "controls";
    if (el.closest && el.closest(".rail")) return "rail";
    return "none";
  }
  function moveFocus(direction) {
    const els = focusables();
    if (!els.length) return false;
    const i = els.indexOf(document.activeElement);
    if (i < 0) return focusEl(els[0]);
    const rects = els.map(el => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    const next = spatialNext(rects, i, direction);
    return next >= 0 ? focusEl(els[next]) : false;
  }
  function focusFirstTile() {
    return focusEl(grid.querySelector(".tile")) || focusEl($("moreBtn")) ||
      focusEl(document.querySelector(".cat-btn.active"));
  }
  function focusRail() {
    if (rail && rail.hidden) return focusEl(menuBtn);
    return focusEl(document.querySelector(".cat-btn.active")) ||
      focusEl(document.querySelector(".cat-btn")) ||
      focusEl(menuBtn);
  }
  /* After re-rendering (category change, play, search) the focused node is
     replaced; put focus back somewhere sensible so the remote never dies. */
  function restoreFocus(preferred) {
    if (!isTv) return;
    const a = document.activeElement;
    if (a && a !== document.body && document.contains(a) &&
        a.offsetParent !== null) return;
    if (preferred === "rail") { if (focusRail()) return; }
    if (preferred === "grid") { if (focusFirstTile()) return; }
    if (!focusRail()) focusFirstTile();
  }

  /* download / telegram buttons */
  if (CONFIG.apkUrl) { $("apkBtn").href = CONFIG.apkUrl; }
  else { $("apkBtn").hidden = true; $("apkNote").hidden = false; }
  if (CONFIG.telegramUrl) { const t = $("telegramBtn"); t.href = CONFIG.telegramUrl; t.hidden = false; }

  function renderCategories() {
    const counts = categoryCounts(channels, favourites, recent);
    const nav = $("categories");
    nav.innerHTML = "";
    for (const cat of CATEGORIES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cat-btn" + (cat === category ? " active" : "");
      b.innerHTML = "<span></span><span class='cat-count'></span>";
      b.firstChild.textContent = cat;
      b.lastChild.textContent = counts[cat];
      b.addEventListener("click", ev => {
        category = cat; shownCount = PAGE_SIZE; renderAll();
        if (isTv && ev.detail === 0) focusFirstTile();  /* remote OK */
        else restoreFocus("rail");
      });
      nav.appendChild(b);
    }
    $("countLabel").textContent = channels.length ? channels.length.toLocaleString("en-US") + " channels" : "";
  }

  function tileFor(ch, index) {
    const tile = document.createElement("div");
    tile.className = "tile" + (current && channelKey(current) === channelKey(ch) ? " playing" : "");
    tile.tabIndex = 0;
    tile.setAttribute("role", "listitem");
    tile.title = ch.name;

    const star = document.createElement("button");
    star.type = "button";
    const isFav = favourites.has(channelKey(ch));
    star.className = "star" + (isFav ? " on" : "");
    star.tabIndex = -1;   /* mouse/touch only; remote uses Favourite button */
    star.innerHTML = starSvg(isFav);
    star.title = "Favourites";
    star.addEventListener("click", ev => {
      ev.stopPropagation();
      favourites = toggleFavourite(favourites, channelKey(ch));
      saveFavourites(); renderAll(); updateFavButton();
    });
    tile.appendChild(star);

    const box = document.createElement("div");
    box.className = "logo-box";
    const letter = document.createElement("span");
    letter.className = "logo-letter";
    letter.textContent = ch.name.trim().charAt(0).toUpperCase();
    box.appendChild(letter);
    if (ch.logo) {
      /* The img must be IN the document for loading="lazy" to ever
         fetch it; appending only on load meant no logo ever loaded. */
      const img = document.createElement("img");
      /* First screenful loads at once; the rest as they scroll near. */
      img.loading = index < 24 ? "eager" : "lazy";
      img.decoding = "async"; img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", () => { letter.hidden = true; });
      img.addEventListener("error", () => {
        /* Small version failed: retry the original once, then letter. */
        if (img.dataset.retried) { img.remove(); return; }
        img.dataset.retried = "1";
        img.src = ch.logo;
      });
      img.src = logoUrl(ch.logo);
      box.appendChild(img);
    }
    tile.appendChild(box);

    const name = document.createElement("div");
    name.className = "tile-name";
    name.textContent = ch.name;
    tile.appendChild(name);

    if (isAppOnly(ch, location.protocol === "https:")) {
      const note = document.createElement("div");
      note.className = "tile-note";
      note.textContent = "App only";
      tile.appendChild(note);
    }

    tile.addEventListener("click", () => play(ch, visible));
    return tile;
  }

  function renderGrid() {
    visible = filterChannels(channels, category, searchBox.value, favourites, recent);
    $("gridTitle").textContent = searchBox.value.trim()
      ? "Search results" : category;
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    visible.slice(0, shownCount).forEach((ch, i) => frag.appendChild(tileFor(ch, i)));
    grid.appendChild(frag);
    const empty = $("emptyMsg");
    if (!visible.length) {
      empty.hidden = false;
      empty.textContent = category === "Favourites"
        ? "No favourite channels yet. Tap the star next to a channel and it will be saved here."
        : "No channels found.";
    } else empty.hidden = true;
    $("moreBtn").hidden = visible.length <= shownCount;
  }

  function renderAll() { renderCategories(); renderGrid(); }

  /* ---------- playback ---------- */
  function setError(show, text) {
    $("stageError").hidden = !show;
    if (text) $("errText").textContent = text;
    if (show) {
      $("stageEmpty").hidden = true;
      if (isTv) focusEl($("retryBtn"));
    }
  }

  function destroyHls() { if (hls) { hls.destroy(); hls = null; } }

  function tryUrl() {
    if (isAppOnly(current, location.protocol === "https:")) {
      destroyHls();
      setError(true, "This channel only has an http link, so the browser cannot play it on this https website. It plays in the Android app.");
      return;
    }
    const urls = orderedUrls(current, location.protocol === "https:");
    if (urlIndex >= urls.length) {
      setError(true, location.protocol === "https:" && urls.every(u => u.startsWith("http://"))
        ? "This channel uses an http link, so the browser cannot play it on this https website. It works in the Android app."
        : "This link is not working right now, or the browser is not allowed to play it (CORS). It may work in the Android app.");
      return;
    }
    setError(false);
    $("stageEmpty").hidden = true;
    const url = urls[urlIndex];
    destroyHls();
    userPickedAudio = false;
    $("audioWrap").hidden = true;

    engine = choosePlaybackEngine({
      isTv,
      hlsSupported: !!(window.Hls && Hls.isSupported()),
      nativeHls: !!video.canPlayType("application/vnd.apple.mpegurl")
    });
    if (engine === "hlsjs") {
      hls = new Hls({ enableWorker: true });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => { setupAudioTracks(); video.play().catch(() => {}); });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, setupAudioTracks);
      hls.on(Hls.Events.ERROR, (ev, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR) {
          urlIndex++; tryUrl();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else { urlIndex++; tryUrl(); }
      });
    } else if (engine === "native") {
      video.src = url;               /* Samsung/LG/Safari native HLS */
      video.play().catch(() => {});
    } else {
      setError(true, "The video player failed to load. Check your internet connection and reload the page.");
    }
  }

  function setupAudioTracks() {
    if (!hls || !hls.audioTracks || hls.audioTracks.length < 2) return;
    const sel = $("audioSelect");
    sel.innerHTML = "";
    hls.audioTracks.forEach((t, i) => {
      const opt = document.createElement("option");
      opt.value = i;
      opt.textContent = isBanglaTrack(t) ? "Bangla" : (t.name || t.lang || ("Language " + (i + 1)));
      sel.appendChild(opt);
    });
    if (!userPickedAudio) {
      const bn = hls.audioTracks.findIndex(isBanglaTrack);
      if (bn >= 0) hls.audioTrack = bn;
    }
    sel.value = String(hls.audioTrack);
    $("audioWrap").hidden = false;
  }
  $("audioSelect").addEventListener("change", ev => {
    userPickedAudio = true;
    if (hls) hls.audioTrack = Number(ev.target.value);
  });

  function play(ch, list) {
    current = ch;
    currentList = (list && list.length ? list : visible).slice();
    urlIndex = 0;
    $("nowName").textContent = ch.name;
    $("nowCat").textContent = ch.cat;
    recent = pushRecent(recent, channelKey(ch));
    saveRecent();
    updateFavButton();
    renderGrid(); renderCategories();
    tryUrl();
    $("playerWrap").scrollIntoView({ behavior: "smooth", block: "start" });
    if (isTv) focusEl($("fsBtn"));   /* OK = full screen, arrows = controls */
  }

  function step(delta) {
    if (!current || !currentList.length) return;
    const i = currentList.findIndex(c => channelKey(c) === channelKey(current));
    const next = currentList[(i + delta + currentList.length) % currentList.length];
    play(next, currentList);
  }

  function updateFavButton() {
    const on = current && favourites.has(channelKey(current));
    $("favBtn").innerHTML = starSvg(on) + " Favourite";
  }

  $("prevBtn").addEventListener("click", () => step(-1));
  $("nextBtn2").addEventListener("click", () => step(1));
  $("nextBtn").addEventListener("click", () => step(1));
  $("retryBtn").addEventListener("click", () => { urlIndex = 0; if (current) tryUrl(); });
  $("playBtn").addEventListener("click", togglePlay);
  $("favBtn").addEventListener("click", () => {
    if (!current) return;
    favourites = toggleFavourite(favourites, channelKey(current));
    saveFavourites(); updateFavButton(); renderAll();
  });
  $("fsBtn").addEventListener("click", toggleFullscreen);
  $("moreBtn").addEventListener("click", () => {
    const before = grid.querySelectorAll(".tile").length;
    shownCount += PAGE_SIZE; renderGrid();
    if (isTv) {
      const tiles = grid.querySelectorAll(".tile");
      focusEl(tiles[Math.min(before, tiles.length - 1)] || $("moreBtn"));
    }
  });
  searchBox.addEventListener("input", () => { shownCount = PAGE_SIZE; renderGrid(); });

  function togglePlay() {
    if (!current) return;
    if (video.paused) video.play().catch(() => {}); else video.pause();
  }
  function isFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }
  function exitFullscreen() {
    if (document.exitFullscreen) document.exitFullscreen();
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
  function toggleFullscreen() {
    const stage = $("stage");
    if (isFullscreen()) { exitFullscreen(); return; }
    const req = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (req) { const p = req.call(stage); if (p && p.catch) p.catch(() => {}); }
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  }
  video.addEventListener("play", () => { $("playBtn").textContent = "Pause"; });
  video.addEventListener("pause", () => { $("playBtn").textContent = "Play"; });
  video.addEventListener("error", () => {
    if (current && engine === "native") { urlIndex++; tryUrl(); }
  });

  document.addEventListener("keydown", ev => {
    const action = keyAction(ev.key, ev.keyCode || ev.which);
    if (shouldSwitchToTvOnKey(action, location.search, isTv)) enableTvMode();
    const active = document.activeElement;
    const tag = (active || {}).tagName;

    /* Media / channel keys work everywhere, even in fullscreen. */
    if (action === "channel-up") { ev.preventDefault(); step(1); return; }
    if (action === "channel-down") { ev.preventDefault(); step(-1); return; }
    if (action === "play-pause") { ev.preventDefault(); togglePlay(); return; }
    if (action === "play") { ev.preventDefault(); if (current) video.play().catch(() => {}); return; }
    if (action === "pause" || action === "stop") { ev.preventDefault(); video.pause(); return; }

    if (action === "back") {
      const what = backAction({ fullscreen: isFullscreen(), zone: zoneOf(active) });
      if (what === "exit-fullscreen") { ev.preventDefault(); exitFullscreen(); }
      else if (what === "focus-grid") { ev.preventDefault(); if (active.blur) active.blur(); focusFirstTile(); }
      else if (what === "focus-rail") { ev.preventDefault(); focusRail(); }
      /* "none": let the TV/browser handle Back (leave the site) */
      return;
    }

    /* Search box: Left/Right edit text; Up/Down/Enter leave the box. */
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (action === "down" || action === "ok") { ev.preventDefault(); focusFirstTile(); }
      else if (action === "up") { ev.preventDefault(); focusRail(); }
      return;
    }
    /* Audio select: keep native dropdown behaviour. */
    if (tag === "SELECT") return;

    if (action === "left" || action === "right" ||
        action === "up" || action === "down") {
      ev.preventDefault();
      moveFocus(action);
      return;
    }
    if (action === "ok") {
      if (active && active.classList && active.classList.contains("tile")) {
        ev.preventDefault();
        active.click();
      }
      /* buttons/links activate natively on Enter */
      return;
    }
    if (ev.code === "Space" && tag !== "BUTTON" && tag !== "A") {
      ev.preventDefault(); togglePlay();
    }
    else if ((ev.key === "f" || ev.key === "F") &&
             !(active && active.classList && active.classList.contains("tile"))) {
      toggleFullscreen();
    }
  });

  /* If focus is ever lost on TV (re-render, error box closing), recover it. */
  document.addEventListener("focusout", () => {
    if (!isTv) return;
    setTimeout(() => restoreFocus("grid"), 0);
  });

  /* ---------- load data ---------- */
  fetch("channels.dat")
    .then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
    .then(text => decodeData(text))
    .then(text => JSON.parse(text))
    .then(data => {
      channels = Array.isArray(data) ? data : (data.channels || []);
      category = favourites.size ? "Favourites" : "Bangla";
      renderAll();
      if (isTv) focusRail();   /* remote starts on the active category */
    })
    .catch(() => {
      $("emptyMsg").hidden = false;
      $("emptyMsg").textContent =
        "The channel list failed to load. Opening from a file can block the list — it works on the website (GitHub Pages).";
      if (isTv) focusEl(searchBox);
    });

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    /* When a new shell takes over, reload once so nobody stays trapped
       on the old version (e.g. a menu button hidden inside the rail). */
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      try {
        if (sessionStorage.getItem("aplay-sw-reloaded")) return;
        sessionStorage.setItem("aplay-sw-reloaded", "1");
      } catch (e) {}
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
