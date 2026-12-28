"use strict";
const BASE = "https://iptv-org.github.io/iptv/";
const REGIONS = [
  ["★ Favourites", "fav"], ["Kenya", "countries/ke"], ["East Africa", "regions/eaf"],
  ["Africa", "regions/afr"], ["West Africa", "regions/waf"], ["Southern Africa", "regions/saf"],
  ["Middle East", "regions/mideast"], ["Arab World", "regions/arab"], ["Europe", "regions/eur"],
  ["Asia", "regions/asia"], ["South Asia", "regions/sas"], ["North America", "regions/noram"],
  ["Latin America", "regions/latam"], ["Caribbean", "regions/carib"], ["Oceania", "regions/oce"]
];
const BUFFER_SECONDS = 3; // 3000 ms
const PAGE = 100;

const $ = id => document.getElementById(id);
const video = $("video"), list = $("list"), search = $("search");
const cache = {};
let channels = [], found = [], shown = 0, region = "";
let playing = null, playList = [], hls = null, timer = null, bannerTimer = null;
let session = 0, holding = false;

/* ---------- storage ---------- */
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ }
}
let favs = load("rtv.favs", []);
const isFav = c => favs.some(f => f.url === c.url);

/* ---------- playlists ---------- */
function parse(text) {
  const out = [];
  let info = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF")) {
      const attr = k => (line.match(new RegExp(k + '="([^"]*)"')) || [])[1] || "";
      const name = line.replace(/"[^"]*"/g, '""').split(",").slice(1).join(",").trim();
      info = { name: name || "Unnamed", logo: attr("tvg-logo"), group: attr("group-title") };
    } else if (line && !line.startsWith("#") && info) {
      out.push(Object.assign(info, { url: line }));
      info = null;
    }
  }
  return out;
}

async function loadRegion(path) {
  region = path;
  save("rtv.region", path);
  document.querySelectorAll("#regions button").forEach(b => b.classList.toggle("on", b.dataset.path === path));
  channels = [];
  search.value = "";
  list.textContent = "";
  if (path === "fav") { channels = favs.slice(); render(); return; }
  $("count").textContent = "Loading channels…";
  try {
    if (!cache[path]) {
      const res = await fetch(BASE + path + ".m3u");
      if (!res.ok) throw new Error(res.status);
      cache[path] = parse(await res.text());
    }
    if (region !== path) return;
    channels = cache[path];
    render();
  } catch (e) {
    if (region === path) $("count").textContent = "Could not load. Check the internet and select the region again.";
  }
}

function render() {
  const q = search.value.trim().toLowerCase();
  found = channels.filter(c => c.name.toLowerCase().includes(q));
  shown = 0;
  list.textContent = "";
  $("count").textContent = region === "fav" && !channels.length
    ? "No favourites yet. Play a channel, then select Favourite."
    : found.length + " channels";
  addPage();
}

function addPage() {
  for (const c of found.slice(shown, shown + PAGE)) list.append(row(c));
  shown = Math.min(shown + PAGE, found.length);
}

function row(c) {
  const b = document.createElement("button");
  b.className = "ch" + (playing && c.url === playing.url ? " on" : "") + (isFav(c) ? " fav" : "");
  b.dataset.nav = "";
  b.dataset.url = c.url;
  const logo = document.createElement(c.logo ? "img" : "span");
  logo.className = "logo";
  if (c.logo) {
    logo.alt = "";
    logo.loading = "lazy";
    logo.referrerPolicy = "no-referrer";
    logo.onerror = () => { logo.style.visibility = "hidden"; };
    logo.src = c.logo;
  }
  const text = document.createElement("div"), sub = document.createElement("small");
  text.textContent = c.name;
  sub.textContent = c.group;
  text.append(sub);
  b.append(logo, text);
  b.onclick = () => {
    // OK on the channel already playing opens full screen
    if (playing && playing.url === c.url && (hls || video.getAttribute("src"))) { setFull(true); return; }
    playList = found;
    play(c);
  };
  return b;
}

