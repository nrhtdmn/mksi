import {
  distanceM,
  bearingMil,
  destination,
  arcPoints,
  fmtDist,
  fmtArea,
  circleArea,
  polygonArea,
  pathLength,
  perimeterLength,
  compassName,
  windNameTr,
  degToMil,
  bearingDeg,
  toDms,
  fmtUtm,
  toUtm,
  fromUtm,
  utmZoneFor,
  fmtDuration,
} from "./geo.js";
import { toGpx, toKml, parseGeoText } from "./gpx.js";
import { snapshot2d, snapshot3d } from "./snapshot.js";
import {
  loadState,
  saveState,
  exportJson,
  parseImport,
  downloadJson,
  exportFileName,
} from "./storage.js";
import { getSlopeNear, getWeather, getElevationProfile } from "./weather.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let state = {
  points: [],
  drawings: [],
  shapes: [],
  settings: {
    layer: "hybrid",
    lastLat: 39.92,
    lastLon: 32.85,
    lastZoom: 12,
    lastBearing: 0,
    lastPitch: 60,
    view3d: false,
    chromeHidden: false,
    hidePointsLayer: false,
    hideShapesLayer: false,
  },
};

let map;
let map3d = null;
let layers = {};
let gpsMarker = null;
let gpsAccuracy = null;
let lastGps = null;
let lastFocus = { lat: 39.92, lon: 32.85 };
let activeTool = null;
let pickMode = null; // circle | arc | savept | parsel | measure1 | measure2
let measureKind = "measure";
let tempLayer;
let savedLayer;
let measurePts = [];
let areaPts = [];
let drawLine = null;
let drawing = false;
let drawPointers = new Set();
let drawMultiTouch = false;
let drawStrokes = [];
let drawStrokePts = []; // current stroke [{lat,lon}]
let drawLastPx = null; // {x,y} last pixel for spacing
let drawPrimaryId = null;
let pendingShape = null;
let nameCallback = null;
let tracking = false;
let trackPts = [];
let trackLine = null;
let wakeLockSentinel = null;
let quickPoint = null;
let lastWeather = null;
let navTarget = null; // { lat, lon, name }
let navLayer = null;
let deviceHeading = null; // derece, pusula
let compassFollow = false;
let gridLayer = null;
let map3dLabelMarkers = [];
let map3dGpsMarker = null;
let trackTimes = [];
let trackAlts = [];
let profileData = null;

function toast(msg, ms = 2200) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), ms);
}

const COLOR_PRESETS = [
  "#3d9a6a",
  "#e8b84a",
  "#4a9fd4",
  "#d64545",
  "#c45c26",
  "#9b59b6",
  "#1abc9c",
  "#ecf0f1",
];

function initSwatches(containerId, inputId) {
  const box = $(containerId);
  const input = $(inputId);
  if (!box || !input) return;
  box.innerHTML = COLOR_PRESETS.map(
    (c) =>
      `<button type="button" class="swatch${input.value.toLowerCase() === c.toLowerCase() ? " active" : ""}" data-color="${c}" style="background:${c}" title="${c}"></button>`
  ).join("");
  box.onclick = (e) => {
    const b = e.target.closest(".swatch");
    if (!b) return;
    input.value = b.dataset.color;
    box.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("active", s === b));
  };
  input.addEventListener("input", () => {
    box.querySelectorAll(".swatch").forEach((s) => {
      s.classList.toggle("active", s.dataset.color.toLowerCase() === input.value.toLowerCase());
    });
  });
}

function openEditShape(index) {
  const sh = state.shapes[index];
  if (!sh || (sh.type !== "circle" && sh.type !== "arc" && sh.type !== "area")) {
    return toast("Bu şekil düzenlenemez");
  }
  $("#editShapeIndex").value = String(index);
  $("#editShapeTitle").textContent =
    sh.type === "circle" ? "Daire düzenle" : sh.type === "arc" ? "Kavis düzenle" : "Alan düzenle";
  $("#editShapeName").value = sh.name || "";
  $("#editShapeColor").value =
    sh.color || (sh.type === "circle" ? "#3d9a6a" : sh.type === "arc" ? "#e8b84a" : "#4a9fd4");
  initSwatches("#editSwatches", "#editShapeColor");
  const isCircle = sh.type === "circle";
  const isArc = sh.type === "arc";
  $("#editCircleWrap").classList.toggle("hidden", !isCircle);
  $("#editArcWrap").classList.toggle("hidden", !isArc);
  if (isCircle) {
    $("#editCircleRadius").value = sh.radius || 500;
  } else if (isArc) {
    $("#editArcBearing").value = sh.mainMil ?? 3200;
    $("#editArcDist").value = sh.dist || 1000;
    $("#editArcRight").value = sh.right ?? 50;
    $("#editArcLeft").value = sh.left ?? 60;
  }
  openSheet("#sheetEditShape");
}

function saveEditShape() {
  const index = Number($("#editShapeIndex").value);
  const sh = state.shapes[index];
  if (!sh) return toast("Şekil yok");
  sh.name = $("#editShapeName").value.trim() || sh.name || defaultLabel(sh);
  sh.color = $("#editShapeColor").value || sh.color;
  if (sh.type === "circle") {
    const r = Number($("#editCircleRadius").value) || sh.radius;
    sh.radius = r;
    sh.area = circleArea(r);
    sh.summary = `r=${r}m · ${fmtArea(sh.area)}`;
  } else if (sh.type === "arc" && sh.center) {
    const main = Number($("#editArcBearing").value) || 0;
    const dist = Number($("#editArcDist").value) || 1000;
    const right = Number($("#editArcRight").value) || 0;
    const left = Number($("#editArcLeft").value) || 0;
    const { pts, startMil, endMil, mainMil } = arcPoints(
      sh.center.lat,
      sh.center.lon,
      main,
      dist,
      left,
      right
    );
    sh.mainMil = mainMil;
    sh.dist = dist;
    sh.right = right;
    sh.left = left;
    sh.startMil = startMil;
    sh.endMil = endMil;
    sh.pts = pts;
    sh.summary = `${mainMil} · ${dist}m`;
  } else if (sh.type === "area") {
    sh.summary = fmtArea(sh.area);
  }
  persist();
  renderSaved();
  closeSheets();
  toast(`Güncellendi: ${sh.name}`);
}

function toMgrs(lat, lon) {
  try {
    if (typeof mgrs !== "undefined") return mgrs.forward([lon, lat], 5);
  } catch (_) {}
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

function fromMgrs(str) {
  const s = String(str || "").trim();
  if (!s) throw new Error("MGRS boş");
  const compact = s.replace(/\s/g, "");
  const [lon, lat] = mgrs.toPoint(compact);
  return { lat, lon };
}

/** MGRS veya "lat,lon" / "lat lon" */
function parseCoordInput(raw) {
  const s = String(raw || "").trim();
  if (!s) throw new Error("Boş");
  const ll = s.match(/^(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)$/);
  if (ll) {
    const lat = Number(ll[1].replace(",", "."));
    const lon = Number(ll[2].replace(",", "."));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Geçersiz enlem/boylam");
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error("Geçersiz enlem/boylam");
    return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
  }
  try {
    const { lat, lon } = fromMgrs(s);
    return { lat, lon, label: toMgrs(lat, lon) };
  } catch (_) {
    throw new Error("Koordinat çözülemedi");
  }
}

let quickSearchHit = null; // { lat, lon, name }

function fillQgAddFromCenter() {
  if (!map) return;
  const c = map.getCenter();
  const lat = c.lat;
  const lon = c.lng;
  const mgrsEl = $("#qgAddMgrs");
  const latEl = $("#qgAddLat");
  const lonEl = $("#qgAddLon");
  if (mgrsEl) mgrsEl.value = toMgrs(lat, lon);
  if (latEl) latEl.value = lat.toFixed(6);
  if (lonEl) lonEl.value = lon.toFixed(6);
}

function syncQgAddFmt() {
  const fmt = $("#qgAddFmt")?.value || "mgrs";
  $("#qgAddMgrsWrap")?.classList.toggle("hidden", fmt !== "mgrs");
  $("#qgAddLlWrap")?.classList.toggle("hidden", fmt !== "ll");
  fillQgAddFromCenter();
}

function setQuickGoTab(tab) {
  $$("#quickGoTabs .tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.qtab === tab));
  $("#quickGoAdd")?.classList.toggle("hidden", tab !== "add");
  $("#quickGoSearch")?.classList.toggle("hidden", tab !== "search");
  if (tab === "add") {
    syncQgAddFmt();
    setTimeout(() => {
      if ($("#qgAddFmt")?.value === "mgrs") $("#qgAddName")?.focus();
      else $("#qgAddName")?.focus();
    }, 50);
  } else {
    setTimeout(() => $("#qgSearchInput")?.focus(), 50);
  }
}

function openQuickGoSheet() {
  quickSearchHit = null;
  $("#qgSearchResults").innerHTML = "";
  $("#qgSearchActions").hidden = true;
  $("#qgAddName").value = "";
  $("#qgSearchInput").value = "";
  $("#qgAddFmt").value = "mgrs";
  fillQgAddFromCenter();
  setQuickGoTab("add");
  openSheet("#sheetQuickGo");
}

function goToLatLon(lat, lon, zoom = 15) {
  map.setView([lat, lon], Math.max(map.getZoom(), zoom), { animate: true });
  updateInfo(lat, lon);
}

function selectQuickSearchHit(hit, fly = true) {
  quickSearchHit = hit;
  $("#qgSearchActions").hidden = !hit;
  $$("#qgSearchResults li").forEach((li) => {
    const on = Number(li.dataset.qgI) === hit?._i;
    li.classList.toggle("active", on);
    const mark = li.querySelector(".qg-pick");
    if (mark) mark.textContent = on ? "●" : "○";
  });
  if (fly && hit) {
    goToLatLon(hit.lat, hit.lon);
    toast("Konum seçildi — eklemek için Ekle");
  }
}

async function runQuickSearch() {
  const q = ($("#qgSearchInput")?.value || "").trim();
  const list = $("#qgSearchResults");
  const actions = $("#qgSearchActions");
  quickSearchHit = null;
  actions.hidden = true;
  if (!q) {
    list.innerHTML = `<li><div class="meta"><div class="sub">Arama yazın</div></div></li>`;
    return;
  }

  const hits = [];

  // 1) Koordinat / MGRS
  try {
    const c = parseCoordInput(q);
    hits.push({ lat: c.lat, lon: c.lon, name: c.label, sub: "Koordinat", source: "coord" });
  } catch (_) {}

  // 2) Kayıtlı noktalar
  const ql = q.toLocaleLowerCase("tr");
  for (const p of state.points) {
    const hay = `${p.name} ${p.mgrs || ""}`.toLocaleLowerCase("tr");
    if (hay.includes(ql)) {
      hits.push({
        lat: p.lat,
        lon: p.lon,
        name: p.name,
        sub: p.mgrs || toMgrs(p.lat, p.lon),
        source: "saved",
      });
    }
  }

  // 3) Yer adı (Nominatim — çevrimiçi)
  if (navigator.onLine && hits.length < 8) {
    try {
      toast("Aranıyor…");
      const url =
        `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=tr&q=` +
        encodeURIComponent(q);
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const data = await res.json();
        for (const row of data) {
          const lat = Number(row.lat);
          const lon = Number(row.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          hits.push({
            lat,
            lon,
            name: row.display_name?.split(",")[0] || q,
            sub: row.display_name || "",
            source: "geo",
          });
        }
      }
    } catch (_) {
      /* offline / network */
    }
  }

  if (!hits.length) {
    list.innerHTML = `<li><div class="meta"><div class="sub">Sonuç yok</div></div></li>`;
    return;
  }

  list.innerHTML = hits
    .slice(0, 12)
    .map((h, i) => {
      h._i = i;
      return `<li data-qg-i="${i}" class="qg-hit">
        <div class="meta">
          <div class="name">${escapeHtml(h.name)}</div>
          <div class="sub">${escapeHtml(h.sub)}</div>
        </div>
        <span class="qg-pick" aria-hidden="true">○</span>
      </li>`;
    })
    .join("");

  // store on element
  list._hits = hits.slice(0, 12);
  if (list._hits.length === 1) selectQuickSearchHit(list._hits[0], true);
}

function doQuickAdd() {
  try {
    let lat;
    let lon;
    if ($("#qgAddFmt").value === "mgrs") {
      ({ lat, lon } = fromMgrs($("#qgAddMgrs").value));
    } else {
      lat = Number($("#qgAddLat").value);
      lon = Number($("#qgAddLon").value);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Geçersiz enlem/boylam");
    }
    const name = $("#qgAddName").value.trim() || toMgrs(lat, lon);
    savePointAt(lat, lon, name);
    closeSheets();
  } catch (err) {
    toast("Hata: " + (err.message || err));
  }
}

function uid() {
  return crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setNetDot() {
  const d = $("#netDot");
  d.classList.toggle("online", navigator.onLine);
  d.classList.toggle("offline", !navigator.onLine);
}

function openSheet(id) {
  closeSheets();
  $("#backdrop").classList.add("open");
  $(id)?.classList.add("open");
}

function closeSheets() {
  $("#backdrop").classList.remove("open");
  $$(".sheet").forEach((s) => s.classList.remove("open"));
}

/** Kullanıcı X / arka plan ile kapattı: kaydedilmemiş işlemi iptal et */
function userCloseSheets() {
  // Profil, kaydedilmemiş bir sonuçtan açıldıysa sonuca geri dön
  if ($("#sheetProfile")?.classList.contains("open") && pendingShape) {
    openSheet("#sheetResult");
    return;
  }
  const resultOpen = $("#sheetResult")?.classList.contains("open");
  const nameOpen = $("#sheetName")?.classList.contains("open");
  const toolSheetOpen = [
    "#sheetMeasure",
    "#sheetCircle",
    "#sheetArc",
    "#sheetSavePt",
    "#sheetParsel",
    "#sheetQuick",
  ].some((id) => $(id)?.classList.contains("open"));

  closeSheets();

  if (resultOpen || nameOpen) {
    abortUnsavedWork();
    return;
  }

  // Araç menüsü kapanınca henüz kaydedilmemiş seçim / geçici çizim de bitsin
  if (toolSheetOpen && (pickMode || measurePts.length || pendingShape || (activeTool === "area" && areaPts.length))) {
    abortUnsavedWork();
  }
}

function abortUnsavedWork() {
  const hadWork =
    !!pendingShape ||
    !!pickMode ||
    measurePts.length > 0 ||
    areaPts.length > 0 ||
    !!nameCallback;

  nameCallback = null;
  cancelPick();
  clearTemp();
  areaPts = [];

  if (activeTool === "area") {
    map?.doubleClickZoom?.enable();
  }
  if (activeTool && activeTool !== "draw" && activeTool !== "track") {
    activeTool = null;
    clearToolHighlight();
  }
  setModeBanner("");
  if (hadWork) toast("İşlem iptal edildi");
}

function setModeBanner(text) {
  const b = $("#modeBanner");
  if (!text) {
    b.classList.remove("show");
    b.textContent = "";
    return;
  }
  b.textContent = text;
  b.classList.add("show");
}

function resetMapInteractions() {
  if (!map) return;
  map.dragging.enable();
  map.doubleClickZoom.enable();
  if (map.touchZoom) map.touchZoom.enable();
  if (map.scrollWheelZoom) map.scrollWheelZoom.enable();
  if (map.tap) map.tap.enable();
  const el = map.getContainer();
  el.classList.remove("draw-mode");
  el.style.touchAction = "";
}

function enterDrawInteractions() {
  if (!map) return;
  map.dragging.disable();
  map.doubleClickZoom.disable();
  if (map.tap) map.tap.disable();
  const el = map.getContainer();
  el.classList.add("draw-mode");
  el.style.touchAction = "none";
}

function clearToolHighlight() {
  $$("#toolbar .btn").forEach((b) => b.classList.remove("active"));
}

function highlightTool(name) {
  $$("#toolbar .btn").forEach((b) => b.classList.toggle("active", b.dataset.tool === name));
}

function fillPointSelects() {
  const opts =
    state.points.length === 0
      ? `<option value="">— kayıtlı nokta yok —</option>`
      : state.points
          .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
          .join("");
  ["#measureFrom", "#measureTo", "#circleSavedPt", "#arcSavedPt", "#parselSavedPt"].forEach((sel) => {
    const el = $(sel);
    if (el) el.innerHTML = opts;
  });
}

function getPointById(id) {
  return state.points.find((p) => p.id === id) || null;
}

function exitDrawMode(clearStrokes = true) {
  if (clearStrokes) drawStrokes = [];
  discardCurrentStroke();
  drawPointers.clear();
  drawMultiTouch = false;
  $("#drawBar").hidden = true;
  resetMapInteractions();
  autoHideChromeForDraw(false);
}

function closeDrawTool() {
  exitDrawMode(true);
  clearTemp();
  activeTool = null;
  clearToolHighlight();
  setModeBanner("");
}

function setTool(name) {
  if (view3dActive() && name !== "weather") {
    toast("Çizim için önce 3D’yi kapatın (Katmanlar)");
    return;
  }
  if (tracking && name !== "track" && name !== "finishArea") {
    stopTrack(false);
  }

  const leavingDraw = activeTool === "draw" && name !== "draw";
  if (leavingDraw) exitDrawMode(true);

  cancelPick();
  if (name !== "area" && name !== "finishArea") {
    areaPts = [];
  }
  if (name !== "draw") resetMapInteractions();

  activeTool = name;
  highlightTool(name);

  if (name === "measure" || name === "bearing") {
    measureKind = name;
    $("#measureSheetTitle").textContent = name === "measure" ? "Mesafe" : "İstikamet";
    fillPointSelects();
    $("#measureMode").value = "map";
    $("#measureSavedFields").classList.add("hidden");
    $("#measureName").value = "";
    openSheet("#sheetMeasure");
  } else if (name === "circle") {
    fillPointSelects();
    syncCircleCenterUi();
    openSheet("#sheetCircle");
  } else if (name === "arc") {
    fillPointSelects();
    syncArcCenterUi();
    openSheet("#sheetArc");
  } else if (name === "savept") {
    syncSavePtUi();
    openSheet("#sheetSavePt");
  } else if (name === "parsel") {
    fillPointSelects();
    syncParselSrcUi();
    openSheet("#sheetParsel");
  } else if (name === "area") {
    areaPts = [];
    clearTemp();
    map.doubleClickZoom.disable();
    setModeBanner("Köşeleri işaretle — Bitir ile tamamla");
    toast("Alan: köşeleri işaretleyin");
  } else if (name === "finishArea") {
    if (tracking) finishTrackSave();
    else finishArea();
  } else if (name === "track") {
    startTrack();
  } else if (name === "draw") {
    enterDrawInteractions();
    $("#drawBar").hidden = false;
    autoHideChromeForDraw(true);
    setModeBanner("Kalem: tek parmak çiz, iki parmak gez");
    toast("Tek parmak: çiz · İki parmak: gez");
  } else if (name === "weather") {
    refreshWeather();
    activeTool = null;
    clearToolHighlight();
    setModeBanner("");
  } else {
    setModeBanner("");
    $("#drawBar").hidden = true;
  }
}

function cancelPick() {
  const wasMulti = pickMode === "measureMulti";
  pickMode = null;
  drawing = false;
  measurePts = [];
  const bar = $("#measureBar");
  if (bar) bar.hidden = true;
  if (wasMulti) map?.doubleClickZoom?.enable();
}

function clearTemp() {
  tempLayer.clearLayers();
  pendingShape = null;
}

function persist() {
  if (view3dActive() && map3d) {
    const c = map3d.getCenter();
    state.settings.lastLat = c.lat;
    state.settings.lastLon = c.lng;
    state.settings.lastZoom = map3d.getZoom();
    state.settings.lastBearing = map3d.getBearing();
    state.settings.lastPitch = map3d.getPitch();
  } else if (map) {
    const c = map.getCenter();
    state.settings.lastLat = c.lat;
    state.settings.lastLon = c.lng;
    state.settings.lastZoom = map.getZoom();
    if (typeof map.getBearing === "function") {
      state.settings.lastBearing = map.getBearing();
    }
  }
  return saveState(state);
}

function view3dActive() {
  return !!(state.settings.view3d && map3d);
}

function getViewCenter() {
  if (view3dActive()) {
    const c = map3d.getCenter();
    return { lat: c.lat, lon: c.lng };
  }
  const c = map.getCenter();
  return { lat: c.lat, lon: c.lng };
}

function getViewZoom() {
  if (view3dActive()) return map3d.getZoom();
  return map.getZoom();
}

function flyViewTo(lat, lon, zoom, opts = {}) {
  const z = zoom ?? getViewZoom();
  if (view3dActive()) {
    map3d.easeTo({
      center: [lon, lat],
      zoom: z,
      duration: opts.animate === false ? 0 : 600,
    });
    return;
  }
  map.setView([lat, lon], z, { animate: opts.animate !== false });
}

function build3dStyle(layerName) {
  const name = layerName || state.settings.layer || "hybrid";
  const sources = {
    terrainSource: {
      type: "raster-dem",
      url: "https://tiles.mapterhorn.com/tilejson.json",
    },
    hillshadeSource: {
      type: "raster-dem",
      url: "https://tiles.mapterhorn.com/tilejson.json",
    },
  };
  const layers3d = [];

  if (name === "street") {
    sources.base = {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap",
      maxzoom: 19,
    };
    layers3d.push({ id: "base", type: "raster", source: "base" });
  } else if (name === "topo") {
    sources.base = {
      type: "raster",
      tiles: ["https://a.tile.opentopomap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap, SRTM | © OpenTopoMap",
      maxzoom: 17,
    };
    layers3d.push({ id: "base", type: "raster", source: "base" });
  } else {
    sources.sat = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      attribution: "© Esri",
      maxzoom: 19,
    };
    sources.labels = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
    };
    layers3d.push({ id: "sat", type: "raster", source: "sat" });
    layers3d.push({
      id: "labels",
      type: "raster",
      source: "labels",
      paint: { "raster-opacity": 0.85 },
    });
  }

  layers3d.push({
    id: "hills",
    type: "hillshade",
    source: "hillshadeSource",
    paint: { "hillshade-shadow-color": "#473B24" },
  });

  return {
    version: 8,
    sources,
    layers: layers3d,
    terrain: { source: "terrainSource", exaggeration: 1.35 },
    sky: {},
  };
}

function circleRingLonLat(lat, lon, radiusM, steps = 64) {
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const mil = (i / steps) * 6400;
    const p = destination(lat, lon, mil, radiusM);
    coords.push([p.lon, p.lat]);
  }
  return coords;
}

function buildOverlayCollections() {
  const lines = [];
  const fills = [];
  const s = state.settings || {};

  const pushLine = (pts, color, width = 3) => {
    if (!pts || pts.length < 2) return;
    lines.push({
      type: "Feature",
      properties: { color: color || "#e8b84a", width },
      geometry: {
        type: "LineString",
        coordinates: pts.map((p) => [p.lon, p.lat]),
      },
    });
  };
  const pushFill = (pts, color) => {
    if (!pts || pts.length < 3) return;
    const ring = pts.map((p) => [p.lon, p.lat]);
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
    fills.push({
      type: "Feature",
      properties: { color: color || "#4a9fd4" },
      geometry: { type: "Polygon", coordinates: [ring] },
    });
  };

  if (!s.hideShapesLayer) {
    for (const sh of state.shapes) {
      if (!isItemVisible(sh)) continue;
      const color = sh.color || "#4a9fd4";
      if (sh.type === "circle" && sh.center && sh.radius) {
        fills.push({
          type: "Feature",
          properties: { color: color || "#3d9a6a" },
          geometry: {
            type: "Polygon",
            coordinates: [circleRingLonLat(sh.center.lat, sh.center.lon, sh.radius)],
          },
        });
        pushLine(
          [
            { lat: sh.center.lat, lon: sh.center.lon },
            destination(sh.center.lat, sh.center.lon, 1600, sh.radius),
          ],
          color || "#3d9a6a",
          2
        );
      } else if (sh.type === "area" || sh.type === "parsel") {
        pushFill(sh.pts, color);
      } else if (sh.type === "arc" && sh.pts?.length) {
        pushLine(sh.pts, color || "#e8b84a", 3);
      } else if (sh.pts?.length >= 2) {
        pushLine(sh.pts, color || (sh.type === "track" ? "#e85d4a" : "#3d9a6a"), sh.type === "track" ? 4 : 3);
      }
    }
    for (const d of state.drawings) {
      if (!isItemVisible(d)) continue;
      const strokes = d.strokes?.length ? d.strokes : d.pts ? [d.pts] : [];
      for (const stroke of strokes) pushLine(stroke, "#e8b84a", 3);
    }
  }

  // Anlık (henüz kaydedilmemiş) çizim / iz / bekleyen şekil — fotoğrafta da görünsün
  if (drawStrokes?.length) {
    for (const stroke of drawStrokes) pushLine(stroke, "#e8b84a", 3);
  }
  if (drawStrokePts?.length >= 2) pushLine(drawStrokePts, "#e8b84a", 3);
  if (tracking && trackPts?.length >= 2) pushLine(trackPts, "#e85d4a", 4);
  if (pendingShape) {
    const sh = pendingShape;
    const color = sh.color || "#4a9fd4";
    if (sh.type === "circle" && sh.center && sh.radius) {
      fills.push({
        type: "Feature",
        properties: { color },
        geometry: {
          type: "Polygon",
          coordinates: [circleRingLonLat(sh.center.lat, sh.center.lon, sh.radius)],
        },
      });
    } else if (sh.type === "area" || sh.type === "parsel") {
      pushFill(sh.pts, color);
    } else if (sh.pts?.length >= 2) {
      pushLine(sh.pts, color, sh.type === "track" ? 4 : 3);
    }
  }
  if (navTarget && lastGps) pushLine([lastGps, navTarget], "#e85d4a", 3);
  if (areaPts?.length >= 2) pushLine(areaPts, "#4a9fd4", 2);
  if (measurePts?.length >= 2) pushLine(measurePts, "#e8b84a", 2);

  return {
    lines: { type: "FeatureCollection", features: lines },
    fills: { type: "FeatureCollection", features: fills },
  };
}

function sync3dPoints() {
  if (!map3d || !map3d.getSource("mksi-points")) return;
  const s = state.settings || {};
  const features =
    s.hidePointsLayer
      ? []
      : state.points
          .filter((p) => !p.hidden)
          .map((p) => ({
            type: "Feature",
            properties: { name: p.name || "Nokta", id: p.id },
            geometry: { type: "Point", coordinates: [p.lon, p.lat] },
          }));
  map3d.getSource("mksi-points").setData({ type: "FeatureCollection", features });
}

function sync3dOverlays() {
  if (!map3d) return;
  const { lines, fills } = buildOverlayCollections();
  if (map3d.getSource("mksi-lines")) map3d.getSource("mksi-lines").setData(lines);
  if (map3d.getSource("mksi-fills")) map3d.getSource("mksi-fills").setData(fills);
  sync3dPoints();
  sync3dLabels();
  sync3dGps();
}

function ensure3dPointLayers() {
  if (!map3d) return;
  if (!map3d.getSource("mksi-fills")) {
    map3d.addSource("mksi-fills", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map3d.getSource("mksi-lines")) {
    map3d.addSource("mksi-lines", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map3d.getSource("mksi-points")) {
    map3d.addSource("mksi-points", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map3d.getLayer("mksi-fills-fill")) {
    map3d.addLayer({
      id: "mksi-fills-fill",
      type: "fill",
      source: "mksi-fills",
      paint: {
        "fill-color": ["coalesce", ["get", "color"], "#4a9fd4"],
        "fill-opacity": 0.28,
      },
    });
  }
  if (!map3d.getLayer("mksi-fills-outline")) {
    map3d.addLayer({
      id: "mksi-fills-outline",
      type: "line",
      source: "mksi-fills",
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#4a9fd4"],
        "line-width": 2.5,
      },
    });
  }
  if (!map3d.getLayer("mksi-lines-line")) {
    map3d.addLayer({
      id: "mksi-lines-line",
      type: "line",
      source: "mksi-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#e8b84a"],
        "line-width": ["coalesce", ["get", "width"], 3],
      },
    });
  }
  if (!map3d.getLayer("mksi-points-circle")) {
    map3d.addLayer({
      id: "mksi-points-circle",
      type: "circle",
      source: "mksi-points",
      paint: {
        "circle-radius": 7,
        "circle-color": "#1a2332",
        "circle-stroke-width": 3,
        "circle-stroke-color": "#e8b84a",
      },
    });
  }
  sync3dOverlays();
}

/** 2D'deki tüm yazı etiketlerini (isim, mesafe, alan…) 3D'ye HTML işaret olarak taşı */
function sync3dLabels() {
  map3dLabelMarkers.forEach((m) => m.remove());
  map3dLabelMarkers = [];
  if (!map3d || typeof maplibregl === "undefined") return;
  const add = (layer) =>
    layer?.eachLayer((l) => {
      if (!(l instanceof L.Marker)) return;
      const html = l.options.icon?.options?.html;
      if (!html) return;
      const ll = l.getLatLng();
      const el = document.createElement("div");
      el.className = "map3d-label";
      el.innerHTML = html;
      const mk = new maplibregl.Marker({ element: el, anchor: "top-left" })
        .setLngLat([ll.lng, ll.lat])
        .addTo(map3d);
      map3dLabelMarkers.push(mk);
    });
  add(savedLayer);
  add(tempLayer);
  if (navLayer) add(navLayer);
}

function sync3dGps() {
  if (!map3d || typeof maplibregl === "undefined" || !lastGps) return;
  if (!map3dGpsMarker) {
    const el = document.createElement("div");
    el.className = "gps-dot-3d";
    map3dGpsMarker = new maplibregl.Marker({ element: el }).setLngLat([lastGps.lon, lastGps.lat]).addTo(map3d);
  } else {
    map3dGpsMarker.setLngLat([lastGps.lon, lastGps.lat]);
  }
}

function loadBrandImage() {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = "icons/nd-logo.png?v=2";
  });
}

