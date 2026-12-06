/**
 * Arazi yükseklik okuyucu — Mapterhorn "terrarium" karolarından (512 px, webp)
 * yükseklik = R*256 + G + B/256 - 32768. Karolar bellekte önbelleklenir; API kotası yok.
 */
const DEM_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
const TILE = 512;
const cache = new Map(); // key -> Promise<Float32Array|null>
const MAX_TILES = 48;

function lonLatToTile(lat, lon, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

async function decodeTile(z, x, y) {
  const url = DEM_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  const res = await fetch(url, { mode: "cors" });
  if (!res.ok) throw new Error("DEM " + res.status);
  const bmp = await createImageBitmap(await res.blob());
  const w = bmp.width;
  const h = bmp.height;
  const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
  out.size = w;
  return out;
}

function getTile(z, x, y) {
  const n = 2 ** z;
  x = ((x % n) + n) % n;
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) {
    const p = cache.get(key);
    cache.delete(key);
    cache.set(key, p);
    return p;
  }
  const p = decodeTile(z, x, y).catch(() => null);
  cache.set(key, p);
  if (cache.size > MAX_TILES) cache.delete(cache.keys().next().value);
  return p;
}

/**
 * Noktaların yüksekliklerini döndürür (çift doğrusal enterpolasyon).
 * Bir karo alınamazsa null döner.
 */
export async function demElevations(pts, z = 12) {
  const locs = pts.map((p) => {
    const t = lonLatToTile(p.lat, p.lon, z);
    return { tx: Math.floor(t.x), ty: Math.floor(t.y), fx: t.x - Math.floor(t.x), fy: t.y - Math.floor(t.y) };
  });
  const need = new Map();
  for (const l of locs) {
    const k = `${l.tx}/${l.ty}`;
    if (!need.has(k)) need.set(k, getTile(z, l.tx, l.ty));
  }
  const tiles = new Map();
  for (const [k, p] of need) {
    const t = await p;
    if (!t) return null;
    tiles.set(k, t);
  }
  return locs.map((l) => {
    const t = tiles.get(`${l.tx}/${l.ty}`);
    const size = t.size || TILE;
    const px = Math.min(size - 1.001, Math.max(0, l.fx * size - 0.5));
    const py = Math.min(size - 1.001, Math.max(0, l.fy * size - 0.5));
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const dx = px - x0;
    const dy = py - y0;
    const i = y0 * size + x0;
    const a = t[i];
    const b = t[i + 1];
    const c = t[i + size];
    const d = t[i + size + 1];
    return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy;
  });
}

/** Alan genişliğine göre uygun zoom: kısa mesafe → daha ayrıntılı karo */
export function demZoomFor(spanM) {
  if (spanM < 4000) return 14;
  if (spanM < 12000) return 13;
  return 12;
}