/* ---------- player ---------- */
function status(text) {
  $("overlay").textContent = text || "";
  $("overlay").hidden = !text;
}
function banner(text) {
  clearTimeout(bannerTimer);
  $("banner").textContent = text;
  $("banner").hidden = false;
  bannerTimer = setTimeout(() => { $("banner").hidden = true; }, 3500);
}
function bufferedAhead() {
  const b = video.buffered, t = video.currentTime;
  for (let i = 0; i < b.length; i++) if (b.end(i) > t) return b.end(i) - Math.max(t, b.start(i));
  return 0;
}
function release() { holding = false; clearInterval(timer); status(""); }
function holdForBuffer(id) {
  if (holding) return;
  holding = true;
  video.pause();
  clearInterval(timer);
  const started = Date.now();
  status("Buffering…");
  timer = setInterval(() => {
    if (id !== session) return;
    const ahead = bufferedAhead(), waited = Date.now() - started;
    status("Buffering " + Math.min(100, Math.round(ahead / BUFFER_SECONDS * 100)) + "%");
    if (ahead >= BUFFER_SECONDS || (waited > 10000 && ahead > 0)) {
      release();
      start();
    } else if (waited > 20000) fail();
  }, 250);
}
function start() {
  const p = video.play();
  if (p) p.catch(() => status("Press OK on Play / Pause to start"));
}
function stop() {
  session++;
  release();
  if (hls) { hls.destroy(); hls = null; }
  video.removeAttribute("src");
  video.load();
}
function fail() {
  stop();
  status("This channel is unavailable. It may be offline or blocked. Try the next one.");
}
function play(c) {
  stop();
  const id = session;
  playing = c;
  save("rtv.last", c);
  $("now").textContent = c.name;
  banner(c.name);
  list.querySelectorAll(".ch").forEach(b => b.classList.toggle("on", b.dataset.url === c.url));
  updateFavButton();
  if (location.protocol === "https:" && c.url.startsWith("http:")) {
    status("This channel uses an http link, which browsers block on https sites.");
    return;
  }
  if (/\.m3u8(\?|$)/i.test(c.url) && window.Hls && Hls.isSupported()) {
    let retried = false;
    hls = new Hls({ maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, capLevelToPlayerSize: true });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (id !== session || !d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !retried) { retried = true; hls.recoverMediaError(); }
      else fail();
    });
    hls.loadSource(c.url);
    hls.attachMedia(video);
  } else {
    video.src = c.url;
    video.load();
  }
  holdForBuffer(id);
}
function zap(step) {
  if (!playList.length) playList = found;
  if (!playList.length) return;
  let i = playing ? playList.findIndex(c => c.url === playing.url) : -1;
  i = i < 0 ? 0 : (i + step + playList.length) % playList.length;
  play(playList[i]);
}
function toggle() {
  if (!playing) return;
  if (!hls && !video.getAttribute("src")) play(playing);
  else if (video.paused) { release(); start(); }
  else video.pause();
}
function updateFavButton() {
  $("fav").textContent = playing && isFav(playing) ? "Remove favourite" : "Favourite";
}
function toggleFav() {
  if (!playing) return;
  favs = isFav(playing) ? favs.filter(f => f.url !== playing.url) : favs.concat(playing);
  save("rtv.favs", favs);
  updateFavButton();
  if (region === "fav") { channels = favs.slice(); render(); }
  else list.querySelectorAll(".ch").forEach(b => b.classList.toggle("fav", favs.some(f => f.url === b.dataset.url)));
}

/* ---------- full screen ---------- */
const isFull = () => document.body.classList.contains("full");
function setFull(on, fromHistory) {
  if (on === isFull()) return;
  document.body.classList.toggle("full", on);
  if (on) {
    // a history entry lets the TV's Back button leave full screen
    history.pushState({ full: true }, "");
    if (document.activeElement) document.activeElement.blur();
    const req = document.documentElement.requestFullscreen;
    if (req) { const p = req.call(document.documentElement); if (p) p.catch(() => {}); }
    if (playing) banner(playing.name);
  } else {
    if (!fromHistory && history.state && history.state.full) history.back();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const current = list.querySelector(".ch.on");
    focusOn(current || $("full"));
  }
}
window.addEventListener("popstate", () => setFull(false, true));
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setFull(false); });

