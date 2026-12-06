/**
 * Ölçekli harita çıktısı (1:N) — kâğıt boyutu ve çözünürlüğe göre haritayı
 * birebir ölçekte çizer; PNG'ye DPI bilgisi yazar, yazdırırken gerçek ölçü korunur.
 */
import { snapshot2d } from "./snapshot.js";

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

/** Çıktının araziyi kapladığı alan (metre) */
export function groundExtent(scale, paper, orient) {
  const a = printArea(paper, orient);
  return { w: (a.w / 1000) * scale, h: (a.h / 1000) * scale };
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
    { t: `${info.paperLabel} · ${dpi} dpi · ${info.date}${info.grid ? " · ızgara " + info.grid : ""}`, s: 2.4 },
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
  let W = Math.round((area.w / 25.4) * dpi);
  let H = Math.round((area.h / 25.4) * dpi);
  if (W * H > MAX_PIXELS) {
    const f = Math.sqrt(MAX_PIXELS / (W * H));
    dpi = Math.floor(dpi * f);
    W = Math.round((area.w / 25.4) * dpi);
    H = Math.round((area.h / 25.4) * dpi);
  }
  const zoom = zAt(dpi);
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
    el.style.cssText = `${saved.css};position:fixed;left:0;top:0;width:${W}px;height:${H}px;z-index:-5;`;
    map.options.zoomSnap = 0;
    map.invalidateSize({ pan: false, animate: false });
    map.setView([center.lat, center.lon], zoom, { animate: false });
    await frames(3);
    opts.onStatus?.("Karolar yükleniyor…");
    await waitTiles(map);
    restoreImagery = await ensureImageryDetail(map, opts.onStatus);
    await frames(2);
    opts.onStatus?.("Çiziliyor…");
    const canvas = await snapshot2d(map, { scale: 1, hud: {} });
    if (opts.info) {
      const ctx = canvas.getContext("2d");
      drawPrintInfo(ctx, canvas.width, canvas.height, dpi, {
        ...opts.info,
        scale,
        paperLabel: `${paper} ${orient === "landscape" ? "yatay" : "dikey"}`,
      });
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