async function stampBrandOnCanvas(sourceCanvas) {
  const out = document.createElement("canvas");
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext("2d");
  ctx.drawImage(sourceCanvas, 0, 0);

  const wrap = $("#mapWrap");
  const cssW = wrap?.clientWidth || sourceCanvas.width;
  const scale = sourceCanvas.width / cssW;
  const logoSize = 52 * scale;
  const pad = 10 * scale;

  try {
    const img = await loadBrandImage();
    ctx.globalAlpha = 0.72;
    ctx.drawImage(img, pad, out.height - pad - logoSize, logoSize, logoSize);
  } catch (_) {}

  ctx.globalAlpha = 0.85;
  ctx.fillStyle = "#f2f5f8";
  ctx.textAlign = "left";
  ctx.font = `700 ${Math.max(12, 11 * scale)}px system-ui, sans-serif`;
  const textX = pad + logoSize + 8 * scale;
  const line = Math.max(14, 13 * scale);
  ctx.shadowColor = "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 3 * scale;
  ctx.fillText("NURHAT", textX, out.height - pad - line);
  ctx.fillText("DUMAN", textX, out.height - pad);
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
  return out;
}

async function downloadCanvasPng(canvas, filename) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG oluşturulamadı"))),
      "image/png"
    );
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function enable3dView() {
  if (typeof maplibregl === "undefined") {
    toast("3D kütüphanesi yüklenemedi");
    state.settings.view3d = false;
    return;
  }
  if (tracking) stopTrack(false);
  if (activeTool === "draw") exitDrawMode(true);
  abortUnsavedWork();

  const wrap = $("#mapWrap");
  const el = $("#map3d");
  if (!el) return;

  const c = map.getCenter();
  const zoom = map.getZoom();
  const bearing = typeof map.getBearing === "function" ? map.getBearing() : 0;
  const pitch = state.settings.lastPitch ?? 60;

  el.hidden = false;
  wrap.classList.add("view-3d");
  $("#pitchFabs").hidden = false;

  if (map3d) {
    map3d.setStyle(build3dStyle(state.settings.layer));
    map3d.once("style.load", () => {
      ensure3dPointLayers();
      map3d.jumpTo({
        center: [c.lng, c.lat],
        zoom,
        bearing,
        pitch,
      });
    });
  } else {
    map3d = new maplibregl.Map({
      container: el,
      style: build3dStyle(state.settings.layer),
      center: [c.lng, c.lat],
      zoom,
      bearing,
      pitch,
      maxPitch: 85,
      maxZoom: 18,
      attributionControl: true,
      dragRotate: true,
      pitchWithRotate: true,
      touchPitch: true,
    });
    map3d.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map3d.on("load", () => ensure3dPointLayers());
    map3d.on("move", () => {
      const cc = map3d.getCenter();
      lastFocus = { lat: cc.lat, lon: cc.lng };
      $("#infoMgrs").textContent = toMgrs(cc.lat, cc.lng);
      $("#infoLat").textContent = cc.lat.toFixed(6);
      $("#infoLon").textContent = cc.lng.toFixed(6);
      syncNorthNeedle();
    });
    map3d.on("moveend", () => {
      const cc = map3d.getCenter();
      updateInfo(cc.lat, cc.lng, { fromMap: true });
      persist();
      scheduleWeather();
    });
    map3d.on("pitchend", () => persist());
    map3d.on("rotate", syncNorthNeedle);
    map3d.on("click", (e) => {
      if (e.originalEvent?.defaultPrevented) return;
      if (!map3d.getLayer("mksi-points-circle")) return;
      const feats = map3d.queryRenderedFeatures(e.point, {
        layers: ["mksi-points-circle"],
      });
      if (feats?.length) {
        const id = feats[0].properties?.id;
        const p = state.points.find((x) => x.id === id);
        if (p) {
          openQuickMenu({ lat: p.lat, lon: p.lon, name: p.name });
          return;
        }
      }
    });
  }

  state.settings.view3d = true;
  syncLayerUi();
  syncNorthNeedle();
  setTimeout(() => map3d?.resize(), 100);
  persist();
  toast("3D: iki parmakla eğ / çevir");
}

function disable3dView() {
  if (map3d) {
    const c = map3d.getCenter();
    const zoom = map3d.getZoom();
    const bearing = map3d.getBearing();
    state.settings.lastPitch = map3d.getPitch();
    state.settings.lastBearing = bearing;
    map.setView([c.lat, c.lng], zoom, { animate: false });
    if (typeof map.setBearing === "function") map.setBearing(bearing);
    map3d.remove();
    map3d = null;
    map3dLabelMarkers = [];
    map3dGpsMarker = null;
  }
  const el = $("#map3d");
  if (el) {
    el.hidden = true;
    el.innerHTML = "";
  }
  $("#mapWrap")?.classList.remove("view-3d");
  $("#pitchFabs").hidden = true;
  state.settings.view3d = false;
  syncLayerUi();
  syncNorthNeedle();
  setTimeout(() => map?.invalidateSize(), 80);
  persist();
  toast("2D harita");
}

function setView3d(on) {
  if (on) enable3dView();
  else disable3dView();
}

function nudgePitch(delta) {
  if (!view3dActive()) return;
  const next = Math.max(0, Math.min(85, map3d.getPitch() + delta));
  map3d.easeTo({ pitch: next, duration: 200 });
}

function syncNorthNeedle() {
  const needle = $("#northNeedle");
  if (!needle) return;
  let bearing = 0;
  if (view3dActive()) bearing = map3d.getBearing() || 0;
  else if (map && typeof map.getBearing === "function") bearing = map.getBearing() || 0;
  needle.style.transform = `rotate(${-bearing}deg)`;
}

function resetNorth() {
  if (view3dActive()) {
    map3d.easeTo({ bearing: 0, duration: 300 });
  } else if (map && typeof map.setBearing === "function") {
    map.setBearing(0);
  } else return;
  syncNorthNeedle();
  persist();
  toast("Kuzey");
}