/* ---------- remote control ---------- */
function focusOn(el) {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}
const inZone = name => Array.from(document.querySelectorAll('[data-zone="' + name + '"] button'));
const current = name => document.querySelector('[data-zone="' + name + '"] .on');

function move(dir) {
  const el = document.activeElement;
  const zone = el && el.closest("[data-zone]");
  const name = el === search ? "search" : zone && zone.dataset.zone;
  const toRegions = () => focusOn(current("regions") || inZone("regions")[0]);
  const toList = () => focusOn(current("list") || inZone("list")[0] || search);

  if (name === "regions" || name === "list") {
    let items = inZone(name);
    let i = items.indexOf(el);
    if (dir === "down") {
      if (name === "list" && i >= items.length - 3 && shown < found.length) { addPage(); items = inZone(name); }
      focusOn(items[i + 1]);
    } else if (dir === "up") {
      if (i > 0) focusOn(items[i - 1]);
      else if (name === "list") focusOn(search);
    } else if (dir === "right") {
      if (name === "regions") toList();
      else focusOn($("toggle"));
    } else if (name === "list") toRegions();
  } else if (name === "search") {
    if (dir === "down") focusOn(inZone("list")[0]);
    else if (dir === "left") toRegions();
    else if (dir === "right") focusOn($("toggle"));
  } else if (name === "controls") {
    const items = inZone(name), i = items.indexOf(el);
    if (dir === "right") focusOn(items[i + 1]);
    else if (dir === "left") { if (i > 0) focusOn(items[i - 1]); else toList(); }
  } else toRegions();
}

const ARROWS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
document.addEventListener("keydown", e => {
  const key = e.key, code = e.keyCode;
  const back = key === "Escape" || key === "GoBack" || key === "BrowserBack" || code === 461 || code === 10009 ||
               (key === "Backspace" && document.activeElement !== search);

  if (key === "MediaPlayPause" || code === 179 || code === 415 || code === 19) { e.preventDefault(); toggle(); return; }
  if (key === "MediaTrackNext" || key === "ChannelUp" || key === "PageUp" || code === 427) { e.preventDefault(); zap(1); return; }
  if (key === "MediaTrackPrevious" || key === "ChannelDown" || key === "PageDown" || code === 428) { e.preventDefault(); zap(-1); return; }

  if (back) {
    e.preventDefault();
    if (isFull()) setFull(false);
    else focusOn(current("regions"));
    return;
  }
  if (isFull()) {
    e.preventDefault();
    if (key === "ArrowUp") zap(1);
    else if (key === "ArrowDown") zap(-1);
    else if (key === "Enter") { if (holding || !playing) return; banner(playing.name); toggle(); }
    else if (playing) banner(playing.name);
    return;
  }
  const dir = ARROWS[key];
  if (!dir) return;
  // left/right still move the text cursor while typing
  if (document.activeElement === search && search.value && (dir === "left" || dir === "right")) return;
  e.preventDefault();
  move(dir);
});

/* ---------- start ---------- */
video.addEventListener("waiting", () => { if (!holding && video.currentTime > 0 && !video.seeking) holdForBuffer(session); });
video.addEventListener("playing", () => { if (!holding) status(""); });
video.addEventListener("error", () => { if (!hls && video.getAttribute("src")) fail(); });
$("screen").onclick = () => setFull(!isFull());
$("prev").onclick = () => zap(-1);
$("next").onclick = () => zap(1);
$("toggle").onclick = toggle;
$("fav").onclick = toggleFav;
$("full").onclick = () => setFull(true);
search.oninput = render;
list.addEventListener("scroll", () => {
  if (shown < found.length && list.scrollTop + list.clientHeight > list.scrollHeight - 300) addPage();
});

REGIONS.forEach(([name, path]) => {
  const b = document.createElement("button");
  b.textContent = name;
  b.dataset.path = path;
  b.dataset.nav = "";
  b.onclick = () => loadRegion(path);
  $("regions").append(b);
});
const last = load("rtv.last", null);
if (last) { playing = last; $("now").textContent = last.name; updateFavButton(); status("Press Play / Pause to resume"); }
loadRegion(load("rtv.region", "countries/ke"));
focusOn(current("regions"));
