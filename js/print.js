/**
 * Ölçekli harita çıktısı (1:N) — kâğıt boyutu ve çözünürlüğe göre haritayı
 * birebir ölçekte çizer; PNG'ye DPI bilgisi yazar, yazdırırken gerçek ölçü korunur.
 */
import { snapshot2d } from "./snapshot.js";
import { toUtm, fromUtm, utmZoneFor } from "./geo.js";

const EARTH_MPP0 = 156543.03392; // zoom 0'da ekvatorda metre/piksel (256 px karo)
const SCREEN_DPI = 96; // CSS pikseli = 1/96 inç

export const PAPERS = {
  A5: [148, 210],
  A4: [210, 297],
  A3: [297, 420],
};
export const PRINT_MARGIN_MM = 8;
const MAX_PIXELS = 16e6;

export function mppAt(zoom, lat) {
  return (EARTH_MPP0 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

/** 1:N ölçek için zoom (dpi: hedef çözünürlük) */
export function scaleToZoom(scale, lat, dpi = SCREEN_DPI) {
  const mpp = (scale * 0.0254) / dpi;
  return Math.log2((EARTH_MPP0 * Math.cos((lat * Math.PI) / 180)) / mpp);
}

/** Zoom'dan ekran ölçeği (1:N, 96 dpi varsayımı) */
export function zoomToScale(zoom, lat, dpi = SCREEN_DPI) {
  return (mppAt(zoom, lat) * dpi) / 0.0254;
}

export function fmtScale(n) {
  return "1:" + Math.round(n).toLocaleString("tr-TR");
}

/** Kâğıttaki basılabilir alan (mm) */
export function printArea(paper, orient) {
  let [w, h] = PAPERS[paper] || PAPERS.A4;
  if (orient === "landscape") [w, h] = [h, w];
  return { w: w - 2 * PRINT_MARGIN_MM, h: h - 2 * PRINT_MARGIN_MM, paperW: w, paperH: h };
}

/** Kenar numaraları için harita çevresindeki beyaz şerit (mm) */
export const GRID_BAND_MM = 7;

/** Çıktının araziyi kapladığı alan (metre) — kenar şeridi varsa onun içi */
export function groundExtent(scale, paper, orient, withBand = false) {
  const a = printArea(paper, orient);
  const b = withBand ? 2 * GRID_BAND_MM : 0;
  return { w: ((a.w - b) / 1000) * scale, h: ((a.h - b) / 1000) * scale };
}

/** Otomatik ızgara aralığı: kâğıtta çizgiler arası ~15–60 mm */
export function autoGridInterval(scale) {
  const gapMm = (m) => (m / scale) * 1000;
  for (const p of [10, 100, 1000, 10000, 100000]) {
    if (gapMm(p) >= 15) {
      if (gapMm(p) <= 60) return p;
      break;
    }
  }
  for (const c of [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000]) if (gapMm(c) >= 15) return c;
  return 100000;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function frames(n = 2) {
  // Sayfa arka plandayken rAF durur: zaman aşımıyla devam et
  const raf = new Promise((r) => {
    const step = () => (--n <= 0 ? r() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
  return Promise.race([raf, sleep(120 * n)]);
}

async function waitTiles(map, timeoutMs = 25000) {
  const t0 = Date.now();
  let stable = 0;
  while (Date.now() - t0 < timeoutMs) {
    let pending = false;
    map.eachLayer((l) => {
      if (l instanceof L.GridLayer && typeof l._noTilesToLoad === "function" && !l._noTilesToLoad()) pending = true;
    });
    stable = pending ? 0 : stable + 1;
    if (stable >= 3) return true;
    await sleep(200);
  }
  return false;
}

/* —— "Map data not yet available" karolarını tanı —— */
const probe = document.createElement("canvas");
probe.width = probe.height = 16;
const probeCtx = probe.getContext("2d", { willReadFrequently: true });

function isPlaceholderTile(img) {
  try {
    probeCtx.clearRect(0, 0, 16, 16);
    probeCtx.drawImage(img, 0, 0, 16, 16);
    const d = probeCtx.getImageData(0, 0, 16, 16).data;
    let gray = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (Math.abs(r - g) < 8 && Math.abs(g - b) < 8 && r > 185 && r < 225) gray++;
    }
    return gray / 256 > 0.85;
  } catch (_) {
    return false;
  }
}

function imageryLayers(map) {
  const out = [];
  map.eachLayer((l) => {
    if (l instanceof L.TileLayer && /World_Imagery/i.test(l._url || "")) out.push(l);
  });
  return out;
}

/**
 * Ekran haritası için: uydu karoları bittiğinde (gri "Map data not yet available")
 * kendiliğinden bir alt zoom'un karolarını büyüterek göster. Uzaklaşınca sıfırlanır.
 */
export function watchImageryPlaceholders(map) {
  const check = (layer) => {
    const z = Math.round(map.getZoom());
    const tiles = Object.values(layer._tiles || {}).filter((t) => t.loaded && t.el?.naturalWidth && t.coords.z === z);
    if (tiles.length < 2 || z <= 13) return;
    const bad = tiles.filter((t) => isPlaceholderTile(t.el)).length;
    if (bad / tiles.length >= 0.25) {
      layer.options.maxNativeZoom = z - 1;
      layer.redraw();
    }
  };
  const hook = () => {
    for (const layer of imageryLayers(map)) {
      if (layer._mksiWatch) continue;
      layer._mksiWatch = true;
      layer.on("load", () => check(layer));
    }
  };
  hook();
  map.on("layeradd", hook);
  map.on("zoomend", () => {
    if (map.getZoom() > 16) return;
    for (const layer of imageryLayers(map)) {
      if (layer.options.maxNativeZoom != null && layer.options.maxNativeZoom < 19) delete layer.options.maxNativeZoom;
    }
  });
}

/**
 * Uydu karosu o zoom'da yoksa (gri yer tutucu) bir alt zoom'un karolarını büyüterek kullan.
 * Dönüş: geri alma fonksiyonu.
 */
async function ensureImageryDetail(map, onStatus) {
  const restores = [];
  for (const layer of imageryLayers(map)) {
    const orig = layer.options.maxNativeZoom;
    restores.push(() => {
      layer.options.maxNativeZoom = orig;
      layer.redraw();
    });
    for (let guard = 0; guard < 5; guard++) {
      const tiles = Object.values(layer._tiles || {}).filter((t) => t.loaded && t.el?.naturalWidth);
      if (!tiles.length) break;
      const z = tiles[0].coords.z;
      const bad = tiles.filter((t) => isPlaceholderTile(t.el)).length;
      if (bad / tiles.length < 0.25 || z <= 13) break;
      onStatus?.(`Uydu ayrıntısı yok (z${z}) — z${z - 1} kullanılıyor…`);
      layer.options.maxNativeZoom = z - 1;
      layer.redraw();
      await sleep(150);
      await waitTiles(map);
    }
  }
  return () => restores.forEach((f) => f());
}

function niceLen(maxM) {
  const p = 10 ** Math.floor(Math.log10(maxM));
  for (const k of [5, 2, 1]) if (k * p <= maxM) return k * p;
  return p;
}

function fmtM(m) {
  return m >= 1000 ? `${(m / 1000).toLocaleString("tr-TR")} km` : `${m} m`;
}

/* —— UTM ızgarası ve kenar numaraları —— */

/** 4425100 → ["44", "25", "100"]: önek küçük, MGRS km rakamları kalın, metre küçük */
function gridLabelParts(v, interval) {
  const km = Math.floor(v / 1000);
  const prefix = km >= 100 ? String(Math.floor(km / 100)) : "";
  const principal = String(km % 100).padStart(2, "0");
  const rest = interval < 1000 ? String(Math.round(v % 1000)).padStart(3, "0") : "";
  return [prefix, principal, rest];
}

function drawGridLabel(ctx, parts, x, y, k, rot = 0) {
  const [pre, main, rest] = parts;
  const fs = [k * 2.1, k * 3.1, k * 2.1];
  const fonts = fs.map((s, i) => `${i === 1 ? 800 : 600} ${s}px system-ui, sans-serif`);
  const texts = [pre, main, rest];
  const widths = texts.map((t, i) => {
    ctx.font = fonts[i];
    return t ? ctx.measureText(t).width : 0;
  });
  const gap = k * 0.35;
  const total = widths.reduce((a, b) => a + b, 0) + gap * (texts.filter(Boolean).length - 1);
  ctx.save();
  ctx.translate(x, y);
  if (rot) ctx.rotate(rot);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  let cx = -total / 2;
  const base = fs[1] * 0.36;
  texts.forEach((t, i) => {
    if (!t) return;
    ctx.font = fonts[i];
    ctx.fillText(t, cx, base);
    cx += widths[i] + gap;
  });
  ctx.restore();
}

/** Bir çizginin (piksel noktaları) dikdörtgen kenarını kestiği yer */
function crossAt(pts, axis, value) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1][axis];
    const b = pts[i][axis];
    if ((a - value) * (b - value) <= 0 && a !== b) {
      const t = (value - a) / (b - a);
      const o = axis === "x" ? "y" : "x";
      return pts[i - 1][o] + (pts[i][o] - pts[i - 1][o]) * t;
    }
  }
  return null;
}

function drawUtmGrid(ctx, map, ox, oy, w, h, interval, k) {
  const c = map.getCenter();
  const zone = utmZoneFor(c.lat, c.lng);
  const hemi = c.lat >= 0 ? "N" : "S";
  const corners = [
    [0, 0],
    [w, 0],
    [0, h],
    [w, h],
  ].map(([x, y]) => {
    const ll = map.containerPointToLatLng([x, y]);
    return toUtm(ll.lat, ll.lng, zone);
  });
  const minE = Math.floor(Math.min(...corners.map((u) => u.easting)) / interval) * interval - interval;
  const maxE = Math.ceil(Math.max(...corners.map((u) => u.easting)) / interval) * interval + interval;
  const minN = Math.floor(Math.min(...corners.map((u) => u.northing)) / interval) * interval - interval;
  const maxN = Math.ceil(Math.max(...corners.map((u) => u.northing)) / interval) * interval + interval;
  if ((maxE - minE) / interval > 300 || (maxN - minN) / interval > 300) return null;
  const P = (e, n) => {
    const g = fromUtm(zone, hemi, e, n);
    const p = map.latLngToContainerPoint([g.lat, g.lon]);
    return { x: p.x, y: p.y };
  };
  const S = 30;
  const eLines = [];
  const nLines = [];
  for (let e = minE; e <= maxE; e += interval) {
    const pts = [];
    for (let i = 0; i <= S; i++) pts.push(P(e, minN + ((maxN - minN) * i) / S));
    eLines.push({ v: e, pts });
  }
  for (let n = minN; n <= maxN; n += interval) {
    const pts = [];
    for (let i = 0; i <= S; i++) pts.push(P(minE + ((maxE - minE) * i) / S, n));
    nLines.push({ v: n, pts });
  }
  // Çizgiler (beyaz hale + siyah)
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, w, h);
  ctx.clip();
  ctx.translate(ox, oy);
  for (const [color, width] of [
    ["rgba(255,255,255,0.75)", k * 0.55],
    ["rgba(0,0,0,0.9)", k * 0.2],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (const l of [...eLines, ...nLines]) {
      ctx.beginPath();
      l.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    }
  }
  ctx.restore();
  // Kenar çentikleri + numaralar
  const band = GRID_BAND_MM * k;
  const tick = k * 1.6;
  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = k * 0.25;
  const minGap = k * 6;
  let lastTop = -1e9;
  for (const l of eLines) {
    const xt = crossAt(l.pts, "y", 0);
    const xb = crossAt(l.pts, "y", h);
    const parts = gridLabelParts(l.v, interval);
    if (xt != null && xt >= 0 && xt <= w) {
      ctx.beginPath();
      ctx.moveTo(ox + xt, oy);
      ctx.lineTo(ox + xt, oy - tick);
      ctx.stroke();
      if (xt - lastTop >= minGap) {
        drawGridLabel(ctx, parts, ox + xt, oy - band * 0.55, k);
        lastTop = xt;
      }
    }
    if (xb != null && xb >= 0 && xb <= w) {
      ctx.beginPath();
      ctx.moveTo(ox + xb, oy + h);
      ctx.lineTo(ox + xb, oy + h + tick);
      ctx.stroke();
      drawGridLabel(ctx, parts, ox + xb, oy + h + band * 0.55, k);
    }
  }
  for (const l of nLines) {
    const yl = crossAt(l.pts, "x", 0);
    const yr = crossAt(l.pts, "x", w);
    const parts = gridLabelParts(l.v, interval);
    if (yl != null && yl >= 0 && yl <= h) {
      ctx.beginPath();
      ctx.moveTo(ox, oy + yl);
      ctx.lineTo(ox - tick, oy + yl);
      ctx.stroke();
      drawGridLabel(ctx, parts, ox - band * 0.55, oy + yl, k, -Math.PI / 2);
    }
    if (yr != null && yr >= 0 && yr <= h) {
      ctx.beginPath();
      ctx.moveTo(ox + w, oy + yr);
      ctx.lineTo(ox + w + tick, oy + yr);
      ctx.stroke();
      drawGridLabel(ctx, parts, ox + w + band * 0.55, oy + yr, k, Math.PI / 2);
    }
  }
  ctx.restore();
  return { zone: `${zone}${hemi}`, interval };
}

/** Kenar bilgisi: ölçek yazısı, ölçek çubuğu, kuzey oku, çerçeve */
function drawPrintInfo(ctx, W, H, dpi, info) {
  const k = dpi / 25.4; // mm → piksel
  const mm = (v) => v * k;
  // Çerçeve
  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = mm(0.5);
  ctx.strokeRect(mm(0.25), mm(0.25), W - mm(0.5), H - mm(0.5));
  ctx.restore();

  // Kuzey oku (sağ üst)
  ctx.save();
  const nx = W - mm(12);
  const ny = mm(14);
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.beginPath();
  ctx.arc(nx, ny, mm(8.5), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#111";
  ctx.beginPath();
  ctx.moveTo(nx, ny - mm(5));
  ctx.lineTo(nx + mm(2.6), ny + mm(3.2));
  ctx.lineTo(nx, ny + mm(1.6));
  ctx.lineTo(nx - mm(2.6), ny + mm(3.2));
  ctx.closePath();
  ctx.fill();
  ctx.font = `800 ${mm(2.6)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText("K", nx, ny - mm(5.2));
  ctx.restore();

  // Bilgi kutusu + ölçek çubuğu (sol alt)
  const mpp = info.scale * 0.0254 / dpi; // metre / piksel
  const barM = niceLen(mm(50) * mpp);
  const barPx = barM / mpp;
  const lines = [
    { t: `Ölçek ${fmtScale(info.scale)}`, b: true, s: 3.6 },
    { t: `1 cm = ${fmtM(info.scale / 100)}`, s: 2.8 },
    { t: `Merkez ${info.mgrs}`, s: 2.6 },
    ...(info.gridText ? [{ t: info.gridText, s: 2.4 }, { t: "Kenar: üst/alt Doğu (E) · sol/sağ Kuzey (N) · kalın = km (MGRS)", s: 2.2 }] : []),
  ];
  ctx.save();
  let tw = barPx;
  for (const l of lines) {
    ctx.font = `${l.b ? 800 : 600} ${mm(l.s)}px system-ui, sans-serif`;
    tw = Math.max(tw, ctx.measureText(l.t).width);
  }
  const pad = mm(2.5);
  const lineH = (s) => mm(s * 1.35);
  const textH = lines.reduce((a, l) => a + lineH(l.s), 0);
  const boxW = tw + pad * 2;
  const boxH = textH + mm(9) + pad * 2;
  const bx = mm(4);
  const by = H - mm(4) - boxH;
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = mm(0.25);
  ctx.strokeRect(bx, by, boxW, boxH);
  ctx.fillStyle = "#000";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  let y = by + pad;
  for (const l of lines) {
    ctx.font = `${l.b ? 800 : 600} ${mm(l.s)}px system-ui, sans-serif`;
    ctx.fillText(l.t, bx + pad, y);
    y += lineH(l.s);
  }
  // Ölçek çubuğu: 4 dilim siyah/beyaz
  const sx = bx + pad;
  const sy = y + mm(2.2);
  const sh = mm(1.6);
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? "#fff" : "#000";
    ctx.fillRect(sx + (barPx / 4) * i, sy, barPx / 4, sh);
  }
  ctx.strokeStyle = "#000";
  ctx.lineWidth = mm(0.2);
  ctx.strokeRect(sx, sy, barPx, sh);
  ctx.fillStyle = "#000";
  ctx.font = `600 ${mm(2.3)}px system-ui, sans-serif`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText("0", sx, sy + sh + mm(0.6));
  ctx.textAlign = "center";
  ctx.fillText(fmtM(barM / 2), sx + barPx / 2, sy + sh + mm(0.6));
  ctx.textAlign = "right";
  ctx.fillText(fmtM(barM), sx + barPx, sy + sh + mm(0.6));
  ctx.restore();
}

/**
 * Haritayı ölçekli çizer.
 * opts: { scale, paper, orient, dpi, center:{lat,lon}, info:{mgrs,date,grid}|null, onStatus }
 * Dönüş: { canvas, dpi, widthMm, heightMm }
 */
export async function renderScaledMap(map, opts) {
  const { scale, paper, orient, center } = opts;
  const area = printArea(paper, orient);
  let dpi = opts.dpi || 200;
  const maxZoom = map.getMaxZoom ? map.getMaxZoom() : 19;
  // Karo ayrıntısı bitince dpi artırmak anlamsız: zoom en çok maxZoom
  const zAt = (d) => scaleToZoom(scale, center.lat, d);
  if (zAt(dpi) > maxZoom) dpi = Math.max(72, Math.floor((scale * 0.0254) / mppAt(maxZoom, center.lat)));
  const bandMm = opts.grid ? GRID_BAND_MM : 0;
  let W = Math.round((area.w / 25.4) * dpi);
  let H = Math.round((area.h / 25.4) * dpi);
  if (W * H > MAX_PIXELS) {
    const f = Math.sqrt(MAX_PIXELS / (W * H));
    dpi = Math.floor(dpi * f);
    W = Math.round((area.w / 25.4) * dpi);
    H = Math.round((area.h / 25.4) * dpi);
  }
  const zoom = zAt(dpi);
  const kpx = dpi / 25.4;
  const B = Math.round(bandMm * kpx);
  const Wi = W - 2 * B;
  const Hi = H - 2 * B;
  if (zoom < (map.getMinZoom?.() ?? 0)) throw new Error("Ölçek çok küçük");

  const el = map.getContainer();
  const saved = {
    css: el.style.cssText,
    center: map.getCenter(),
    zoom: map.getZoom(),
    bearing: typeof map.getBearing === "function" ? map.getBearing() || 0 : 0,
    snap: map.options.zoomSnap,
  };
  let restoreImagery = null;
  try {
    opts.onStatus?.("Harita hazırlanıyor…");
    if (saved.bearing && typeof map.setBearing === "function") map.setBearing(0);
    el.style.cssText = `${saved.css};position:fixed;left:0;top:0;width:${Wi}px;height:${Hi}px;z-index:-5;`;
    map.options.zoomSnap = 0;
    map.invalidateSize({ pan: false, animate: false });
    map.setView([center.lat, center.lon], zoom, { animate: false });
    await frames(3);
    opts.onStatus?.("Karolar yükleniyor…");
    await waitTiles(map);
    restoreImagery = await ensureImageryDetail(map, opts.onStatus);
    await frames(2);
    opts.onStatus?.("Çiziliyor…");
    const inner = await snapshot2d(map, { scale: 1, hud: {} });
    let canvas = inner;
    let gridInfo = null;
    if (opts.grid) {
      canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(inner, B, B);
      const interval = opts.grid.interval || autoGridInterval(scale);
      gridInfo = drawUtmGrid(ctx, map, B, B, Wi, Hi, interval, kpx);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = kpx * 0.2;
      ctx.strokeRect(kpx * 0.1, kpx * 0.1, W - kpx * 0.2, H - kpx * 0.2);
    }
    if (opts.info) {
      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.translate(B, B);
      drawPrintInfo(ctx, Wi, Hi, dpi, {
        ...opts.info,
        scale,
        gridText: gridInfo
          ? `Izgara UTM ${opts.info.zoneLabel || gridInfo.zone} ·${fmtM(gridInfo.interval)}${opts.info.square ? " · MGRS kare " + opts.info.square : ""}`
          : "",
        paperLabel: `${paper} ${orient === "landscape" ? "yatay" : "dikey"}`,
      });
      ctx.restore();
    }
    return { canvas, dpi, widthMm: area.w, heightMm: area.h, paperW: area.paperW, paperH: area.paperH };
  } finally {
    restoreImagery?.();
    el.style.cssText = saved.css;
    map.invalidateSize({ pan: false, animate: false });
    map.setView(saved.center, saved.zoom, { animate: false });
    map.options.zoomSnap = saved.snap;
    if (saved.bearing && typeof map.setBearing === "function") map.setBearing(saved.bearing);
  }
}

/* —— PNG'ye DPI (pHYs) yaz —— */
let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function canvasToPngDpi(canvas, dpi) {
  const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG oluşturulamadı"))), "image/png"));
  const src = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm);
  dv.setUint32(12, ppm);
  chunk[16] = 1; // metre
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const at = 33; // imza (8) + IHDR (25)
  const out = new Uint8Array(src.length + chunk.length);
  out.set(src.subarray(0, at), 0);
  out.set(chunk, at);
  out.set(src.subarray(at), at + chunk.length);
  return new Blob([out], { type: "image/png" });
}

/** Yazdırma penceresi: görüntü kâğıtta mm cinsinden birebir boyutta */
export function openPrintWindow(url, out, title) {
  const w = window.open("", "_blank");
  if (!w) return false;
  const size = `${out.paperW}mm ${out.paperH}mm`;
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<style>@page{size:${size};margin:${PRINT_MARGIN_MM}mm}html,body{margin:0;padding:0;background:#fff}
img{display:block;width:${out.widthMm}mm;height:${out.heightMm}mm}
.tip{font:13px system-ui,sans-serif;padding:10px;color:#333}@media print{.tip{display:none}}</style></head>
<body><div class="tip">Yazdırırken ölçek “%100 / Gerçek boyut” olmalı (sayfaya sığdır KAPALI).</div>
<img src="${url}" alt="harita" onload="setTimeout(function(){window.print()},300)"></body></html>`);
  w.document.close();
  return true;
}