function screenshotHud() {
  const c = getViewCenter();
  const lines = [
    { text: `MKSI · ${fmtDateTime()}`, color: "#e8b84a", bold: true },
    { text: `Merkez ${toMgrs(c.lat, c.lon)}`, color: "#e8eef4", bold: true },
    { text: `${c.lat.toFixed(6)}, ${c.lon.toFixed(6)} · UTM ${fmtUtm(c.lat, c.lon)}`, color: "#b8c4d2" },
  ];
  const elev = $("#infoElev")?.textContent;
  const slope = $("#infoSlope")?.textContent;
  if (elev && elev !== "—" && elev !== "çevrimdışı") {
    lines.push({ text: `Rakım ${elev}${slope && slope !== "—" ? ` · eğim ${slope}` : ""}`, color: "#b8c4d2" });
  }
  const wi = windInfo(lastWeather);
  if (wi) {
    lines.push({
      text: `Rüzgar ${wi.speed} m/s${wi.gust != null ? ` (hamle ${wi.gust})` : ""} · ${wi.fromName} yönünden → ${wi.toName} · ${Math.round(wi.from)}° / ${wi.fromMil} mil · ${wi.local}`,
      color: "#7fd0ff",
      wind: true,
    });
    lines.push({
      text: `${lastWeather.desc}, ${lastWeather.temp}°C, nem %${lastWeather.humidity}`,
      color: "#b8c4d2",
    });
  }
  if (navTarget && lastGps) {
    const d = distanceM(lastGps.lat, lastGps.lon, navTarget.lat, navTarget.lon);
    const m = bearingMil(lastGps.lat, lastGps.lon, navTarget.lat, navTarget.lon);
    lines.push({ text: `Hedef ${navTarget.name || ""}: ${fmtDist(d)} · ${m} mil`, color: "#ffb4a8" });
  }
  return { lines, wind: wi ? { dir: wi.from } : null };
}

async function takeScreenshot() {
  toast("Fotoğraf hazırlanıyor…");
  const dpr = window.devicePixelRatio || 1;
  const scale = Math.min(4, Math.max(2, Math.ceil(dpr * 1.5)));
  const hud = { ...screenshotHud(), mapInfo: !!state.settings.photoInfo };
  try {
    let canvas;
    let tag = "";
    if (view3dActive()) {
      sync3dOverlays();
      canvas = await snapshot3d(map3d, { scale, hud });
      tag = "3D_";
    } else {
      map.invalidateSize(false);
      canvas = await snapshot2d(map, { scale, hud });
    }
    const stamped = await stampBrandOnCanvas(canvas);
    await downloadCanvasPng(stamped, `MKSI_${tag}${dateStamp()}_${stamped.width}x${stamped.height}.png`);
    toast(`Fotoğraf kaydedildi (${stamped.width}×${stamped.height})`);
    return;
  } catch (err) {
    console.error("snapshot", err);
    if (view3dActive()) {
      toast("3D fotoğraf alınamadı");
      return;
    }
  }
  // Yedek yol: html2canvas
  await takeScreenshotHtml2Canvas();
}

async function takeScreenshotHtml2Canvas() {
  document.body.classList.add("screenshot-mode");
  let savedBearing = null;
  try {
    if (typeof html2canvas !== "function") {
      toast("Ekran görüntüsü yüklenemedi");
      return;
    }
    if (map) {
      map.invalidateSize(false);
      // leaflet-rotate + html2canvas: şekiller için geçici kuzey
      if (typeof map.getBearing === "function") {
        savedBearing = map.getBearing() || 0;
        if (Math.abs(savedBearing) > 0.2) {
          map.setBearing(0);
          await new Promise((r) => setTimeout(r, 120));
        }
      }
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 200));

    const el = $("#mapWrap");
    const dpr = window.devicePixelRatio || 1;
    const scale = Math.min(4, Math.max(3, Math.ceil(dpr * 2)));

    const canvas = await html2canvas(el, {
      useCORS: true,
      allowTaint: false,
      backgroundColor: "#0f1419",
      logging: false,
      scale,
      imageTimeout: 20000,
      removeContainer: true,
      foreignObjectRendering: false,
      ignoreElements: (node) =>
        node.classList?.contains("sheet") ||
        node.classList?.contains("sheet-backdrop") ||
        node.classList?.contains("toast") ||
        node.classList?.contains("north-fab") ||
        node.classList?.contains("center-fab") ||
        node.classList?.contains("pitch-fabs") ||
        node.classList?.contains("crosshair") ||
        node.id === "map3d",
    });

    await downloadCanvasPng(
      canvas,
      `MKSI_${dateStamp()}_${canvas.width}x${canvas.height}.png`
    );
    toast(`Kaydedildi (${canvas.width}×${canvas.height})`);
  } catch (err) {
    console.error(err);
    try {
      const el = $("#mapWrap");
      const dpr = window.devicePixelRatio || 1;
      const scale = Math.min(4, Math.max(3, Math.ceil(dpr * 2)));
      const canvas = await html2canvas(el, {
        useCORS: true,
        allowTaint: true,
        backgroundColor: "#0f1419",
        logging: false,
        scale,
        imageTimeout: 20000,
        ignoreElements: (node) =>
          node.classList?.contains("north-fab") ||
          node.classList?.contains("center-fab") ||
          node.classList?.contains("pitch-fabs") ||
          node.classList?.contains("crosshair") ||
          node.id === "map3d",
      });
      await downloadCanvasPng(
        canvas,
        `MKSI_${dateStamp()}_${canvas.width}x${canvas.height}.png`
      );
      toast(`Kaydedildi (${canvas.width}×${canvas.height})`);
    } catch (err2) {
      console.error(err2);
      toast("Görüntü alınamadı");
    }
  } finally {
    if (
      savedBearing != null &&
      map &&
      typeof map.setBearing === "function" &&
      Math.abs(savedBearing) > 0.2
    ) {
      map.setBearing(savedBearing);
    }
    document.body.classList.remove("screenshot-mode");
  }
}

let rotatePersistTimer = null;
let northDrag = null;
let northDidDrag = false;

