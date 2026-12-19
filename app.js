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
const PAGE_SIZE = 300;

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

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CONFIG, CATEGORIES, filterChannels, categoryCounts,
    orderedUrls, isBanglaTrack, toggleFavourite, pushRecent, decodeData };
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
      b.addEventListener("click", () => { category = cat; shownCount = PAGE_SIZE; renderAll(); });
      nav.appendChild(b);
    }
    $("countLabel").textContent = channels.length ? channels.length.toLocaleString("en-US") + " channels" : "";
  }

  function tileFor(ch) {
    const tile = document.createElement("div");
    tile.className = "tile" + (current && channelKey(current) === channelKey(ch) ? " playing" : "");
    tile.tabIndex = 0;
    tile.setAttribute("role", "listitem");
    tile.title = ch.name;

    const star = document.createElement("button");
    star.type = "button";
    const isFav = favourites.has(channelKey(ch));
    star.className = "star" + (isFav ? " on" : "");
    star.textContent = isFav ? "★" : "☆";
    star.title = "Favourites";
    star.addEventListener("click", ev => {
      ev.stopPropagation();
      favourites = toggleFavourite(favourites, channelKey(ch));
      saveFavourites(); renderAll(); updateFavButton();
    });
    tile.appendChild(star);

    const box = document.createElement("div");
    box.className = "logo-box";
    box.textContent = ch.name.trim().charAt(0).toUpperCase();
    if (ch.logo) {
      const img = document.createElement("img");
      img.loading = "lazy"; img.alt = ""; img.src = ch.logo;
      img.addEventListener("load", () => { box.textContent = ""; box.appendChild(img); });
      img.addEventListener("error", () => img.remove());
    }
    tile.appendChild(box);

    const name = document.createElement("div");
    name.className = "tile-name";
    name.textContent = ch.name;
    tile.appendChild(name);

    tile.addEventListener("click", () => play(ch, visible));
    tile.addEventListener("keydown", ev => {
      if (ev.key === "Enter") { ev.preventDefault(); play(ch, visible); }
    });
    return tile;
  }

  function renderGrid() {
    visible = filterChannels(channels, category, searchBox.value, favourites, recent);
    $("gridTitle").textContent = searchBox.value.trim()
      ? "Search results" : category;
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const ch of visible.slice(0, shownCount)) frag.appendChild(tileFor(ch));
    grid.appendChild(frag);
    const empty = $("emptyMsg");
    if (!visible.length) {
      empty.hidden = false;
      empty.textContent = category === "Favourites"
        ? "No favourite channels yet. Tap the ☆ star next to a channel and it will be saved here."
        : "No channels found.";
    } else empty.hidden = true;
    $("moreBtn").hidden = visible.length <= shownCount;
  }

  function renderAll() { renderCategories(); renderGrid(); }

  /* ---------- playback ---------- */
  function setError(show, text) {
    $("stageError").hidden = !show;
    if (text) $("errText").textContent = text;
    if (show) $("stageEmpty").hidden = true;
  }

  function destroyHls() { if (hls) { hls.destroy(); hls = null; } }

  function tryUrl() {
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

    if (window.Hls && Hls.isSupported()) {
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
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;               /* Safari native HLS */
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
  }

  function step(delta) {
    if (!current || !currentList.length) return;
    const i = currentList.findIndex(c => channelKey(c) === channelKey(current));
    const next = currentList[(i + delta + currentList.length) % currentList.length];
    play(next, currentList);
  }

  function updateFavButton() {
    const on = current && favourites.has(channelKey(current));
    $("favBtn").textContent = on ? "★ Favourite" : "☆ Favourite";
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
  $("moreBtn").addEventListener("click", () => { shownCount += PAGE_SIZE; renderGrid(); });
  searchBox.addEventListener("input", () => { shownCount = PAGE_SIZE; renderGrid(); });

  function togglePlay() {
    if (!current) return;
    if (video.paused) video.play().catch(() => {}); else video.pause();
  }
  function toggleFullscreen() {
    const stage = $("stage");
    if (document.fullscreenElement) document.exitFullscreen();
    else if (stage.requestFullscreen) stage.requestFullscreen();
  }
  video.addEventListener("play", () => { $("playBtn").textContent = "Pause"; });
  video.addEventListener("pause", () => { $("playBtn").textContent = "Play"; });
  video.addEventListener("error", () => {
    if (current && !window.Hls) { urlIndex++; tryUrl(); }
  });

  document.addEventListener("keydown", ev => {
    const tag = (document.activeElement || {}).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (ev.code === "Space") { ev.preventDefault(); togglePlay(); }
    else if (ev.key === "f" || ev.key === "F") toggleFullscreen();
    else if (ev.key.startsWith("Arrow")) {
      const tiles = [...grid.querySelectorAll(".tile")];
      const i = tiles.indexOf(document.activeElement);
      if (i < 0) return;
      ev.preventDefault();
      const cols = Math.max(1, Math.round(grid.clientWidth / (tiles[0].clientWidth + 12)));
      const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[ev.key];
      const target = tiles[Math.min(tiles.length - 1, Math.max(0, i + delta))];
      if (target) target.focus();
    }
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
    })
    .catch(() => {
      $("emptyMsg").hidden = false;
      $("emptyMsg").textContent =
        "The channel list failed to load. Opening from a file can block the list — it works on the website (GitHub Pages).";
    });

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