function bindNorthDrag() {
  const btn = $("#btnNorth");
  if (!btn) return;

  const onMove = (e) => {
    if (!northDrag || !map || typeof map.setBearing !== "function") return;
    const clientX = e.clientX;
    const clientY = e.clientY;
    const dx = clientX - northDrag.x;
    const dy = clientY - northDrag.y;
    if (!northDrag.moved && Math.hypot(dx, dy) < 6) return;
    northDrag.moved = true;
    northDidDrag = true;
    // Yatay + dikey sürükleme haritayı döndürür
    const delta = dx + dy;
    map.setBearing(northDrag.startBearing + delta * 0.45);
    e.preventDefault?.();
  };

  const onUp = () => {
    if (!northDrag) return;
    if (northDrag.moved) persist();
    northDrag = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };

  btn.addEventListener("pointerdown", (e) => {
    if (!map || typeof map.getBearing !== "function") return;
    if (e.button != null && e.button !== 0) return;
    northDidDrag = false;
    northDrag = {
      x: e.clientX,
      y: e.clientY,
      startBearing: map.getBearing() || 0,
      moved: false,
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });

  btn.addEventListener(
    "click",
    (e) => {
      if (northDidDrag) {
        e.preventDefault();
        e.stopImmediatePropagation();
        northDidDrag = false;
      }
    },
    true
  );
}

function askName(defaultName, cb) {
  nameCallback = cb;
  $("#nameInput").value = defaultName || "";
  openSheet("#sheetName");
  setTimeout(() => $("#nameInput").focus(), 200);
}

function addMapLabel(layer, lat, lon, html, multi = false, force = false) {
  // Etiketler (isim, mesafe, alan…) sadece Katmanlar → Etiketler açıksa gösterilir
  if (!force && !state.settings.showLabels) return null;
  const icon = L.divIcon({
    className: "map-label-icon",
    html: `<div class="map-label${multi ? " multi" : ""}">${html}</div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
  return L.marker([lat, lon], { icon, interactive: false, keyboard: false }).addTo(layer);
}

function mid(a, b) {
  return { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
}

function centroid(pts) {
  let lat = 0;
  let lon = 0;
  for (const p of pts) {
    lat += p.lat;
    lon += p.lon;
  }
  return { lat: lat / pts.length, lon: lon / pts.length };
}

function labelLine(layer, a, b, dist, mil, name) {
  const m = mid(a, b);
  const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
  addMapLabel(
    layer,
    m.lat,
    m.lon,
    `${nameHtml}Mesafe: <span class="hl">${fmtDist(dist)}</span><br/>İstikamet: <span class="hl">${mil}</span> milyem`,
    true
  );
}

function labelCircleShape(layer, lat, lon, radius, name) {
  const edge = destination(lat, lon, 1600, radius);
  const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
  addMapLabel(
    layer,
    edge.lat,
    edge.lon,
    `${nameHtml}Yarıçap: <span class="hl">${fmtDist(radius)}</span><br/>Alan: <span class="hl">${fmtArea(circleArea(radius))}</span>`,
    true
  );
}

function labelArcShape(layer, lat, lon, mainMil, dist, left, right, startMil, endMil, name) {
  const midPt = destination(lat, lon, mainMil, dist);
  const leftPt = destination(lat, lon, startMil, dist);
  const rightPt = destination(lat, lon, endMil, dist);
  const midRay = mid({ lat, lon }, midPt);
  const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
  addMapLabel(
    layer,
    midRay.lat,
    midRay.lon,
    `${nameHtml}İstikamet: <span class="hl">${mainMil}</span> milyem<br/>Mesafe: <span class="hl">${fmtDist(dist)}</span>`,
    true
  );
  addMapLabel(
    layer,
    leftPt.lat,
    leftPt.lon,
    `Sol yan: <span class="hl">${left}</span>`,
    false
  );
  addMapLabel(
    layer,
    rightPt.lat,
    rightPt.lon,
    `Sağ yan: <span class="hl">${right}</span>`,
    false
  );
}

function labelAreaShape(layer, pts, area, name) {
  const c = centroid(pts);
  const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
  addMapLabel(
    layer,
    c.lat,
    c.lon,
    `${nameHtml}Alan: <span class="hl">${fmtArea(area)}</span><br/>Çevre: <span class="hl">${fmtDist(perimeterLength(pts))}</span>`,
    true
  );
}

function showResult(title, html, suggestedName) {
  $("#resultTitle").textContent = title;
  $("#resultBody").innerHTML = html;
  $("#resultName").value = suggestedName || "";
  const wrap = $("#resultColorWrap");
  if (wrap) {
    const isArea = pendingShape?.type === "area";
    wrap.classList.toggle("hidden", !isArea);
    if (isArea) {
      const col = pendingShape.color || "#4a9fd4";
      $("#resultColor").value = col;
      initSwatches("#resultSwatches", "#resultColor");
    }
  }
  const prof = $("#btnResultProfile");
  if (prof) prof.hidden = !shapeLinePts(pendingShape);
  openSheet("#sheetResult");
}

function initMap() {
  const s = state.settings;
  tempLayer = L.layerGroup();
  savedLayer = L.layerGroup();

  map = L.map("map", {
    zoomControl: true,
    maxZoom: 19,
    zoomSnap: 0.25,
    zoomDelta: 0.25,
    wheelPxPerZoomLevel: 90,
    rotate: true,
    bearing: s.lastBearing || 0,
    touchRotate: true,
    shiftKeyRotate: true,
    rotateControl: false,
  }).setView([s.lastLat ?? 39.92, s.lastLon ?? 32.85], s.lastZoom ?? 12);

  layers.street = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap",
    crossOrigin: true,
  });
  layers.sat = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 19, attribution: "© Esri", crossOrigin: true }
  );
  layers.labels = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 19, opacity: 0.85, crossOrigin: true }
  );
  layers.hybrid = L.layerGroup([layers.sat, layers.labels]);
  layers.topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "© OpenStreetMap, SRTM | © OpenTopoMap",
    crossOrigin: true,
  });

  setBaseLayer(s.layer === "topo" || s.overlayTopo ? "topo" : s.layer || "hybrid");
  tempLayer.addTo(map);
  savedLayer.addTo(map);

  map.on("move", () => {
    const c = map.getCenter();
    lastFocus = { lat: c.lat, lon: c.lng };
    $("#infoMgrs").textContent = toMgrs(c.lat, c.lng);
    $("#infoLat").textContent = c.lat.toFixed(6);
    $("#infoLon").textContent = c.lng.toFixed(6);
  });
  map.on("moveend", () => {
    const c = map.getCenter();
    updateInfo(c.lat, c.lng, { fromMap: true });
    persist();
    scheduleWeather();
    syncGrid();
  });
  map.on("rotate", () => {
    syncNorthNeedle();
    clearTimeout(rotatePersistTimer);
    rotatePersistTimer = setTimeout(() => persist(), 400);
  });
  syncNorthNeedle();
  map.on("click", onMapClick);
  map.on("dblclick", (e) => {
    if (activeTool === "area" && areaPts.length >= 3) {
      L.DomEvent.stop(e);
      finishArea();
    }
  });

  const container = map.getContainer();
  container.addEventListener("pointerdown", onDrawStart, { passive: false });
  container.addEventListener("pointermove", onDrawMove, { passive: false });
  container.addEventListener("pointerup", onDrawPointerUp);
  container.addEventListener("pointercancel", onDrawPointerUp);
  container.addEventListener("lostpointercapture", (e) => {
    if (activeTool === "draw" && drawing && e.pointerId === drawPrimaryId) {
      finishCurrentStroke();
    }
  });

  renderSaved();
}

function setBaseLayer(name, opts = {}) {
  if (map.hasLayer(layers.street)) map.removeLayer(layers.street);
  if (map.hasLayer(layers.hybrid)) map.removeLayer(layers.hybrid);
  if (map.hasLayer(layers.topo)) map.removeLayer(layers.topo);
  if (name === "street") {
    layers.street.addTo(map);
  } else if (name === "topo") {
    layers.topo.addTo(map);
  } else {
    layers.hybrid.addTo(map);
    name = "hybrid";
  }
  state.settings.layer = name;
  state.settings.overlayTopo = false;
  if (view3dActive()) {
    const c = map3d.getCenter();
    const zoom = map3d.getZoom();
    const bearing = map3d.getBearing();
    const pitch = map3d.getPitch();
    map3d.setStyle(build3dStyle(name));
    map3d.once("style.load", () => {
      ensure3dPointLayers();
      map3d.jumpTo({ center: [c.lng, c.lat], zoom, bearing, pitch });
    });
  }
  syncLayerUi(name);
  persist();
  if (opts.close) closeSheets();
}

function syncLayerUi(name = state.settings.layer) {
  $$("#layerList .layer-item").forEach((b) =>
    b.classList.toggle("active", b.dataset.layer === name)
  );
  [
    ["#btnGrid", "grid"],
    ["#btnLabels", "showLabels"],
    ["#btnPhotoInfo", "photoInfo"],
  ].forEach(([sel, key]) => {
    const b = $(sel);
    if (!b) return;
    b.classList.toggle("active", !!state.settings[key]);
    b.setAttribute("aria-pressed", state.settings[key] ? "true" : "false");
  });
  const on = !!state.settings.view3d;
  ["#btnView3d", "#btnView3dTop"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.classList.toggle("active", on);
    el.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function onMapClick(e) {
  if (activeTool === "draw") return;

  const { lat, lng: lon } = e.latlng;

  if (pickMode === "circle") {
    drawCircleAt(lat, lon);
    pickMode = null;
    setModeBanner("");
    return;
  }
  if (pickMode === "arc") {
    drawArcAt(lat, lon);
    pickMode = null;
    setModeBanner("");
    return;
  }
  if (pickMode === "savept") {
    const name = $("#savePtName").value.trim() || "Nokta";
    savePointAt(lat, lon, name);
    pickMode = null;
    setModeBanner("");
    closeSheets();
    return;
  }
  if (pickMode === "parsel") {
    pickMode = null;
    setModeBanner("");
    showParselRedirect(lat, lon);
    return;
  }
  if (pickMode === "measureMulti") {
    addMeasurePoint(lat, lon);
    return;
  }
  if (pickMode === "projectFrom") {
    pickMode = null;
    setModeBanner("");
    openProjectionSheet({ lat, lon, name: null });
    return;
  }
  if (pickMode === "measure1") {
    measurePts = [{ lat, lon }];
    L.circleMarker([lat, lon], { radius: 6, color: "#e8b84a", fillOpacity: 1 }).addTo(tempLayer);
    pickMode = "measure2";
    setModeBanner("2. noktaya dokun");
    return;
  }
  if (pickMode === "measure2") {
    const a = measurePts[0];
    pickMode = null;
    finishMeasureLine(a, { lat, lon });
    return;
  }

  if (activeTool === "area") {
    areaPts.push({ lat, lon });
    L.circleMarker([lat, lon], {
      radius: 5,
      color: "#4a9fd4",
      fillOpacity: 1,
    }).addTo(tempLayer);
    if (areaPts.length >= 2) {
      tempLayer.eachLayer((l) => {
        if (l instanceof L.Polyline && !(l instanceof L.Polygon)) tempLayer.removeLayer(l);
      });
      L.polyline(
        areaPts.map((p) => [p.lat, p.lon]),
        { color: "#4a9fd4", weight: 2, dashArray: "4 4" }
      ).addTo(tempLayer);
    }
    const extra =
      areaPts.length >= 3
        ? ` · ${fmtArea(polygonArea(areaPts))} · çevre ${fmtDist(perimeterLength(areaPts))}`
        : areaPts.length === 2
          ? ` · ${fmtDist(pathLength(areaPts))}`
          : "";
    setModeBanner(`${areaPts.length} köşe${extra} — Bitir ile tamamla`);
    return;
  }
}

function finishMeasureLine(a, b) {
  clearTemp();
  const dist = distanceM(a.lat, a.lon, b.lat, b.lon);
  const mil = bearingMil(a.lat, a.lon, b.lat, b.lon);
  const name = $("#measureName").value.trim();
  L.circleMarker([a.lat, a.lon], { radius: 6, color: "#e8b84a", fillOpacity: 1 }).addTo(tempLayer);
  L.circleMarker([b.lat, b.lon], { radius: 6, color: "#e8b84a", fillOpacity: 1 }).addTo(tempLayer);
  L.polyline(
    [
      [a.lat, a.lon],
      [b.lat, b.lon],
    ],
    { color: "#3d9a6a", weight: 3 }
  ).addTo(tempLayer);
  labelLine(tempLayer, a, b, dist, mil, name);
  pendingShape = { type: measureKind, pts: [a, b], dist, mil, name };
  const html =
    measureKind === "measure"
      ? `<strong>Mesafe:</strong> ${fmtDist(dist)}<br/><strong>İstikamet:</strong> ${mil} milyem<br/><strong>A→B:</strong> ${toMgrs(a.lat, a.lon)} → ${toMgrs(b.lat, b.lon)}`
      : `<strong>İstikamet:</strong> ${mil} milyem<br/><strong>Mesafe:</strong> ${fmtDist(dist)}<br/><strong>Başlangıç:</strong> ${toMgrs(a.lat, a.lon)}<br/><strong>Bitiş:</strong> ${toMgrs(b.lat, b.lon)}`;
  showResult(measureKind === "measure" ? "Mesafe" : "İstikamet", html, name);
  setModeBanner("");
  activeTool = null;
  clearToolHighlight();
  measurePts = [];
}

/* —— Çok noktalı mesafe: Bitir'e basılana kadar nokta eklenir —— */

function measureSegments(pts) {
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    segs.push({ dist: distanceM(a.lat, a.lon, b.lat, b.lon), mil: bearingMil(a.lat, a.lon, b.lat, b.lon) });
  }
  return segs;
}

function paintMeasure(layer, pts, name, color, live = false) {
  const c = color || "#3d9a6a";
  if (pts.length >= 2) {
    L.polyline(
      pts.map((p) => [p.lat, p.lon]),
      { color: c, weight: 3, dashArray: live ? "6 4" : null }
    ).addTo(layer);
  }
  pts.forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], {
      radius: i === 0 || i === pts.length - 1 ? 6 : 4.5,
      color: "#e8b84a",
      fillColor: i === 0 ? "#3d9a6a" : "#1a2332",
      fillOpacity: 1,
      weight: 2,
    }).addTo(layer);
  });
  if (pts.length === 2 && !live) {
    const segs = measureSegments(pts);
    labelLine(layer, pts[0], pts[1], segs[0].dist, segs[0].mil, name);
    return;
  }
  const segs = measureSegments(pts);
  let total = 0;
  segs.forEach((s, i) => {
    total += s.dist;
    const m = mid(pts[i], pts[i + 1]);
    addMapLabel(
      layer,
      m.lat,
      m.lon,
      `<span class="hl">${fmtDist(s.dist)}</span><br/>${s.mil} mil`,
      true
    );
  });
  if (pts.length >= 2) {
    const last = pts[pts.length - 1];
    const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
    addMapLabel(
      layer,
      last.lat,
      last.lon,
      `<div class="label-offset">${nameHtml}Toplam: <span class="hl">${fmtDist(total)}</span></div>`,
      true
    );
  }
}

function syncMeasureBar() {
  const bar = $("#measureBar");
  if (!bar) return;
  const on = pickMode === "measureMulti";
  bar.hidden = !on;
  if (!on) return;
  const segs = measureSegments(measurePts);
  const total = segs.reduce((t, s) => t + s.dist, 0);
  $("#measureLive").textContent = `${measurePts.length} nokta · ${fmtDist(total)}`;
  if (measurePts.length === 0) setModeBanner("Mesafe: 1. noktaya dokun (◎ = merkez)");
  else if (measurePts.length === 1) setModeBanner("Sonraki noktaya dokun — Bitir ile tamamla");
  else {
    const last = segs[segs.length - 1];
    setModeBanner(`Toplam ${fmtDist(total)} · son ${fmtDist(last.dist)} / ${last.mil} mil — Bitir`);
  }
}

function redrawMultiMeasure() {
  tempLayer.clearLayers();
  paintMeasure(tempLayer, measurePts, "", "#3d9a6a", true);
  syncMeasureBar();
}

function startMultiMeasure(initial = []) {
  if (view3dActive()) return toast("Ölçüm için önce 3D’yi kapatın");
  clearTemp();
  measureKind = "measure";
  activeTool = "measure";
  highlightTool("measure");
  measurePts = initial.map((p) => ({ lat: p.lat, lon: p.lon }));
  pickMode = "measureMulti";
  map.doubleClickZoom.disable();
  redrawMultiMeasure();
}

function addMeasurePoint(lat, lon) {
  measurePts.push({ lat, lon });
  redrawMultiMeasure();
}

function undoMeasurePoint() {
  if (!measurePts.length) return toast("Geri alınacak nokta yok");
  measurePts.pop();
  redrawMultiMeasure();
}

function cancelMultiMeasure() {
  pickMode = null;
  measurePts = [];
  clearTemp();
  syncMeasureBar();
  setModeBanner("");
  activeTool = null;
  clearToolHighlight();
  map.doubleClickZoom.enable();
}

function finishMultiMeasure() {
  if (measurePts.length < 2) return toast("En az 2 nokta gerekli");
  const pts = measurePts.map((p) => ({ ...p }));
  pickMode = null;
  measurePts = [];
  syncMeasureBar();
  map.doubleClickZoom.enable();
  const name = $("#measureName").value.trim();
  const segs = measureSegments(pts);
  const total = segs.reduce((t, s) => t + s.dist, 0);
  const a = pts[0];
  const b = pts[pts.length - 1];
  const straight = distanceM(a.lat, a.lon, b.lat, b.lon);
  const mil = bearingMil(a.lat, a.lon, b.lat, b.lon);
  clearTemp();
  paintMeasure(tempLayer, pts, name, "#3d9a6a");
  pendingShape = { type: "measure", pts, dist: total, mil, straight, name };
  const rows = segs
    .map((s, i) => `${i + 1}→${i + 2}: ${fmtDist(s.dist)} · ${s.mil} mil`)
    .join("<br/>");
  const html =
    `<strong>Toplam mesafe:</strong> ${fmtDist(total)}<br/>` +
    `<strong>Nokta:</strong> ${pts.length} · <strong>Bölüm:</strong> ${segs.length}<br/>` +
    `<strong>Baş→Son düz hat:</strong> ${fmtDist(straight)} · ${mil} milyem<br/>` +
    `<strong>Başlangıç:</strong> ${toMgrs(a.lat, a.lon)}<br/><strong>Bitiş:</strong> ${toMgrs(b.lat, b.lon)}` +
    (segs.length > 1 ? `<div class="seg-list">${rows}</div>` : "");
  showResult("Mesafe", html, name);
  setModeBanner("");
  activeTool = null;
  clearToolHighlight();
}

function finishArea() {
  if (areaPts.length === 0) {
    toast("Önce Alan seçin");
    activeTool = null;
    clearToolHighlight();
    return;
  }
  if (areaPts.length < 3) {
    toast("En az 3 köşe gerekli");
    activeTool = "area";
    map.doubleClickZoom.disable();
    highlightTool("area");
    return;
  }
  const area = polygonArea(areaPts);
  const color = "#4a9fd4";
  clearTemp();
  L.polygon(
    areaPts.map((p) => [p.lat, p.lon]),
    { color, fillColor: color, weight: 2, fillOpacity: 0.22 }
  ).addTo(tempLayer);
  labelAreaShape(tempLayer, areaPts, area, "");
  pendingShape = { type: "area", pts: [...areaPts], area, color };
  showResult(
    "Alan",
    `<strong>Alan:</strong> ${fmtArea(area)}<br/><strong>Çevre:</strong> ${fmtDist(perimeterLength(areaPts))}<br/><strong>Köşe:</strong> ${areaPts.length}`,
    ""
  );
  areaPts = [];
  setModeBanner("");
  activeTool = null;
  resetMapInteractions();
  clearToolHighlight();
}

/* —— Kalem: akıcı serbest çizim —— */
const DRAW_MIN_PX = 2; // pixel arası min mesafe (titreme azaltır)
const DRAW_LINE_OPTS = {
  color: "#e8b84a",
  weight: 4,
  opacity: 0.95,
  lineCap: "round",
  lineJoin: "round",
  smoothFactor: 0,
};

function eventToLatLng(e) {
  if (!map) return null;
  return map.mouseEventToLatLng(e);
}

function eventToContainerPoint(e) {
  if (!map) return null;
  return map.mouseEventToContainerPoint(e);
}

function discardCurrentStroke() {
  if (drawLine) {
    try {
      tempLayer.removeLayer(drawLine);
    } catch (_) {}
    drawLine = null;
  }
  drawing = false;
  drawStrokePts = [];
  drawLastPx = null;
  drawPrimaryId = null;
}

function finishCurrentStroke() {
  if (!drawing) return;
  drawing = false;
  if (drawLine && drawStrokePts.length >= 2) {
    drawStrokes.push(drawStrokePts.map((p) => ({ lat: p.lat, lon: p.lon })));
  } else if (drawLine) {
    try {
      tempLayer.removeLayer(drawLine);
    } catch (_) {}
  }
  drawLine = null;
  drawStrokePts = [];
  drawLastPx = null;
  drawPrimaryId = null;
  setModeBanner(drawBannerText());
}

function drawStrokesLength(strokes) {
  let t = 0;
  for (const s of strokes || []) t += pathLength(s);
  return t;
}

function drawBannerText() {
  if (!drawStrokes.length) return "Kalem: tek parmak çiz, iki parmak gez";
  const live = drawing && drawStrokePts.length >= 2 ? pathLength(drawStrokePts) : 0;
  return `${drawStrokes.length} çizgi · ${fmtDist(drawStrokesLength(drawStrokes) + live)} — Kaydet ile kaydedin`;
}

function appendDrawPoint(e) {
  const ll = eventToLatLng(e);
  const px = eventToContainerPoint(e);
  if (!ll || !px || !drawLine) return;

  if (drawLastPx) {
    const dx = px.x - drawLastPx.x;
    const dy = px.y - drawLastPx.y;
    if (dx * dx + dy * dy < DRAW_MIN_PX * DRAW_MIN_PX) return;
  }

  drawLastPx = { x: px.x, y: px.y };
  drawStrokePts.push({ lat: ll.lat, lon: ll.lng });
  drawLine.addLatLng([ll.lat, ll.lng]);
  if (drawStrokePts.length % 4 === 0) {
    const cur = pathLength(drawStrokePts);
    setModeBanner(`Bu çizgi ${fmtDist(cur)} · Toplam ${fmtDist(drawStrokesLength(drawStrokes) + cur)}`);
  }
}

function onDrawStart(e) {
  if (activeTool !== "draw") return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (
    e.target.closest?.(
      ".leaflet-control, .draw-bar, .toolbar, .topbar, .locate-fab, .go-fab, .north-fab, .center-fab, button, .sheet, .sheet-backdrop"
    )
  ) {
    return;
  }

  drawPointers.add(e.pointerId);

  // İki parmak → çizimi bırak, haritayı gez
  if (drawPointers.size > 1) {
    drawMultiTouch = true;
    discardCurrentStroke();
    map.dragging.enable();
    if (map.touchZoom) map.touchZoom.enable();
    try {
      map.getContainer().releasePointerCapture?.(e.pointerId);
    } catch (_) {}
    return;
  }

  if (drawMultiTouch) return;

  e.preventDefault();
  e.stopPropagation();

  try {
    map.getContainer().setPointerCapture(e.pointerId);
  } catch (_) {}

  map.dragging.disable();
  drawPrimaryId = e.pointerId;
  drawing = true;
  drawStrokePts = [];
  drawLastPx = null;

  const ll = eventToLatLng(e);
  const px = eventToContainerPoint(e);
  if (!ll || !px) {
    drawing = false;
    return;
  }

  drawLastPx = { x: px.x, y: px.y };
  drawStrokePts.push({ lat: ll.lat, lon: ll.lng });
  drawLine = L.polyline([[ll.lat, ll.lng]], DRAW_LINE_OPTS).addTo(tempLayer);
}

function onDrawMove(e) {
  if (activeTool !== "draw") return;
  if (drawMultiTouch || drawPointers.size > 1) return;
  if (!drawing || !drawLine) return;
  if (drawPrimaryId != null && e.pointerId !== drawPrimaryId) return;

  e.preventDefault();
  appendDrawPoint(e);
}

function onDrawPointerUp(e) {
  if (activeTool !== "draw") {
    drawPointers.clear();
    drawMultiTouch = false;
    return;
  }

  drawPointers.delete(e.pointerId);

  try {
    if (map.getContainer().hasPointerCapture?.(e.pointerId)) {
      map.getContainer().releasePointerCapture(e.pointerId);
    }
  } catch (_) {}

  if (drawMultiTouch) {
    if (drawPointers.size === 0) {
      drawMultiTouch = false;
      map.dragging.disable();
      setModeBanner(drawBannerText());
    }
    return;
  }

  // pointercancel gelirse de mevcut çizgiyi kaydet (küçük kopuk parçalar olmasın)
  if (drawPrimaryId != null && e.pointerId !== drawPrimaryId) return;
  if (drawing) finishCurrentStroke();
}

function undoDrawStroke() {
  if (!drawStrokes.length) return toast("Geri alınacak çizgi yok");
  drawStrokes.pop();
  redrawDrawTemp();
  setModeBanner(drawBannerText());
}

function clearDrawStrokes() {
  drawStrokes = [];
  discardCurrentStroke();
  tempLayer.clearLayers();
  pendingShape = null;
  setModeBanner("Kalem: tek parmak çiz, iki parmak gez");
}

function redrawDrawTemp() {
  tempLayer.clearLayers();
  pendingShape = null;
  drawLine = null;
  drawing = false;
  for (const stroke of drawStrokes) {
    if (stroke?.length) {
      L.polyline(
        stroke.map((p) => [p.lat, p.lon]),
        DRAW_LINE_OPTS
      ).addTo(tempLayer);
    }
  }
}

function saveDrawStrokes() {
  if (!drawStrokes.length) return toast("Çizim yok");
  askName("Çizim", (name) => {
    const strokes = drawStrokes.map((s) => s.map((p) => ({ ...p })));
    const first = strokes[0];
    const midPt = first[Math.floor(first.length / 2)];
    const sh = {
      id: uid(),
      type: "draw",
      name: name || "Çizim",
      strokes,
      dist: drawStrokesLength(strokes),
      labelLat: midPt.lat,
      labelLon: midPt.lon,
      savedAt: new Date().toISOString(),
    };
    state.drawings.push(sh);
    persist();
    drawStrokes = [];
    clearTemp();
    $("#drawBar").hidden = true;
    activeTool = null;
    resetMapInteractions();
    autoHideChromeForDraw(false);
    clearToolHighlight();
    setModeBanner("");
    renderSaved();
    toast(`Kaydedildi: ${sh.name}`);
  });
}

function drawCircleAt(lat, lon) {
  const r = Number($("#circleRadius").value) || 500;
  const name = $("#circleName").value.trim();
  const color = $("#circleColor")?.value || "#3d9a6a";
  clearTemp();
  paintCircle(tempLayer, { lat, lon }, r, color, name);
  const area = circleArea(r);
  const html = `<strong>Yarıçap:</strong> ${fmtDist(r)}<br/><strong>Alan:</strong> ${fmtArea(area)}<br/><strong>MGRS:</strong> ${toMgrs(lat, lon)}`;
  $("#circleResult").innerHTML = html;
  pendingShape = { type: "circle", center: { lat, lon }, radius: r, area, name, color };
  showResult("Daire", html, name);
  toast("Daire çizildi");
}

function paintCircle(layer, center, radius, color, name) {
  const c = color || "#3d9a6a";
  L.circle([center.lat, center.lon], {
    radius,
    color: c,
    fillColor: c,
    fillOpacity: 0.22,
    weight: 3,
  }).addTo(layer);
  L.circleMarker([center.lat, center.lon], {
    radius: 5,
    color: "#fff",
    fillColor: c,
    fillOpacity: 1,
    weight: 2,
  }).addTo(layer);
  const edge = destination(center.lat, center.lon, 1600, radius);
  L.polyline(
    [
      [center.lat, center.lon],
      [edge.lat, edge.lon],
    ],
    { color: c, weight: 2, dashArray: "4 4" }
  ).addTo(layer);
  labelCircleShape(layer, center.lat, center.lon, radius, name);
}

function drawArcAt(lat, lon) {
  const main = Number($("#arcBearing").value) || 0;
  const dist = Number($("#arcDist").value) || 1000;
  const right = Number($("#arcRight").value) || 0;
  const left = Number($("#arcLeft").value) || 0;
  const name = $("#arcName").value.trim();
  const color = $("#arcColor")?.value || "#e8b84a";
  clearTemp();
  const { pts, startMil, endMil, mainMil } = arcPoints(lat, lon, main, dist, left, right);
  paintArc(tempLayer, { lat, lon }, pts, mainMil, dist, left, right, startMil, endMil, color, name);
  const html =
    `<strong>İstikamet:</strong> ${mainMil} milyem<br/>` +
    `<strong>Mesafe:</strong> ${fmtDist(dist)}<br/>` +
    `<strong>Sağ:</strong> ${right} (→ ${endMil})<br/>` +
    `<strong>Sol:</strong> ${left} (→ ${startMil})<br/>` +
    `<strong>Merkez:</strong> ${toMgrs(lat, lon)}`;
  $("#arcResult").innerHTML = html;
  pendingShape = {
    type: "arc",
    center: { lat, lon },
    mainMil,
    dist,
    right,
    left,
    startMil,
    endMil,
    pts,
    name,
    color,
  };
  showResult("Kavis", html, name);
  toast("Kavis çizildi");
}

/** Dolu sektör + kenar çizgileri (daire gibi renkli) */
function paintArc(layer, center, pts, mainMil, dist, left, right, startMil, endMil, color, name) {
  const c = color || "#e8b84a";
  const sector = [{ lat: center.lat, lon: center.lon }, ...pts];
  L.polygon(
    sector.map((p) => [p.lat, p.lon]),
    { color: c, fillColor: c, fillOpacity: 0.22, weight: 2 }
  ).addTo(layer);
  L.polyline(
    pts.map((p) => [p.lat, p.lon]),
    { color: c, weight: 4, lineCap: "round" }
  ).addTo(layer);
  const leftPt = destination(center.lat, center.lon, startMil, dist);
  const rightPt = destination(center.lat, center.lon, endMil, dist);
  const midPt = destination(center.lat, center.lon, mainMil, dist);
  L.polyline(
    [
      [center.lat, center.lon],
      [midPt.lat, midPt.lon],
    ],
    { color: c, weight: 2, dashArray: "6 4" }
  ).addTo(layer);
  L.polyline(
    [
      [center.lat, center.lon],
      [leftPt.lat, leftPt.lon],
    ],
    { color: c, weight: 2, opacity: 0.7 }
  ).addTo(layer);
  L.polyline(
    [
      [center.lat, center.lon],
      [rightPt.lat, rightPt.lon],
    ],
    { color: c, weight: 2, opacity: 0.7 }
  ).addTo(layer);
  L.circleMarker([center.lat, center.lon], {
    radius: 5,
    color: "#fff",
    fillColor: c,
    fillOpacity: 1,
    weight: 2,
  }).addTo(layer);
  labelArcShape(layer, center.lat, center.lon, mainMil, dist, left, right, startMil, endMil, name);
}

function savePointAt(lat, lon, name) {
  const pt = {
    id: uid(),
    name: name || "Nokta",
    lat,
    lon,
    mgrs: toMgrs(lat, lon),
    createdAt: new Date().toISOString(),
  };
  state.points.push(pt);
  persist();
  renderSaved();
  toast(`Kaydedildi: ${pt.name}`);
  map.setView([lat, lon], Math.max(map.getZoom(), 14));
  if (view3dActive()) {
    map3d.easeTo({ center: [lon, lat], zoom: Math.max(map3d.getZoom(), 14), duration: 500 });
    sync3dOverlays();
  }
}

function isItemVisible(item) {
  return !item?.hidden;
}

function syncLayerVisButtons() {
  const s = state.settings || {};
  const ptsBtn = $("#btnTogglePtsVis");
  const shBtn = $("#btnToggleShapesVis");
  if (ptsBtn) ptsBtn.textContent = s.hidePointsLayer ? "Göster" : "Gizle";
  if (shBtn) shBtn.textContent = s.hideShapesLayer ? "Göster" : "Gizle";
}

function renderSaved() {
  savedLayer.clearLayers();
  const s = state.settings || {};
  if (!s.hidePointsLayer) {
    for (const p of state.points) {
      if (!isItemVisible(p)) continue;
      L.circleMarker([p.lat, p.lon], {
        radius: 7,
        color: "#e8b84a",
        fillColor: "#1a2332",
        fillOpacity: 1,
        weight: 3,
      })
        .addTo(savedLayer)
        .on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          openQuickMenu({ lat: p.lat, lon: p.lon, name: p.name });
        });
      addMapLabel(
        savedLayer,
        p.lat,
        p.lon,
        `<span class="name">${escapeHtml(p.name)}</span>`,
        false
      );
    }
  }
  if (!s.hideShapesLayer) {
    for (const sh of state.shapes) {
      if (!isItemVisible(sh)) continue;
      addShapeToLayer(sh, savedLayer);
    }
    for (const d of state.drawings) {
      if (!isItemVisible(d)) continue;
      if (d.strokes?.length) {
        for (const stroke of d.strokes) {
          if (stroke?.length) {
            L.polyline(
              stroke.map((p) => [p.lat, p.lon]),
              { ...DRAW_LINE_OPTS, opacity: 0.9 }
            ).addTo(savedLayer);
          }
        }
        if (d.labelLat != null) {
          const dl = d.dist ?? drawStrokesLength(d.strokes);
          addMapLabel(
            savedLayer,
            d.labelLat,
            d.labelLon,
            `${d.name ? `<span class="name">${escapeHtml(d.name)}</span>` : ""}Uzunluk: <span class="hl">${fmtDist(dl)}</span>`,
            true
          );
        }
      } else if (d.pts?.length) {
        L.polyline(
          d.pts.map((p) => [p.lat, p.lon]),
          { ...DRAW_LINE_OPTS, opacity: 0.9 }
        ).addTo(savedLayer);
        const midPt = d.pts[Math.floor(d.pts.length / 2)];
        addMapLabel(
          savedLayer,
          midPt.lat,
          midPt.lon,
          `${d.name ? `<span class="name">${escapeHtml(d.name)}</span>` : ""}Uzunluk: <span class="hl">${fmtDist(pathLength(d.pts))}</span>`,
          true
        );
      }
    }
  }
  renderLists();
  sync3dOverlays();
}

function addShapeToLayer(sh, layer) {
  const name = sh.name || "";
  if (sh.type === "circle" && sh.center) {
    paintCircle(layer, sh.center, sh.radius, sh.color || "#3d9a6a", name);
  } else if (sh.type === "arc" && sh.pts) {
    if (sh.center) {
      paintArc(
        layer,
        sh.center,
        sh.pts,
        sh.mainMil,
        sh.dist,
        sh.left,
        sh.right,
        sh.startMil,
        sh.endMil,
        sh.color || "#e8b84a",
        name
      );
    } else {
      L.polyline(
        sh.pts.map((p) => [p.lat, p.lon]),
        { color: sh.color || "#e8b84a", weight: 3 }
      ).addTo(layer);
    }
  } else if (sh.type === "measure" && sh.pts?.length >= 2) {
    paintMeasure(layer, sh.pts, name, sh.color || "#3d9a6a");
  } else if (sh.type === "bearing" && sh.pts?.length === 2) {
    L.polyline(
      [
        [sh.pts[0].lat, sh.pts[0].lon],
        [sh.pts[1].lat, sh.pts[1].lon],
      ],
      { color: sh.color || "#3d9a6a", weight: 2 }
    ).addTo(layer);
    labelLine(layer, sh.pts[0], sh.pts[1], sh.dist, sh.mil, name);
  } else if (sh.type === "area" && sh.pts) {
    const col = sh.color || "#4a9fd4";
    L.polygon(
      sh.pts.map((p) => [p.lat, p.lon]),
      { color: col, weight: 2, fillOpacity: 0.22, fillColor: col }
    ).addTo(layer);
    labelAreaShape(layer, sh.pts, sh.area, name);
  } else if (sh.type === "track" && sh.pts?.length) {
    L.polyline(
      sh.pts.map((p) => [p.lat, p.lon]),
      { color: sh.color || "#e85d4a", weight: 4 }
    ).addTo(layer);
    const midPt = sh.pts[Math.floor(sh.pts.length / 2)];
    const nameHtml = name ? `<span class="name">${escapeHtml(name)}</span>` : "";
    addMapLabel(
      layer,
      midPt.lat,
      midPt.lon,
      `${nameHtml}<span class="hl">${fmtDist(sh.dist || 0)}</span>`,
      true
    );
  } else if (sh.type === "parsel" && sh.pts?.length) {
    L.polygon(
      sh.pts.map((p) => [p.lat, p.lon]),
      { color: "#c45c26", weight: 2, fillColor: "#c45c26", fillOpacity: 0.2 }
    ).addTo(layer);
    const c = sh.center || centroid(sh.pts);
    const label =
      `<span class="hl">${escapeHtml(sh.ozet || "")}</span>` +
      (sh.alan ? `<br/>${escapeHtml(String(sh.alan))} m²` : "");
    addMapLabel(layer, c.lat, c.lon, label, true);
  }
}

function menuSearchQuery() {
  return ($("#menuSearch")?.value || "").trim().toLocaleLowerCase("tr");
}

function matchesSearch(text, q) {
  if (!q) return true;
  return String(text || "").toLocaleLowerCase("tr").includes(q);
}

function renderLists() {
  const q = menuSearchQuery();
  syncLayerVisButtons();
  const pl = $("#pointsList");
  const filteredPts = state.points
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => matchesSearch(`${p.name} ${p.mgrs || ""}`, q));
  const pc = $("#pointsCount");
  if (pc) pc.textContent = String(state.points.length);

  pl.innerHTML = state.points.length
    ? filteredPts.length
      ? filteredPts
          .map(({ p, i }) => {
            const vis = isItemVisible(p);
            return `<li class="${vis ? "" : "item-hidden"}">
        <div class="meta" data-go-kind="point" data-go-i="${i}">
          <div class="name">${escapeHtml(p.name)}</div>
          <div class="sub">${escapeHtml(p.mgrs || "")}</div>
        </div>
        <button type="button" class="btn icon" data-vis-kind="point" data-vis-i="${i}" title="${vis ? "Gizle" : "Göster"}">${vis ? "👁" : "◌"}</button>
        <button type="button" class="btn icon" data-go-kind="point" data-go-i="${i}" title="Git">➤</button>
        <button type="button" class="btn icon" data-nav-i="${i}" title="Hedefe git (canlı mesafe/istikamet)">🎯</button>
        <button type="button" class="btn icon" data-route-kind="point" data-route-i="${i}" title="Rota">🧭</button>
        <button type="button" class="btn icon" data-export-kind="point" data-export-i="${i}" title="Dışa aktar">⬇</button>
        <button type="button" class="btn icon danger" data-del-pt="${escapeHtml(p.id)}">🗑</button>
      </li>`;
          })
          .join("")
      : `<li><div class="meta"><div class="sub">Aramayla eşleşen nokta yok</div></div></li>`
    : `<li><div class="meta"><div class="sub">Kayıtlı nokta yok</div></div></li>`;

  const items = [
    ...state.shapes.map((s, i) => ({
      kind: "shape",
      i,
      name: s.name || s.type,
      sub: s.summary || s.type,
      editable: s.type === "circle" || s.type === "arc" || s.type === "area",
      profile: !!shapeLinePts(s),
      color: s.color || "",
      hidden: !!s.hidden,
    })),
    ...state.drawings.map((d, i) => ({
      kind: "draw",
      i,
      name: d.name || "Çizim",
      sub: `${d.strokes?.length || 1} çizgi · ${fmtDist(d.dist ?? (d.strokes ? drawStrokesLength(d.strokes) : pathLength(d.pts)))}`,
      editable: false,
      profile: !!shapeLinePts(d),
      color: "",
      hidden: !!d.hidden,
    })),
  ];
  const filteredItems = items.filter((x) => matchesSearch(`${x.name} ${x.sub}`, q));
  const sc = $("#shapesCount");
  if (sc) sc.textContent = String(items.length);

  const sl = $("#shapesList");
  sl.innerHTML = items.length
    ? filteredItems.length
      ? filteredItems
          .map((x) => {
            const vis = !x.hidden;
            return `<li class="${vis ? "" : "item-hidden"}">
        <div class="meta" data-go-kind="${x.kind}" data-go-i="${x.i}">
          <div class="name">${x.color ? `<span class="swatch-mini" style="background:${escapeHtml(x.color)}"></span>` : ""}${escapeHtml(x.name)}</div>
          <div class="sub">${escapeHtml(x.sub)}</div>
        </div>
        <button type="button" class="btn icon" data-vis-kind="${x.kind}" data-vis-i="${x.i}" title="${vis ? "Gizle" : "Göster"}">${vis ? "👁" : "◌"}</button>
        <button type="button" class="btn icon" data-go-kind="${x.kind}" data-go-i="${x.i}" title="Git">➤</button>
        <button type="button" class="btn icon" data-route-kind="${x.kind}" data-route-i="${x.i}" title="Rota">🧭</button>
        <button type="button" class="btn icon" data-export-kind="${x.kind}" data-export-i="${x.i}" title="Dışa aktar">⬇</button>
        ${x.profile ? `<button type="button" class="btn icon" data-prof-kind="${x.kind}" data-prof-i="${x.i}" title="Rakım profili">⛰</button>` : ""}
        ${x.editable ? `<button type="button" class="btn icon" data-edit-shape="${x.i}" title="Düzenle">✎</button>` : ""}
        <button type="button" class="btn icon danger" data-del-kind="${x.kind}" data-del-i="${x.i}">🗑</button>
      </li>`;
          })
          .join("")
      : `<li><div class="meta"><div class="sub">Aramayla eşleşen şekil yok</div></div></li>`
    : `<li><div class="meta"><div class="sub">Kayıtlı şekil yok</div></div></li>`;
}

let infoReqId = 0;

async function updateInfo(lat, lon, opts = {}) {
  lastFocus = { lat, lon };
  const mgrs = toMgrs(lat, lon);
  $("#infoMgrs").textContent = mgrs;
  $("#infoLat").textContent = lat.toFixed(6);
  $("#infoLon").textContent = lon.toFixed(6);
  if (lastGps && !opts.fromMap) {
    $("#infoAcc").textContent = lastGps.acc != null ? `±${Math.round(lastGps.acc)} m` : "—";
  }
  if (!navigator.onLine) {
    $("#infoElev").textContent = "çevrimdışı";
    $("#infoSlope").textContent = "—";
    return;
  }
  const req = ++infoReqId;
  try {
    const { elev, slope } = await getSlopeNear(lat, lon);
    // Eski istekler + konumunu ezmesin
    if (req !== infoReqId) return;
    if (elev != null) $("#infoElev").textContent = `${Math.round(elev)} m`;
    if (slope != null) $("#infoSlope").textContent = `%${slope.toFixed(1)}`;
  } catch (_) {}
}

async function copyText(text) {
  const t = String(text || "").trim();
  if (!t || t === "—") return toast("Kopyalanacak yok");
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(t);
    } else {
      const ta = document.createElement("textarea");
      ta.value = t;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    toast("Kopyalandı");
  } catch (_) {
    toast("Kopyalanamadı");
  }
}

function itemCenter(kind, index) {
  if (kind === "point") {
    const p = state.points[index];
    return p ? { lat: p.lat, lon: p.lon, zoom: 16 } : null;
  }
  if (kind === "shape") {
    const sh = state.shapes[index];
    if (!sh) return null;
    if (sh.center) return { lat: sh.center.lat, lon: sh.center.lon, zoom: 15 };
    if (sh.pts?.length) {
      const c = centroid(sh.pts);
      return { lat: c.lat, lon: c.lon, zoom: 15 };
    }
  }
  if (kind === "draw") {
    const d = state.drawings[index];
    if (!d) return null;
    if (d.labelLat != null) return { lat: d.labelLat, lon: d.labelLon, zoom: 15 };
    const stroke = d.strokes?.[0] || d.pts;
    if (stroke?.length) {
      const midPt = stroke[Math.floor(stroke.length / 2)];
      return { lat: midPt.lat, lon: midPt.lon, zoom: 15 };
    }
  }
  return null;
}

function goToItem(kind, index) {
  const c = itemCenter(kind, index);
  if (!c) return toast("Konum yok");
  map.setView([c.lat, c.lon], c.zoom || 15);
  updateInfo(c.lat, c.lon);
  closeSheets();
}

/** Rüzgar yönü hesapları: geldiği yön, estiği yön, milyem, Türkçe adı */
function windInfo(w) {
  if (!w || w.windDir == null) return null;
  const from = ((w.windDir % 360) + 360) % 360;
  const to = (from + 180) % 360;
  return {
    from,
    to,
    fromName: compassName(from),
    toName: compassName(to),
    fromMil: degToMil(from),
    toMil: degToMil(to),
    local: windNameTr(from),
    speed: w.wind,
    kmh: w.wind != null ? w.wind * 3.6 : null,
    gust: w.gust,
  };
}

function windText(w, short = false) {
  const wi = windInfo(w);
  if (!wi) return "—";
  const gust = wi.gust != null ? ` (hamle ${wi.gust})` : "";
  if (short) return `${wi.speed} m/s, ${wi.fromName} yönünden (${wi.local})`;
  return (
    `${wi.speed} m/s${gust} · ${wi.fromName} yönünden → ${wi.toName} yönüne esiyor · ` +
    `${Math.round(wi.from)}° / ${wi.fromMil} mil · ${wi.local}`
  );
}

function renderWeatherStrip(w) {
  if (!w) return;
  const sun = w.sunrise && w.sunset ? ` · ☀ ${w.sunrise}–${w.sunset}` : "";
  $("#infoWeather").textContent = `${w.desc}, ${w.temp}°C, nem %${w.humidity}${sun}`;
  $("#infoWind").textContent = windText(w);
}

async function refreshWeather(opts = {}) {
  const c = getViewCenter();
  if (!opts.quiet) toast("Hava alınıyor…");
  const w = await getWeather(c.lat, c.lon);
  if (!w) {
    $("#infoWeather").textContent = navigator.onLine ? "alınamadı" : "çevrimdışı";
    if (!opts.quiet) toast("Hava alınamadı");
    return null;
  }
  lastWeather = w;
  renderWeatherStrip(w);
  if (!opts.quiet) toast(`Rüzgar: ${windText(w, true)}`);
  return w;
}

let weatherTimer = null;
function scheduleWeather() {
  clearTimeout(weatherTimer);
  weatherTimer = setTimeout(() => refreshWeather({ quiet: true }), 1500);
}

function startGps() {
  if (!navigator.geolocation) return toast("Konum desteklenmiyor");
  navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude: lat, longitude: lon, accuracy: acc, altitude: alt, speed, heading } = pos.coords;
      lastGps = { lat, lon, acc, alt, speed, heading, t: pos.timestamp || Date.now() };
      $("#infoAcc").textContent = acc != null ? `±${Math.round(acc)} m (GPS)` : "—";
      renderGpsMotion();
      updateNav();
      sync3dGps();
      if (!gpsMarker) {
        gpsMarker = L.circleMarker([lat, lon], {
          radius: 8,
          color: "#fff",
          fillColor: "#4a9fd4",
          fillOpacity: 1,
          weight: 2,
        }).addTo(map);
        gpsAccuracy = L.circle([lat, lon], {
          radius: acc || 20,
          color: "#4a9fd4",
          fillOpacity: 0.08,
          weight: 1,
        }).addTo(map);
      } else {
        gpsMarker.setLatLng([lat, lon]);
        gpsAccuracy.setLatLng([lat, lon]);
        gpsAccuracy.setRadius(acc || 20);
      }
      if (tracking) appendTrackPoint(lat, lon, { alt, t: lastGps.t });
    },
    (err) => toast("Konum: " + (err.message || "hata")),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
  );
}

function goToLocation() {
  if (!navigator.geolocation) return toast("Konum desteklenmiyor");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      const acc = pos.coords.accuracy;
      const alt = pos.coords.altitude;
      lastGps = { lat, lon, acc, alt };
      map.setView([lat, lon], Math.max(map.getZoom(), 17), { animate: true });
      if (view3dActive()) {
        map3d.easeTo({ center: [lon, lat], zoom: Math.max(map3d.getZoom(), 17), duration: 600 });
      }
      if (gpsMarker) {
        gpsMarker.setLatLng([lat, lon]);
        if (gpsAccuracy) {
          gpsAccuracy.setLatLng([lat, lon]);
          gpsAccuracy.setRadius(acc || 20);
        }
      }
      $("#infoAcc").textContent = acc != null ? `±${Math.round(acc)} m (GPS)` : "—";
      updateInfo(lat, lon, { fromMap: true });
      toast("Konum ortalandı");
    },
    () => toast("Konum alınamadı"),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
  );
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {});
    }
  } catch (_) {}
}

async function releaseWakeLock() {
  try {
    await wakeLockSentinel?.release();
  } catch (_) {}
  wakeLockSentinel = null;
}

function trackTotalDist() {
  let total = 0;
  for (let i = 1; i < trackPts.length; i++) {
    const a = trackPts[i - 1];
    const b = trackPts[i];
    total += distanceM(a.lat, a.lon, b.lat, b.lon);
  }
  return total;
}

function trackStats() {
  const dist = trackTotalDist();
  const t0 = trackTimes.find((t) => t != null);
  const t1 = [...trackTimes].reverse().find((t) => t != null);
  const duration = t0 != null && t1 != null ? (t1 - t0) / 1000 : 0;
  let gain = 0;
  let loss = 0;
  let prev = null;
  for (const a of trackAlts) {
    if (a == null) continue;
    if (prev != null) {
      const d = a - prev;
      if (d > 0) gain += d;
      else loss -= d;
    }
    prev = a;
  }
  const avgKmh = duration > 0 ? (dist / duration) * 3.6 : null;
  return { dist, duration, gain, loss, avgKmh };
}

function updateTrackLive() {
  const el = $("#trackLive");
  if (!el) return;
  const s = trackStats();
  el.textContent =
    `İz · ${fmtDist(s.dist)} · ${fmtDuration(s.duration)}` +
    (s.avgKmh != null ? ` · ${s.avgKmh.toFixed(1)} km/s` : "");
}

function redrawTrackLine() {
  if (trackLine) {
    try {
      tempLayer.removeLayer(trackLine);
    } catch (_) {}
    trackLine = null;
  }
  if (trackPts.length >= 2) {
    trackLine = L.polyline(
      trackPts.map((p) => [p.lat, p.lon]),
      { color: "#e85d4a", weight: 4 }
    ).addTo(tempLayer);
  }
}

function appendTrackPoint(lat, lon, meta = {}) {
  if (trackPts.length) {
    const last = trackPts[trackPts.length - 1];
    if (distanceM(last.lat, last.lon, lat, lon) < 4) {
      map.setView([lat, lon], map.getZoom(), { animate: false });
      return;
    }
  }
  trackPts.push({ lat, lon });
  trackTimes.push(meta.t ?? Date.now());
  trackAlts.push(meta.alt ?? null);
  redrawTrackLine();
  updateTrackLive();
  map.setView([lat, lon], map.getZoom(), { animate: false });
}

function startTrack() {
  if (tracking) return toast("İz zaten aktif");
  if (activeTool === "draw") exitDrawMode(true);
  areaPts = [];
  cancelPick();
  clearTemp();
  resetMapInteractions();

  tracking = true;
  trackPts = [];
  trackTimes = [];
  trackAlts = [];
  trackLine = null;
  $("#trackBar").hidden = false;
  activeTool = "track";
  highlightTool("track");
  setModeBanner("İz takibi açık");
  updateTrackLive();
  if (lastGps) appendTrackPoint(lastGps.lat, lastGps.lon, { alt: lastGps.alt });
  clearInterval(startTrack._timer);
  startTrack._timer = setInterval(() => tracking && updateTrackLive(), 1000);
  requestWakeLock();
  toast("İz takibi başladı");
}

function stopTrack(save) {
  if (save) {
    finishTrackSave();
    return;
  }
  clearInterval(startTrack._timer);
  tracking = false;
  trackPts = [];
  trackTimes = [];
  trackAlts = [];
  if (trackLine) {
    try {
      tempLayer.removeLayer(trackLine);
    } catch (_) {}
    trackLine = null;
  }
  $("#trackBar").hidden = true;
  if (activeTool === "track") {
    activeTool = null;
    clearToolHighlight();
  }
  setModeBanner("");
  requestWakeLock();
}

function finishTrackSave() {
  if (trackPts.length < 2) return toast("En az 2 nokta gerekli");
  const pts = trackPts.map((p) => ({ lat: p.lat, lon: p.lon }));
  const stats = trackStats();
  const dist = stats.dist;
  const times = trackTimes.slice();
  const alts = trackAlts.slice();
  clearInterval(startTrack._timer);
  tracking = false;
  trackPts = [];
  trackTimes = [];
  trackAlts = [];
  trackLine = null;
  $("#trackBar").hidden = true;
  activeTool = null;
  clearToolHighlight();
  setModeBanner("");
  clearTemp();
  L.polyline(
    pts.map((p) => [p.lat, p.lon]),
    { color: "#e85d4a", weight: 4 }
  ).addTo(tempLayer);
  const midPt = pts[Math.floor(pts.length / 2)];
  addMapLabel(
    tempLayer,
    midPt.lat,
    midPt.lon,
    `<span class="hl">${fmtDist(dist)}</span>`,
    true
  );
  pendingShape = {
    type: "track",
    pts,
    dist,
    color: "#e85d4a",
    times,
    alts: alts.some((a) => a != null) ? alts : undefined,
    duration: stats.duration,
    avgKmh: stats.avgKmh,
    gain: stats.gain,
    loss: stats.loss,
  };
  showResult(
    "İz",
    `<strong>Mesafe:</strong> ${fmtDist(dist)}<br/><strong>Süre:</strong> ${fmtDuration(stats.duration)}` +
      (stats.avgKmh != null ? `<br/><strong>Ort. hız:</strong> ${stats.avgKmh.toFixed(1)} km/s` : "") +
      (stats.gain || stats.loss
        ? `<br/><strong>Tırmanış:</strong> +${Math.round(stats.gain)} m / −${Math.round(stats.loss)} m`
        : "") +
      `<br/><strong>Nokta:</strong> ${pts.length}`,
    "İz"
  );
  requestWakeLock();
}

function onCenterAction() {
  const { lat, lon } = getViewCenter();

  if (!view3dActive() && (pickMode || activeTool === "area")) {
    onMapClick({ latlng: L.latLng(lat, lon) });
    return;
  }

  openQuickMenu({ lat, lon, name: null });
}

function openQuickMenu({ lat, lon, name }) {
  quickPoint = { lat, lon, name: name || null };
  const title = $("#quickTitle");
  if (title) title.textContent = name || "Bu noktadan";
  const mgrs = toMgrs(lat, lon);
  const la = Number(lat).toFixed(6);
  const lo = Number(lon).toFixed(6);
  const mgrsEl = $("#quickMgrs");
  const latEl = $("#quickLat");
  const lonEl = $("#quickLon");
  if (mgrsEl) mgrsEl.textContent = mgrs;
  if (latEl) latEl.textContent = la;
  if (lonEl) lonEl.textContent = lo;
  fillQuickCoords(Number(lat), Number(lon));
  openSheet("#sheetQuick");
}

function applyChromeHidden(hidden, remember = true) {
  const app = $("#app");
  const topBtn = $("#btnChromeToggle");
  const on = !!hidden;
  app.classList.toggle("chrome-hidden", on);
  if (topBtn) {
    topBtn.textContent = on ? "Göster" : "Gizle";
    topBtn.title = on ? "Alt menüyü göster" : "Alt menüyü gizle";
  }
  if (remember) state.settings.chromeHidden = on;
  setTimeout(() => {
    map?.invalidateSize();
    map3d?.resize();
  }, 80);
}

/** Kalem açılınca alt menüyü geçici gizle, kalemden çıkınca geri getir */
let chromeAutoHidden = false;
function autoHideChromeForDraw(on) {
  if (on) {
    if (!$("#app").classList.contains("chrome-hidden")) {
      chromeAutoHidden = true;
      applyChromeHidden(true, false);
    }
  } else if (chromeAutoHidden) {
    chromeAutoHidden = false;
    applyChromeHidden(false, false);
  }
}

function toggleChrome() {
  chromeAutoHidden = false;
  const next = !$("#app").classList.contains("chrome-hidden");
  applyChromeHidden(next);
  persist();
  toast(next ? "Alt menü gizlendi" : "Alt menü gösterildi");
}

function syncCircleCenterUi() {
  $("#circleSavedWrap").classList.toggle("hidden", $("#circleCenter").value !== "saved");
}
function syncArcCenterUi() {
  $("#arcSavedWrap").classList.toggle("hidden", $("#arcCenter").value !== "saved");
}
function syncSavePtUi() {
  const src = $("#savePtSrc").value;
  $("#savePtManual").classList.toggle("hidden", src !== "manual");
  const fmt = $("#savePtFmt").value;
  $("#savePtMgrsWrap").classList.toggle("hidden", fmt !== "mgrs");
  $("#savePtLlWrap").classList.toggle("hidden", fmt !== "ll");
}

function syncParselSrcUi() {
  $("#parselSavedWrap").classList.toggle("hidden", $("#parselSrc").value !== "saved");
}

const TKGM_PARSEL_URL = "https://parselsorgu.tkgm.gov.tr/";

function showParselRedirect(lat, lon) {
  const la = Number(lat).toFixed(6);
  const lo = Number(lon).toFixed(6);
  const latEl = $("#parselLatVal");
  const lonEl = $("#parselLonVal");
  latEl.textContent = la;
  lonEl.textContent = lo;
  latEl.dataset.v = la;
  lonEl.dataset.v = lo;
  openSheet("#sheetParselGo");
  activeTool = null;
  clearToolHighlight();
  setModeBanner("");
  // Otomatik açma yok — kullanıcı düğmesine bassın (sistem tarayıcısı için jest gerekir)
  toast("Enlem/boylam hazır — Sistem tarayıcısında aç");
}

async function copyParselLatQuiet() {
  const la = $("#parselLatVal")?.dataset?.v;
  if (!la) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(la);
  } catch (_) {}
}

/** Sistem tarayıcısında aç (PWA / gömülü sekme dışında) */
function openInSystemBrowser(url) {
  const u = String(url || "").trim();
  if (!u) return;
  const ua = navigator.userAgent || "";

  if (/Android/i.test(ua)) {
    // Tam tarayıcıya çık: intent (Custom Tab / gömülü görünümü atlar)
    const hostPath = u.replace(/^https?:\/\//i, "");
    const intent =
      `intent://${hostPath}` +
      `#Intent;scheme=https;action=android.intent.action.VIEW;` +
      `category=android.intent.category.BROWSABLE;` +
      `S.browser_fallback_url=${encodeURIComponent(u)};end`;
    window.location.href = intent;
    return;
  }

  if (/iPhone|iPad|iPod/i.test(ua)) {
    // Kullanıcı jesti + _blank → Safari (standalone PWA'da gömülü açılmaz)
    const a = document.createElement("a");
    a.href = u;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  const w = window.open(u, "_blank", "noopener,noreferrer");
  if (!w) window.location.href = u;
}

/** TKGM sitesini sistem tarayıcısında aç */
function openTkgmInBrowser(latForClipboard) {
  const la = latForClipboard || $("#parselLatVal")?.dataset?.v;
  if (la) {
    try {
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(la);
    } catch (_) {}
  }
  openInSystemBrowser(TKGM_PARSEL_URL);
  toast("Sistem tarayıcısı açılıyor — enlem panoda");
}

function fmtDateTime(d = new Date()) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}.${mm}.${yyyy} ${hh}:${mi}`;
}

function getItemAnchor(kind, index) {
  if (kind === "point") {
    const p = state.points[index];
    return p ? { lat: p.lat, lon: p.lon, name: p.name } : null;
  }
  if (kind === "shape") {
    const sh = state.shapes[index];
    if (!sh) return null;
    const name = sh.name || sh.type;
    if (sh.center) return { lat: sh.center.lat, lon: sh.center.lon, name };
    if (sh.pts?.length) {
      if ((sh.type === "measure" || sh.type === "bearing") && sh.pts.length >= 2) {
        const a = sh.pts[0];
        const b = sh.pts[1];
        return { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2, name };
      }
      const c = centroid(sh.pts);
      return { lat: c.lat, lon: c.lon, name };
    }
    return null;
  }
  if (kind === "draw") {
    const d = state.drawings[index];
    if (!d) return null;
    const name = d.name || "Çizim";
    if (d.labelLat != null) return { lat: d.labelLat, lon: d.labelLon, name };
    const stroke = d.strokes?.[0] || d.pts;
    if (stroke?.length) {
      const midPt = stroke[Math.floor(stroke.length / 2)];
      return { lat: midPt.lat, lon: midPt.lon, name };
    }
  }
  return null;
}

function openRouteTo(lat, lon, _name) {
  window.open(
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(lat + "," + lon)}`,
    "_blank",
    "noopener"
  );
}

async function exportItem(kind, index) {
  let name = "MKSI";
  let payload;
  if (kind === "point") {
    const p = state.points[index];
    if (!p) return toast("Nokta yok");
    payload = { app: "MKSI", version: 1, exportedAt: new Date().toISOString(), points: [p] };
    name = p.name || "Nokta";
  } else if (kind === "shape") {
    const s = state.shapes[index];
    if (!s) return toast("Şekil yok");
    payload = { app: "MKSI", version: 1, exportedAt: new Date().toISOString(), shapes: [s] };
    name = s.name || s.type || "Şekil";
  } else if (kind === "draw") {
    const d = state.drawings[index];
    if (!d) return toast("Çizim yok");
    payload = { app: "MKSI", version: 1, exportedAt: new Date().toISOString(), drawings: [d] };
    name = d.name || "Çizim";
  } else {
    return;
  }
  const filename = exportFileName(name, dateStamp());
  const r = await downloadJson(filename, JSON.stringify(payload, null, 2));
  if (r === "download") toast(`Dosya indirildi: ${filename}`);
  else toast("Dosya indirilemedi");
}

function dateStamp() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}.${mm}.${yyyy}_${hh}-${mi}`;
}

function defaultLabel(sh) {
  if (sh.type === "circle") return "Daire";
  if (sh.type === "arc") return "Kavis";
  if (sh.type === "area") return "Alan";
  if (sh.type === "bearing") return "İstikamet";
  if (sh.type === "measure") return "Mesafe";
  if (sh.type === "track") return "İz";
  if (sh.type === "draw") return "Çizim";
  if (sh.type === "parsel") return sh.ozet || "Parsel";
  return "Şekil";
}

function mergeById(a, b) {
  const m = new Map(a.map((x) => [x.id, x]));
  for (const x of b) m.set(x.id || uid(), x);
  return [...m.values()];
}

/* ===================== AlpineQuest tarzı ek özellikler ===================== */

/* —— GPS hız / yön —— */
function renderGpsMotion() {
  const el = $("#infoMotion");
  if (!el || !lastGps) return;
  const parts = [];
  if (lastGps.speed != null && Number.isFinite(lastGps.speed)) parts.push(`${(lastGps.speed * 3.6).toFixed(1)} km/s`);
  if (lastGps.heading != null && Number.isFinite(lastGps.heading) && lastGps.speed > 0.5) {
    parts.push(`${Math.round(lastGps.heading)}° ${compassName(lastGps.heading)} / ${degToMil(lastGps.heading)} mil`);
  }
  if (lastGps.alt != null && Number.isFinite(lastGps.alt)) parts.push(`GPS rakım ${Math.round(lastGps.alt)} m`);
  el.textContent = parts.length ? parts.join(" · ") : "—";
  $("#rowMotion")?.classList.toggle("hidden", !parts.length);
}

/* —— Hedefe git (navigasyon) —— */
function startNav(target) {
  navTarget = { lat: target.lat, lon: target.lon, name: target.name || toMgrs(target.lat, target.lon) };
  closeSheets();
  $("#navBar").hidden = false;
  updateNav();
  if (!lastGps) toast("Konum bekleniyor…");
}

function stopNav() {
  navTarget = null;
  navLayer?.clearLayers();
  $("#navBar").hidden = true;
  sync3dOverlays();
}

function updateNav() {
  if (!navTarget) return;
  if (!navLayer) navLayer = L.layerGroup().addTo(map);
  navLayer.clearLayers();
  L.circleMarker([navTarget.lat, navTarget.lon], {
    radius: 9,
    color: "#e85d4a",
    fillColor: "#fff",
    fillOpacity: 1,
    weight: 4,
  }).addTo(navLayer);
  const el = $("#navLive");
  if (!lastGps) {
    el.textContent = `Hedef ${navTarget.name} · konum bekleniyor`;
    return;
  }
  const d = distanceM(lastGps.lat, lastGps.lon, navTarget.lat, navTarget.lon);
  const deg = bearingDeg(lastGps.lat, lastGps.lon, navTarget.lat, navTarget.lon);
  const mil = degToMil(deg);
  L.polyline(
    [
      [lastGps.lat, lastGps.lon],
      [navTarget.lat, navTarget.lon],
    ],
    { color: "#e85d4a", weight: 3, dashArray: "8 6" }
  ).addTo(navLayer);
  let eta = "";
  if (lastGps.speed > 0.5) eta = ` · ~${fmtDuration(d / lastGps.speed)}`;
  // Yön oku: gidiş yönüne (GPS rotası ya da pusula) göre hedef ne tarafta
  const facing = lastGps.speed > 0.5 && Number.isFinite(lastGps.heading) ? lastGps.heading : deviceHeading;
  const arrow = $("#navArrow");
  if (arrow) arrow.style.transform = `rotate(${facing != null ? deg - facing : deg}deg)`;
  el.textContent = `${navTarget.name}: ${fmtDist(d)} · ${mil} mil (${Math.round(deg)}° ${compassName(deg)})${eta}`;
  if (d < 15 && !updateNav._arrived) {
    updateNav._arrived = true;
    toast("Hedefe varıldı", 4000);
    navigator.vibrate?.([200, 100, 200]);
  } else if (d > 30) updateNav._arrived = false;
}

/* —— Pusula —— */
function onOrientation(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === "number") h = e.webkitCompassHeading;
  else if (e.absolute && typeof e.alpha === "number") h = 360 - e.alpha;
  if (h == null) return;
  const so = screen.orientation?.angle || window.orientation || 0;
  deviceHeading = (((h + so) % 360) + 360) % 360;
  const el = $("#infoCompass");
  if (el) el.textContent = `${Math.round(deviceHeading)}° ${compassName(deviceHeading)} / ${degToMil(deviceHeading)} mil`;
  $("#rowCompass")?.classList.remove("hidden");
  if (compassFollow) {
    const now = Date.now();
    if (now - (onOrientation._t || 0) > 120) {
      onOrientation._t = now;
      if (view3dActive()) map3d.setBearing(deviceHeading);
      else if (typeof map.setBearing === "function" && Math.abs((map.getBearing() || 0) - deviceHeading) > 1) {
        map.setBearing(deviceHeading);
      }
    }
  }
  if (navTarget) updateNav();
}

async function startCompass(follow) {
  try {
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== "granted") return toast("Pusula izni verilmedi");
    }
  } catch (_) {}
  if (!startCompass._on) {
    startCompass._on = true;
    if ("ondeviceorientationabsolute" in window) window.addEventListener("deviceorientationabsolute", onOrientation);
    else window.addEventListener("deviceorientation", onOrientation);
  }
  if (follow != null) {
    compassFollow = follow;
    $("#btnCompassFollow")?.classList.toggle("active", compassFollow);
    toast(compassFollow ? "Pusula modu: harita yönünüze döner" : "Pusula modu kapalı");
    if (!compassFollow) resetNorth();
  }
  setTimeout(() => {
    if (deviceHeading == null) {
      $("#infoCompass").textContent = "sensör yok";
      $("#rowCompass")?.classList.remove("hidden");
    }
  }, 2500);
}

/* —— MGRS / UTM ızgara —— */
function syncGrid() {
  if (!map) return;
  if (!gridLayer) gridLayer = L.layerGroup().addTo(map);
  gridLayer.clearLayers();
  if (!state.settings.grid) return;
  const z = map.getZoom();
  let step;
  if (z >= 13) step = 1000;
  else if (z >= 10) step = 10000;
  else if (z >= 7) step = 100000;
  else return;
  const c = map.getCenter();
  const zone = utmZoneFor(c.lat, c.lng);
  const hemi = c.lat >= 0 ? "N" : "S";
  const b = map.getBounds().pad(0.6);
  const corners = [b.getNorthWest(), b.getNorthEast(), b.getSouthWest(), b.getSouthEast()].map((p) =>
    toUtm(p.lat, p.lng, zone)
  );
  const minE = Math.floor(Math.min(...corners.map((u) => u.easting)) / step) * step;
  const maxE = Math.ceil(Math.max(...corners.map((u) => u.easting)) / step) * step;
  const minN = Math.floor(Math.min(...corners.map((u) => u.northing)) / step) * step;
  const maxN = Math.ceil(Math.max(...corners.map((u) => u.northing)) / step) * step;
  if ((maxE - minE) / step > 120 || (maxN - minN) / step > 120) return;
  const cu = toUtm(c.lat, c.lng, zone);
  const opts = { color: "#ffffff", weight: 1, opacity: 0.6, interactive: false };
  const fmtNum = (v) => (step === 1000 ? String(Math.floor(v / 1000) % 100).padStart(2, "0") : step === 10000 ? String(Math.floor(v / 10000) % 10) : `${Math.round(v / 1000)}k`);
  const samples = 12;
  for (let e = minE; e <= maxE; e += step) {
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const p = fromUtm(zone, hemi, e, minN + ((maxN - minN) * i) / samples);
      pts.push([p.lat, p.lon]);
    }
    L.polyline(pts, opts).addTo(gridLayer);
    const lp = fromUtm(zone, hemi, e, Math.round(cu.northing / step) * step + step / 2);
    addMapLabel(gridLayer, lp.lat, lp.lon, `<span class="grid-num">${fmtNum(e)}</span>`, false, true);
  }
  for (let n = minN; n <= maxN; n += step) {
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const p = fromUtm(zone, hemi, minE + ((maxE - minE) * i) / samples, n);
      pts.push([p.lat, p.lon]);
    }
    L.polyline(pts, opts).addTo(gridLayer);
    const lp = fromUtm(zone, hemi, Math.round(cu.easting / step) * step + step / 2, n);
    addMapLabel(gridLayer, lp.lat, lp.lon, `<span class="grid-num">${fmtNum(n)}</span>`, false, true);
  }
}

function toggleGrid() {
  state.settings.grid = !state.settings.grid;
  syncGrid();
  syncLayerUi();
  persist();
  toast(state.settings.grid ? "MGRS ızgara açık (1 km / 10 km)" : "Izgara kapalı");
}

/* —— Nokta projeksiyonu (istikamet + mesafe ile yeni nokta) —— */
let projectionFrom = null;
function openProjectionSheet(from) {
  projectionFrom = from;
  $("#projFrom").textContent = `${from.name ? from.name + " · " : ""}${toMgrs(from.lat, from.lon)}`;
  $("#projName").value = "";
  openSheet("#sheetProjection");
}

function doProjection(save) {
  if (!projectionFrom) return;
  const mil = Number($("#projMil").value);
  const dist = Number($("#projDist").value);
  if (!Number.isFinite(mil) || !Number.isFinite(dist) || dist <= 0) return toast("İstikamet ve mesafe girin");
  const p = destination(projectionFrom.lat, projectionFrom.lon, mil, dist);
  clearTemp();
  L.polyline(
    [
      [projectionFrom.lat, projectionFrom.lon],
      [p.lat, p.lon],
    ],
    { color: "#9b59b6", weight: 3, dashArray: "6 4" }
  ).addTo(tempLayer);
  labelLine(tempLayer, projectionFrom, p, dist, Math.round(mil), "");
  $("#projResult").innerHTML = `<strong>Yeni nokta:</strong> ${toMgrs(p.lat, p.lon)}<br/>${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
  if (save) {
    savePointAt(p.lat, p.lon, $("#projName").value.trim() || `Proj ${Math.round(mil)}/${Math.round(dist)}`);
    closeSheets();
  } else {
    map.fitBounds(
      L.latLngBounds([projectionFrom.lat, projectionFrom.lon], [p.lat, p.lon]).pad(0.3),
      { maxZoom: 16 }
    );
  }
}

/* —— Rakım profili —— */
function resamplePath(pts, maxSamples = 160) {
  const total = pathLength(pts);
  if (total === 0) return { samples: pts.slice(0, 1), dists: [0], total };
  const n = Math.max(20, Math.min(maxSamples, Math.ceil(total / 20)));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distanceM(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon));
  const samples = [];
  const dists = [];
  let j = 1;
  for (let k = 0; k <= n; k++) {
    const d = (total * k) / n;
    while (j < pts.length - 1 && cum[j] < d) j++;
    const seg = cum[j] - cum[j - 1] || 1;
    const t = Math.min(1, Math.max(0, (d - cum[j - 1]) / seg));
    samples.push({
      lat: pts[j - 1].lat + (pts[j].lat - pts[j - 1].lat) * t,
      lon: pts[j - 1].lon + (pts[j].lon - pts[j - 1].lon) * t,
    });
    dists.push(d);
  }
  return { samples, dists, total };
}

function drawProfileChart() {
  const cv = $("#profileCanvas");
  if (!cv || !profileData) return;
  const { dists, elevs, total } = profileData;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 320;
  const h = cv.clientHeight || 180;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const pad = { l: 44, r: 8, t: 10, b: 22 };
  const min = Math.min(...elevs);
  const max = Math.max(...elevs);
  const span = Math.max(10, max - min);
  const lo = min - span * 0.08;
  const hi = max + span * 0.08;
  const X = (d) => pad.l + ((w - pad.l - pad.r) * d) / (total || 1);
  const Y = (e) => pad.t + ((h - pad.t - pad.b) * (hi - e)) / (hi - lo);
  ctx.strokeStyle = "#2e3d52";
  ctx.fillStyle = "#8a9bb0";
  ctx.font = "10px system-ui, sans-serif";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const e = lo + ((hi - lo) * i) / 4;
    const y = Y(e);
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${Math.round(e)} m`, pad.l - 4, y);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let i = 0; i <= 4; i++) {
    const d = (total * i) / 4;
    ctx.fillText(fmtDist(d).replace(".0 m", " m"), X(d), h - pad.b + 5);
  }
  ctx.beginPath();
  elevs.forEach((e, i) => (i ? ctx.lineTo(X(dists[i]), Y(e)) : ctx.moveTo(X(dists[i]), Y(e))));
  ctx.lineTo(X(total), h - pad.b);
  ctx.lineTo(X(0), h - pad.b);
  ctx.closePath();
  ctx.fillStyle = "rgba(61,154,106,0.3)";
  ctx.fill();
  ctx.beginPath();
  elevs.forEach((e, i) => (i ? ctx.lineTo(X(dists[i]), Y(e)) : ctx.moveTo(X(dists[i]), Y(e))));
  ctx.strokeStyle = "#3d9a6a";
  ctx.lineWidth = 2;
  ctx.stroke();
}

async function showProfile(pts, title) {
  if (!pts || pts.length < 2) return toast("Profil için hat gerekli");
  if (!navigator.onLine) return toast("Profil için internet gerekli");
  $("#profileTitle").textContent = `Rakım profili · ${title || ""}`;
  $("#profileStats").textContent = "Rakımlar alınıyor…";
  profileData = null;
  openSheet("#sheetProfile");
  const { samples, dists, total } = resamplePath(pts);
  const elevs = await getElevationProfile(samples);
  if (!elevs) {
    $("#profileStats").textContent = "Rakım verisi alınamadı";
    return;
  }
  let gain = 0;
  let loss = 0;
  let maxSlope = 0;
  for (let i = 1; i < elevs.length; i++) {
    const d = elevs[i] - elevs[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
    const run = dists[i] - dists[i - 1];
    if (run > 0) maxSlope = Math.max(maxSlope, Math.abs(d / run) * 100);
  }
  profileData = { dists, elevs, total };
  const min = Math.min(...elevs);
  const max = Math.max(...elevs);
  $("#profileStats").innerHTML =
    `<strong>Uzunluk:</strong> ${fmtDist(total)} · <strong>Başlangıç</strong> ${Math.round(elevs[0])} m → <strong>Bitiş</strong> ${Math.round(elevs[elevs.length - 1])} m<br/>` +
    `<strong>En düşük</strong> ${Math.round(min)} m · <strong>En yüksek</strong> ${Math.round(max)} m<br/>` +
    `<strong>Tırmanış</strong> +${Math.round(gain)} m · <strong>İniş</strong> −${Math.round(loss)} m · <strong>Maks. eğim</strong> %${maxSlope.toFixed(0)}`;
  requestAnimationFrame(drawProfileChart);
}

function shapeLinePts(sh) {
  if (!sh) return null;
  if (sh.strokes?.length) return sh.strokes.reduce((a, b) => (b.length > a.length ? b : a), sh.strokes[0]);
  if (sh.type === "area" || sh.type === "parsel") return sh.pts?.length ? [...sh.pts, sh.pts[0]] : null;
  if (sh.type === "circle") return null;
  if (sh.type === "arc" && sh.center) return [sh.center, destination(sh.center.lat, sh.center.lon, sh.mainMil, sh.dist)];
  return sh.pts?.length >= 2 ? sh.pts : null;
}

/* —— GPX / KML —— */
function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  toast(`Dosya indirildi: ${a.download}`);
}

function exportGeo(kind) {
  if (!state.points.length && !state.shapes.length && !state.drawings.length) return toast("Dışa aktarılacak veri yok");
  if (kind === "gpx") downloadText(`MKSI-${dateStamp()}.gpx`, toGpx(state), "application/gpx+xml");
  else downloadText(`MKSI-${dateStamp()}.kml`, toKml(state), "application/vnd.google-earth.kml+xml");
}

/* —— Hızlı menü koordinat biçimleri —— */
function fillQuickCoords(lat, lon) {
  const dms = $("#quickDms");
  const utm = $("#quickUtm");
  if (dms) dms.textContent = `${toDms(lat, true)} ${toDms(lon, false)}`;
  if (utm) utm.textContent = `UTM ${fmtUtm(lat, lon)}`;
  const info = $("#quickInfo");
  if (info) {
    let txt = "";
    if (lastGps) {
      const d = distanceM(lastGps.lat, lastGps.lon, lat, lon);
      const m = bearingMil(lastGps.lat, lastGps.lon, lat, lon);
      txt = `Konumumdan: ${fmtDist(d)} · ${m} mil`;
    }
    info.textContent = txt;
  }
}

function bindUi() {
  $("#btnLocate").addEventListener("click", goToLocation);
  $("#btnQuickGo")?.addEventListener("click", openQuickGoSheet);
  $("#btnNorth")?.addEventListener("click", resetNorth);
  $("#btnScreenshot")?.addEventListener("click", takeScreenshot);
  bindNorthDrag();
  $("#btnChromeToggle").addEventListener("click", toggleChrome);
  $("#btnCenterAction")?.addEventListener("click", onCenterAction);

  $$("#quickGoTabs .tab-btn").forEach((b) =>
    b.addEventListener("click", () => setQuickGoTab(b.dataset.qtab))
  );
  $("#qgAddFmt")?.addEventListener("change", syncQgAddFmt);
  $("#btnQgAdd")?.addEventListener("click", doQuickAdd);
  $("#qgAddMgrs")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") doQuickAdd();
  });
  $("#btnQgSearch")?.addEventListener("click", () => runQuickSearch());
  $("#qgSearchInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runQuickSearch();
  });
  $("#qgSearchResults")?.addEventListener("click", (e) => {
    const li = e.target.closest("[data-qg-i]");
    if (!li) return;
    const hits = $("#qgSearchResults")._hits || [];
    const hit = hits[Number(li.dataset.qgI)];
    if (hit) selectQuickSearchHit(hit, true);
  });
  $("#btnQgGoAdd")?.addEventListener("click", () => {
    if (!quickSearchHit) return toast("Sonuç seçin");
    const name = quickSearchHit.name || toMgrs(quickSearchHit.lat, quickSearchHit.lon);
    savePointAt(quickSearchHit.lat, quickSearchHit.lon, name);
    closeSheets();
  });

  $("#btnMenu").addEventListener("click", () => {
    renderLists();
    openSheet("#sheetMenu");
  });
  $("#btnLayers")?.addEventListener("click", () => {
    syncLayerUi();
    openSheet("#sheetLayers");
  });
  $("#backdrop").addEventListener("click", userCloseSheets);
  $$(".close-sheet").forEach((b) => b.addEventListener("click", userCloseSheets));

  $$("#layerList .layer-item").forEach((b) =>
    b.addEventListener("click", () => setBaseLayer(b.dataset.layer, { close: true }))
  );
  $("#btnView3d")?.addEventListener("click", () => {
    setView3d(!state.settings.view3d);
  });
  $("#btnView3dTop")?.addEventListener("click", () => {
    setView3d(!state.settings.view3d);
  });
  $("#btnPitchUp")?.addEventListener("click", () => nudgePitch(8));
  $("#btnPitchDown")?.addEventListener("click", () => nudgePitch(-8));

  $$("#toolbar .btn").forEach((b) =>
    b.addEventListener("click", () => {
      const t = b.dataset.tool;
      if (t === "finishArea") {
        if (pickMode === "measureMulti") return finishMultiMeasure();
        if (activeTool === "draw" && drawStrokes.length) return saveDrawStrokes();
        setTool("finishArea");
        return;
      }
      if (activeTool === t && t !== "weather") {
        if (t === "draw") exitDrawMode(true);
        if (t === "track") stopTrack(false);
        setTool(null);
        clearTemp();
        setModeBanner("");
        clearToolHighlight();
        return;
      }
      setTool(t);
    })
  );

  $("#btnTrackCancel")?.addEventListener("click", () => stopTrack(false));
  $("#btnTrackFinish")?.addEventListener("click", () => finishTrackSave());

  $("#btnQuickMeasure")?.addEventListener("click", () => {
    if (view3dActive()) return toast("Çizim için önce 3D’yi kapatın");
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    $("#measureName").value = "";
    startMultiMeasure([{ lat, lon }]);
  });
  $("#btnQuickBearing")?.addEventListener("click", () => {
    if (view3dActive()) return toast("Çizim için önce 3D’yi kapatın");
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    measureKind = "bearing";
    activeTool = "bearing";
    highlightTool("bearing");
    clearTemp();
    measurePts = [{ lat, lon }];
    L.circleMarker([lat, lon], { radius: 6, color: "#e8b84a", fillOpacity: 1 }).addTo(tempLayer);
    pickMode = "measure2";
    setModeBanner("2. noktaya dokun veya ◎");
  });
  $("#btnQuickCircle")?.addEventListener("click", () => {
    if (view3dActive()) return toast("Çizim için önce 3D’yi kapatın");
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    drawCircleAt(lat, lon);
  });
  $("#btnQuickArc")?.addEventListener("click", () => {
    if (view3dActive()) return toast("Çizim için önce 3D’yi kapatın");
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    drawArcAt(lat, lon);
  });
  $("#btnQuickArea")?.addEventListener("click", () => {
    if (view3dActive()) return toast("Çizim için önce 3D’yi kapatın");
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    activeTool = "area";
    highlightTool("area");
    areaPts = [{ lat, lon }];
    clearTemp();
    map.doubleClickZoom.disable();
    L.circleMarker([lat, lon], { radius: 5, color: "#4a9fd4", fillOpacity: 1 }).addTo(tempLayer);
    setModeBanner("1 köşe — Bitir ile tamamla");
  });
  $("#btnQuickPoint")?.addEventListener("click", () => {
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    closeSheets();
    askName("Nokta", (name) => {
      savePointAt(lat, lon, name || "Nokta");
    });
  });
  $("#btnQuickParsel")?.addEventListener("click", () => {
    if (!quickPoint) return;
    const { lat, lon } = quickPoint;
    showParselRedirect(lat, lon);
  });
  $("#btnQuickWeather")?.addEventListener("click", () => {
    closeSheets();
    refreshWeather();
  });
  $("#btnQuickNav")?.addEventListener("click", () => {
    if (!quickPoint) return;
    startNav(quickPoint);
  });
  $("#btnQuickProject")?.addEventListener("click", () => {
    if (!quickPoint) return;
    if (view3dActive()) return toast("Önce 3D’yi kapatın");
    openProjectionSheet(quickPoint);
  });
  $("#quickDms")?.addEventListener("click", () => copyText($("#quickDms").textContent));
  $("#quickUtm")?.addEventListener("click", () => copyText($("#quickUtm").textContent.replace(/^UTM /, "")));

  // Çok noktalı ölçüm çubuğu
  $("#btnMeasureUndo")?.addEventListener("click", undoMeasurePoint);
  $("#btnMeasureCancel")?.addEventListener("click", cancelMultiMeasure);
  $("#btnMeasureFinish")?.addEventListener("click", finishMultiMeasure);
  $("#btnMeasureCenter")?.addEventListener("click", () => {
    const c = map.getCenter();
    addMeasurePoint(c.lat, c.lng);
  });

  // Navigasyon
  $("#btnNavStop")?.addEventListener("click", stopNav);

  // Pusula / ızgara
  $("#btnCompass")?.addEventListener("click", () => startCompass(null).then(() => toast("Pusula açıldı")));
  $("#btnCompassFollow")?.addEventListener("click", () => startCompass(!compassFollow));
  $("#btnGrid")?.addEventListener("click", toggleGrid);
  $("#btnLabels")?.addEventListener("click", () => {
    state.settings.showLabels = !state.settings.showLabels;
    renderSaved();
    syncLayerUi();
    persist();
    toast(state.settings.showLabels ? "Etiketler açık" : "Etiketler kapalı");
  });
  $("#btnPhotoInfo")?.addEventListener("click", () => {
    state.settings.photoInfo = !state.settings.photoInfo;
    syncLayerUi();
    persist();
    toast(state.settings.photoInfo ? "Fotoğrafa ölçek ve kuzey eklenecek" : "Fotoğraf sade");
  });

  // Projeksiyon
  $("#btnProjPreview")?.addEventListener("click", () => doProjection(false));
  $("#btnProjSave")?.addEventListener("click", () => doProjection(true));

  // Profil
  $("#btnResultProfile")?.addEventListener("click", () => {
    const pts = shapeLinePts(pendingShape);
    if (!pts) return toast("Bu şekil için profil yok");
    showProfile(pts, pendingShape.name || defaultLabel(pendingShape));
  });
  window.addEventListener("resize", () => profileData && drawProfileChart());

  // GPX / KML
  $("#btnExportGpx")?.addEventListener("click", () => exportGeo("gpx"));
  $("#btnExportKml")?.addEventListener("click", () => exportGeo("kml"));


  $("#measureMode").addEventListener("change", () => {
    $("#measureSavedFields").classList.toggle("hidden", $("#measureMode").value !== "saved");
  });

  $("#btnMeasureGo").addEventListener("click", () => {
    const mode = $("#measureMode").value;
    closeSheets();
    activeTool = measureKind;
    highlightTool(measureKind);
    clearTemp();

    if (mode === "saved") {
      const a = getPointById($("#measureFrom").value);
      const b = getPointById($("#measureTo").value);
      if (!a || !b) return toast("İki kayıtlı nokta seçin");
      finishMeasureLine({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
      return;
    }
    if (mode === "gps-map" && measureKind === "measure") {
      if (!lastGps) return toast("Konum yok");
      startMultiMeasure([lastGps]);
      return;
    }
    if (mode === "map" && measureKind === "measure") {
      startMultiMeasure([]);
      return;
    }
    if (mode === "gps-map") {
      if (!lastGps) return toast("Konum yok");
      measurePts = [{ lat: lastGps.lat, lon: lastGps.lon }];
      L.circleMarker([lastGps.lat, lastGps.lon], {
        radius: 6,
        color: "#e8b84a",
        fillOpacity: 1,
      }).addTo(tempLayer);
      pickMode = "measure2";
      setModeBanner("2. noktaya dokun");
      return;
    }
    // map: two taps via pickMode measure1 → measure2
    measurePts = [];
    pickMode = "measure1";
    setModeBanner("1. noktaya dokun");
  });

  $("#circleCenter").addEventListener("change", syncCircleCenterUi);
  $("#arcCenter").addEventListener("change", syncArcCenterUi);
  $("#savePtSrc").addEventListener("change", syncSavePtUi);
  $("#savePtFmt").addEventListener("change", syncSavePtUi);

  $("#parselSrc").addEventListener("change", syncParselSrcUi);
  $("#btnParselGo").addEventListener("click", () => {
    const src = $("#parselSrc").value;
    if (src === "cross") {
      const c = map.getCenter();
      showParselRedirect(c.lat, c.lng);
    } else if (src === "gps") {
      if (!lastGps) return toast("Konum bekleniyor…");
      showParselRedirect(lastGps.lat, lastGps.lon);
    } else if (src === "saved") {
      const p = getPointById($("#parselSavedPt").value);
      if (!p) return toast("Nokta seçin");
      showParselRedirect(p.lat, p.lon);
    } else {
      pickMode = "parsel";
      closeSheets();
      setModeBanner("Parsel için noktaya dokun");
      toast("Haritada noktaya dokunun");
    }
  });
  $("#btnParselCopyLat").addEventListener("click", () =>
    copyText($("#parselLatVal").dataset.v || $("#parselLatVal").textContent)
  );
  $("#btnParselCopyLon").addEventListener("click", () =>
    copyText($("#parselLonVal").dataset.v || $("#parselLonVal").textContent)
  );
  $("#btnParselOpen").addEventListener("click", () => {
    openTkgmInBrowser();
  });
  $("#btnParselCopyLink")?.addEventListener("click", () => {
    const la = $("#parselLatVal")?.dataset?.v;
    const lo = $("#parselLonVal")?.dataset?.v;
    let text = TKGM_PARSEL_URL;
    if (la && lo) text = `TKGM Parsel Sorgu\nEnlem: ${la}\nBoylam: ${lo}\n${TKGM_PARSEL_URL}`;
    copyText(text);
  });

  $("#btnCircleDraw").addEventListener("click", () => {
    const mode = $("#circleCenter").value;
    if (mode === "gps") {
      if (!lastGps) return toast("Konum yok");
      drawCircleAt(lastGps.lat, lastGps.lon);
    } else if (mode === "saved") {
      const p = getPointById($("#circleSavedPt").value);
      if (!p) return toast("Nokta seçin");
      drawCircleAt(p.lat, p.lon);
    } else {
      pickMode = "circle";
      closeSheets();
      setModeBanner("Daire merkezi için dokun");
    }
  });
  $("#btnCircleClear").addEventListener("click", () => {
    clearTemp();
    $("#circleResult").innerHTML = "";
  });

  $("#btnArcDraw").addEventListener("click", () => {
    const mode = $("#arcCenter").value;
    if (mode === "gps") {
      if (!lastGps) return toast("Konum yok");
      drawArcAt(lastGps.lat, lastGps.lon);
    } else if (mode === "saved") {
      const p = getPointById($("#arcSavedPt").value);
      if (!p) return toast("Nokta seçin");
      drawArcAt(p.lat, p.lon);
    } else {
      pickMode = "arc";
      closeSheets();
      setModeBanner("Kavis merkezi için dokun");
    }
  });
  $("#btnArcClear").addEventListener("click", () => {
    clearTemp();
    $("#arcResult").innerHTML = "";
  });

  $("#btnSavePtGo").addEventListener("click", () => {
    const src = $("#savePtSrc").value;
    const name = $("#savePtName").value.trim() || "Nokta";
    if (src === "gps") {
      if (!lastGps) return toast("Konum yok");
      savePointAt(lastGps.lat, lastGps.lon, name);
      closeSheets();
    } else if (src === "cross") {
      const c = map.getCenter();
      savePointAt(c.lat, c.lng, name);
      closeSheets();
    } else if (src === "manual") {
      try {
        let lat;
        let lon;
        if ($("#savePtFmt").value === "mgrs") {
          ({ lat, lon } = fromMgrs($("#savePtMgrs").value));
        } else {
          lat = Number($("#savePtLat").value);
          lon = Number($("#savePtLon").value);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            throw new Error("Geçersiz enlem/boylam");
          }
        }
        savePointAt(lat, lon, name);
        closeSheets();
      } catch (err) {
        toast("Koordinat hatası: " + (err.message || err));
      }
    } else {
      pickMode = "savept";
      closeSheets();
      setModeBanner("Kaydedilecek noktaya dokun");
    }
  });

  $("#btnResultClear").addEventListener("click", () => {
    clearTemp();
    closeSheets();
  });

  $("#btnResultSave").addEventListener("click", () => {
    if (!pendingShape) return toast("Kayıt yok");
    const name = $("#resultName").value.trim() || pendingShape.name || "";
    const sh = {
      ...pendingShape,
      id: uid(),
      name: name || defaultLabel(pendingShape),
      savedAt: new Date().toISOString(),
    };
    if (sh.type === "area") {
      sh.color = $("#resultColor")?.value || sh.color || "#4a9fd4";
    }
    if (sh.type === "circle") sh.summary = `r=${sh.radius}m · ${fmtArea(sh.area)}`;
    else if (sh.type === "arc") sh.summary = `${sh.mainMil} · ${sh.dist}m`;
    else if (sh.type === "area") sh.summary = fmtArea(sh.area);
    else if (sh.type === "track")
      sh.summary = fmtDist(sh.dist) + (sh.duration ? ` · ${fmtDuration(sh.duration)}` : "");
    else if (sh.type === "measure" && sh.pts?.length > 2)
      sh.summary = `Toplam ${fmtDist(sh.dist)} · ${sh.pts.length} nokta`;
    else if (sh.type === "parsel") sh.summary = sh.summary || sh.ozet || "Parsel";
    else if (sh.dist != null) sh.summary = `${fmtDist(sh.dist)} · ${sh.mil} milyem`;
    state.shapes.push(sh);
    persist();
    renderSaved();
    clearTemp();
    closeSheets();
    toast(`Kaydedildi: ${sh.name}`);
  });

  $("#btnNameOk").addEventListener("click", () => {
    const n = $("#nameInput").value.trim();
    const cb = nameCallback;
    nameCallback = null;
    closeSheets();
    if (cb) cb(n);
  });

  $("#btnDrawUndo").addEventListener("click", undoDrawStroke);
  $("#btnDrawClose")?.addEventListener("click", closeDrawTool);
  $("#btnDrawClear").addEventListener("click", clearDrawStrokes);
  $("#btnDrawSave").addEventListener("click", saveDrawStrokes);

  async function toastDownloadOnly(r, filename) {
    if (r === "download") toast(`Dosya indirildi: ${filename}`);
    else toast("Dosya indirilemedi");
  }

  $("#btnExportAll").addEventListener("click", async () => {
    const filename = exportFileName("MKSI", dateStamp());
    await toastDownloadOnly(await downloadJson(filename, exportJson(state, "all")), filename);
  });
  $("#btnExportPts").addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!state.points.length) return toast("Dışa aktarılacak nokta yok");
    const filename = exportFileName("Noktalar", dateStamp());
    await toastDownloadOnly(await downloadJson(filename, exportJson(state, "points")), filename);
  });
  $("#btnExportShapes").addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!state.shapes.length && !state.drawings.length) return toast("Dışa aktarılacak şekil yok");
    const filename = exportFileName("Sekiller", dateStamp());
    await toastDownloadOnly(await downloadJson(filename, exportJson(state, "shapes")), filename);
  });
  $("#menuSearch")?.addEventListener("input", () => renderLists());
  // summary içindeki dışa aktar / görünürlük tıklanınca accordion kapanmasın
  $$(".menu-export-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => e.stopPropagation());
  });
  $("#btnTogglePtsVis")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.settings.hidePointsLayer = !state.settings.hidePointsLayer;
    persist();
    renderSaved();
    toast(state.settings.hidePointsLayer ? "Noktalar gizli" : "Noktalar görünür");
  });
  $("#btnToggleShapesVis")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.settings.hideShapesLayer = !state.settings.hideShapesLayer;
    persist();
    renderSaved();
    toast(state.settings.hideShapesLayer ? "Şekil/çizimler gizli" : "Şekil/çizimler görünür");
  });

  async function applyImportText(text) {
    const geo = parseGeoText(text);
    if (geo) {
      state.points = state.points.concat(geo.points);
      state.shapes = state.shapes.concat(geo.shapes);
      await persist();
      renderSaved();
      toast(`İçe aktarıldı: ${geo.points.length} nokta, ${geo.shapes.length} hat/alan`);
      const all = [...geo.points, ...geo.shapes.flatMap((s) => s.pts || [])];
      if (all.length) {
        map.fitBounds(L.latLngBounds(all.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 16 });
      }
      return;
    }
    const data = parseImport(text);
    if (data.points.length) state.points = mergeById(state.points, data.points);
    if (data.shapes.length) state.shapes = state.shapes.concat(data.shapes);
    if (data.drawings.length) state.drawings = state.drawings.concat(data.drawings);
    await persist();
    renderSaved();
    toast("İçe aktarıldı");
  }

  $("#btnImport").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      await applyImportText(await file.text());
    } catch (e) {
      toast("Aktarım hatası: " + e.message);
    }
    ev.target.value = "";
  });

  $("#btnClearAll").addEventListener("click", async () => {
    if (!confirm("Tüm noktalar, şekiller ve çizimler silinsin mi?")) return;
    state.points = [];
    state.shapes = [];
    state.drawings = [];
    await persist();
    renderSaved();
    clearTemp();
    toast("Temizlendi");
  });

  $("#pointsList").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-pt]");
    const vis = e.target.closest("[data-vis-kind]");
    const route = e.target.closest("[data-route-kind]");
    const exp = e.target.closest("[data-export-kind]");
    const go = e.target.closest("[data-go-kind]");
    const nav = e.target.closest("[data-nav-i]");
    if (nav) {
      const p = state.points[Number(nav.dataset.navI)];
      if (p) startNav(p);
      return;
    }
    if (del) {
      state.points = state.points.filter((x) => x.id !== del.dataset.delPt);
      persist();
      renderSaved();
      return;
    }
    if (vis && vis.dataset.visKind === "point") {
      const i = Number(vis.dataset.visI);
      const p = state.points[i];
      if (!p) return;
      p.hidden = !p.hidden;
      if (!p.hidden) state.settings.hidePointsLayer = false;
      persist();
      renderSaved();
      return;
    }
    if (route) {
      const anchor = getItemAnchor(route.dataset.routeKind, Number(route.dataset.routeI));
      if (!anchor) return toast("Konum yok");
      openRouteTo(anchor.lat, anchor.lon, anchor.name);
      return;
    }
    if (exp) {
      exportItem(exp.dataset.exportKind, Number(exp.dataset.exportI));
      return;
    }
    if (go) {
      goToItem(go.dataset.goKind, Number(go.dataset.goI));
    }
  });

  $("#shapesList").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-kind]");
    const vis = e.target.closest("[data-vis-kind]");
    const route = e.target.closest("[data-route-kind]");
    const exp = e.target.closest("[data-export-kind]");
    const go = e.target.closest("[data-go-kind]");
    const edit = e.target.closest("[data-edit-shape]");
    const prof = e.target.closest("[data-prof-kind]");
    if (prof) {
      const i = Number(prof.dataset.profI);
      const item = prof.dataset.profKind === "shape" ? state.shapes[i] : state.drawings[i];
      const pts = shapeLinePts(item);
      if (pts) showProfile(pts, item.name || "");
      return;
    }
    if (del) {
      const i = Number(del.dataset.delI);
      if (del.dataset.delKind === "shape") state.shapes.splice(i, 1);
      else state.drawings.splice(i, 1);
      persist();
      renderSaved();
      return;
    }
    if (vis) {
      const i = Number(vis.dataset.visI);
      const item = vis.dataset.visKind === "shape" ? state.shapes[i] : state.drawings[i];
      if (!item) return;
      item.hidden = !item.hidden;
      if (!item.hidden) state.settings.hideShapesLayer = false;
      persist();
      renderSaved();
      return;
    }
    if (edit) {
      openEditShape(Number(edit.dataset.editShape));
      return;
    }
    if (route) {
      const anchor = getItemAnchor(route.dataset.routeKind, Number(route.dataset.routeI));
      if (!anchor) return toast("Konum yok");
      openRouteTo(anchor.lat, anchor.lon, anchor.name);
      return;
    }
    if (exp) {
      exportItem(exp.dataset.exportKind, Number(exp.dataset.exportI));
      return;
    }
    if (go) {
      goToItem(go.dataset.goKind, Number(go.dataset.goI));
    }
  });

  $("#btnEditShapeSave").addEventListener("click", saveEditShape);
  $("#btnEditShapeDelete").addEventListener("click", () => {
    const index = Number($("#editShapeIndex").value);
    if (!Number.isFinite(index) || !state.shapes[index]) return;
    if (!confirm("Bu şekil silinsin mi?")) return;
    state.shapes.splice(index, 1);
    persist();
    renderSaved();
    closeSheets();
    toast("Silindi");
  });

  $("#infoMgrs").addEventListener("click", () => {
    copyText($("#infoMgrs").textContent);
  });
  $("#infoLat").addEventListener("click", () => copyText($("#infoLat").textContent));
  $("#infoLon").addEventListener("click", () => copyText($("#infoLon").textContent));
  $("#quickMgrs")?.addEventListener("click", () => copyText($("#quickMgrs").textContent));
  $("#quickLat")?.addEventListener("click", () => copyText($("#quickLat").textContent));
  $("#quickLon")?.addEventListener("click", () => copyText($("#quickLon").textContent));

  window.addEventListener("online", setNetDot);
  window.addEventListener("offline", setNetDot);
  setNetDot();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestWakeLock();
  });

  initSwatches("#circleSwatches", "#circleColor");
  initSwatches("#arcSwatches", "#arcColor");
}

async function registerSw() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./sw.js");
  } catch (_) {}
}

async function boot() {
  state = await loadState();
  if (!state.settings) state.settings = {};
  if (state.settings.hidePointsLayer == null) state.settings.hidePointsLayer = false;
  if (state.settings.hideShapesLayer == null) state.settings.hideShapesLayer = false;
  if (state.settings.lastPitch == null) state.settings.lastPitch = 60;
  initMap();
  bindUi();
  applyChromeHidden(!!state.settings.chromeHidden);
  startGps();
  registerSw();
  requestWakeLock();
  const c = map.getCenter();
  updateInfo(c.lat, c.lng, { fromMap: true });
  window.mksiMap = map;
  syncLayerUi();
  syncGrid();
  refreshWeather({ quiet: true });
  if (state.settings.view3d) {
    // Harita hazır olduktan sonra 3D aç
    setTimeout(() => enable3dView(), 200);
  }
}

boot();
