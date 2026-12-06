/**
 * Harita fotoğrafı — ekranda görünen her şeyi (karolar, şekiller, etiketler, GPS,
 * artı işareti, kuzey oku, ölçek, rüzgar, bilgi kutusu) tek bir canvas'a çizer.
 * html2canvas'a bağlı değildir; döndürülmüş 2D harita ve 3D görünüm de desteklenir.
 */
import { destination, distanceM } from "./geo.js";

const BG = "#0f1419";

function nextFrame() {
  // Sayfa arka plandayken rAF durur: zaman aşımıyla devam et
  return Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    new Promise((r) => setTimeout(r, 250)),
  ]);
}

/* —— 2D (Leaflet) —— */

function drawTiles(ctx, map) {
  const zoom = map.getZoom();
  const grids = [];
  map.eachLayer((l) => {
    if (l instanceof L.GridLayer && l._tiles) grids.push(l);
  });
  grids.sort((a, b) => (a.options.zIndex || 0) - (b.options.zIndex || 0));
  for (const layer of grids) {
    const ts = layer.getTileSize();
    const opacity = layer.options.opacity ?? 1;
    const tiles = Object.values(layer._tiles).filter(
      (t) => t.el && t.el.complete && t.el.naturalWidth > 0 && t.loaded
    );
    // Önce eski zoom seviyesindeki karolar, sonra güncel olanlar
    tiles.sort((a, b) => Math.abs(b.coords.z - zoom) - Math.abs(a.coords.z - zoom));
    for (const t of tiles) {
      const { x, y, z } = t.coords;
      const nw = L.point(x * ts.x, y * ts.y);
      const p0 = map.latLngToContainerPoint(map.unproject(nw, z));
      const p1 = map.latLngToContainerPoint(map.unproject(nw.add([ts.x, 0]), z));
      const p2 = map.latLngToContainerPoint(map.unproject(nw.add([0, ts.y]), z));
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.transform(
        (p1.x - p0.x) / ts.x,
        (p1.y - p0.y) / ts.x,
        (p2.x - p0.x) / ts.y,
        (p2.y - p0.y) / ts.y,
        p0.x,
        p0.y
      );
      try {
        // Yarım piksel taşırma: karo aralarında ince çizgi kalmasın
        ctx.drawImage(t.el, -0.5, -0.5, ts.x + 1, ts.y + 1);
      } catch (_) {}
      ctx.restore();
    }
  }
}

function ringsOf(latlngs) {
  if (!Array.isArray(latlngs) || !latlngs.length) return [];
  if (!Array.isArray(latlngs[0])) return [latlngs];
  return latlngs.flatMap((x) => ringsOf(x));
}

function applyStroke(ctx, o) {
  ctx.strokeStyle = o.color || "#3388ff";
  ctx.lineWidth = o.weight ?? 3;
  ctx.globalAlpha = o.opacity ?? 1;
  ctx.lineCap = o.lineCap || "round";
  ctx.lineJoin = o.lineJoin || "round";
  const dash = o.dashArray
    ? String(o.dashArray)
        .split(/[\s,]+/)
        .map(Number)
        .filter((n) => Number.isFinite(n))
    : [];
  ctx.setLineDash(dash);
}

function drawPaths(ctx, map) {
  const paths = [];
  map.eachLayer((l) => {
    if (l instanceof L.Path && l._map) paths.push(l);
  });
  paths.sort((a, b) => L.stamp(a) - L.stamp(b));
  for (const l of paths) {
    const o = l.options;
    ctx.save();
    ctx.beginPath();
    let closed = false;
    if (l instanceof L.Circle) {
      const c = l.getLatLng();
      const r = l.getRadius();
      for (let i = 0; i <= 96; i++) {
        const d = destination(c.lat, c.lng, (i / 96) * 6400, r);
        const p = map.latLngToContainerPoint([d.lat, d.lon]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      closed = true;
    } else if (l instanceof L.CircleMarker) {
      const p = map.latLngToContainerPoint(l.getLatLng());
      ctx.arc(p.x, p.y, l.getRadius(), 0, Math.PI * 2);
      closed = true;
    } else if (typeof l.getLatLngs === "function") {
      closed = l instanceof L.Polygon;
      for (const ring of ringsOf(l.getLatLngs())) {
        ring.forEach((ll, i) => {
          const p = map.latLngToContainerPoint(ll);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        if (closed) ctx.closePath();
      }
    } else {
      ctx.restore();
      continue;
    }
    if (closed) ctx.closePath();
    if (o.fill) {
      ctx.fillStyle = o.fillColor || o.color || "#3388ff";
      ctx.globalAlpha = o.fillOpacity ?? 0.2;
      ctx.fill("evenodd");
    }
    if (o.stroke !== false) {
      applyStroke(ctx, o);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/* —— Ekrandaki yazılar: tarayıcının yerleşimini birebir kopyala —— */

function drawTextNodes(ctx, root, origin) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent) continue;
    const cs = getComputedStyle(parent);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const text = node.textContent;
    const re = /\S+/g;
    let m;
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.lineJoin = "round";
    while ((m = re.exec(text))) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const r = range.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const x = r.left - origin.left;
      const y = r.top - origin.top + r.height / 2;
      // Yazıyı genişliğine oturt (font farklarına karşı)
      const w = ctx.measureText(m[0]).width || r.width;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r.width / w, 1);
      ctx.strokeStyle = "rgba(0,0,0,0.9)";
      ctx.lineWidth = 3.2;
      ctx.strokeText(m[0], 0, 0);
      ctx.fillStyle = cs.color;
      ctx.fillText(m[0], 0, 0);
      ctx.restore();
    }
  }
}

function drawDomLabels(ctx, container, origin) {
  const vw = origin.width;
  const vh = origin.height;
  for (const el of container.querySelectorAll(".map-label")) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    if (r.right < origin.left || r.left > origin.left + vw || r.bottom < origin.top || r.top > origin.top + vh) continue;
    drawTextNodes(ctx, el, origin);
  }
}

/* —— HUD: artı, kuzey, ölçek, rüzgar, bilgi kutusu —— */

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCrosshair(ctx, w, h) {
  const cx = w / 2;
  const cy = h / 2;
  ctx.save();
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx - 14, cy);
  ctx.lineTo(cx + 14, cy);
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy + 14);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#e8b84a";
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawNorth(ctx, w, bearing) {
  const cx = w - 34;
  const cy = 34;
  ctx.save();
  ctx.fillStyle = "rgba(26,35,50,0.88)";
  ctx.strokeStyle = "#2e3d52";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.translate(cx, cy);
  ctx.rotate((-bearing * Math.PI) / 180);
  ctx.fillStyle = "#d64545";
  ctx.beginPath();
  ctx.moveTo(0, -16);
  ctx.lineTo(6, 2);
  ctx.lineTo(-6, 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e8eef4";
  ctx.beginPath();
  ctx.moveTo(0, 16);
  ctx.lineTo(6, 2);
  ctx.lineTo(-6, 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e8b84a";
  ctx.font = "800 10px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("K", 0, -8 + 0);
  ctx.restore();
}

function niceLen(maxM) {
  const p = Math.pow(10, Math.floor(Math.log10(maxM)));
  for (const k of [5, 2, 1]) if (k * p <= maxM) return k * p;
  return p;
}

function drawScale(ctx, w, h, metersPerPx) {
  if (!metersPerPx || !Number.isFinite(metersPerPx)) return;
  const len = niceLen(metersPerPx * 130);
  const px = len / metersPerPx;
  const x1 = w - 16;
  const x0 = x1 - px;
  const y = h - 18;
  const label = len >= 1000 ? `${len / 1000} km` : `${len} m`;
  ctx.save();
  ctx.fillStyle = "rgba(15,20,25,0.72)";
  roundedRect(ctx, x0 - 8, y - 22, px + 16, 30, 6);
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x0, y - 6);
  ctx.lineTo(x0, y);
  ctx.lineTo(x1, y);
  ctx.lineTo(x1, y - 6);
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = "700 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(label, (x0 + x1) / 2, y - 6);
  ctx.restore();
}

function drawWind(ctx, x, y, wind, bearing) {
  // Ok rüzgarın ESTİĞİ yöne bakar (geldiği yön + 180)
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(((wind.dir + 180 - bearing) * Math.PI) / 180);
  ctx.strokeStyle = "#7fd0ff";
  ctx.fillStyle = "#7fd0ff";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(0, 9);
  ctx.lineTo(0, -6);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.lineTo(5, -3);
  ctx.lineTo(-5, -3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawInfoBox(ctx, lines, wind, bearing) {
  const pad = 8;
  const lh = 15;
  ctx.save();
  ctx.font = "700 11px system-ui, sans-serif";
  const textW = Math.max(...lines.map((l) => ctx.measureText(l.text).width));
  const boxW = textW + pad * 2 + (wind ? 22 : 0);
  const boxH = lines.length * lh + pad * 2 - 2;
  ctx.fillStyle = "rgba(15,20,25,0.78)";
  roundedRect(ctx, 10, 10, boxW, boxH, 8);
  ctx.fill();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  lines.forEach((l, i) => {
    ctx.fillStyle = l.color || "#e8eef4";
    ctx.font = `${l.bold ? 800 : 600} 11px system-ui, sans-serif`;
    ctx.fillText(l.text, 10 + pad + (wind && l.wind ? 20 : 0), 10 + pad + i * lh);
  });
  if (wind) {
    const wi = lines.findIndex((l) => l.wind);
    if (wi >= 0) drawWind(ctx, 10 + pad + 7, 10 + pad + wi * lh + 6, wind, bearing);
  }
  ctx.restore();
}

/**
 * Ortak HUD
 * hud: { lines:[{text,color,bold,wind}], wind:{dir}, bearing, metersPerPx, crosshair }
 */
function drawHud(ctx, w, h, hud) {
  // Ölçek / kuzey / artı sadece istenirse (Katmanlar → Fotoğrafa ölçek ve kuzey)
  if (hud.mapInfo) {
    drawCrosshair(ctx, w, h);
    drawNorth(ctx, w, hud.bearing || 0);
    drawScale(ctx, w, h, hud.metersPerPx);
  }
  if (hud.showInfo && hud.lines?.length) drawInfoBox(ctx, hud.lines, hud.wind, hud.bearing || 0);
}

function metersPerPx2d(map) {
  const s = map.getSize();
  const a = map.containerPointToLatLng([s.x / 2 - 50, s.y / 2]);
  const b = map.containerPointToLatLng([s.x / 2 + 50, s.y / 2]);
  return distanceM(a.lat, a.lng, b.lat, b.lng) / 100;
}

export async function snapshot2d(map, { scale = 3, hud = {} } = {}) {
  await nextFrame();
  const size = map.getSize();
  const container = map.getContainer();
  const origin = container.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(size.x * scale);
  canvas.height = Math.round(size.y * scale);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, size.x, size.y);
  drawTiles(ctx, map);
  drawPaths(ctx, map);
  drawDomLabels(ctx, container, origin);
  const bearing = typeof map.getBearing === "function" ? map.getBearing() || 0 : 0;
  drawHud(ctx, size.x, size.y, { ...hud, bearing, metersPerPx: metersPerPx2d(map) });
  return canvas;
}

/* —— 3D (MapLibre) —— */

function grab3dFrame(map3d) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const src = map3d.getCanvas();
      const copy = document.createElement("canvas");
      copy.width = src.width;
      copy.height = src.height;
      copy.getContext("2d").drawImage(src, 0, 0);
      resolve(copy);
    };
    // 'render' olayının içinde çizim tamponu henüz silinmemiştir
    map3d.once("render", finish);
    map3d.triggerRepaint();
    setTimeout(finish, 1500);
  });
}

function waitIdle(map3d, ms = 4000) {
  return new Promise((resolve) => {
    if (map3d.loaded() && map3d.areTilesLoaded?.()) return resolve();
    const t = setTimeout(resolve, ms);
    map3d.once("idle", () => {
      clearTimeout(t);
      resolve();
    });
    map3d.triggerRepaint();
  });
}

function metersPerPx3d(map3d) {
  const c = map3d.getCanvas();
  const w = c.clientWidth;
  const h = c.clientHeight;
  try {
    const a = map3d.unproject([w / 2 - 50, h / 2]);
    const b = map3d.unproject([w / 2 + 50, h / 2]);
    return distanceM(a.lat, a.lng, b.lat, b.lng) / 100;
  } catch (_) {
    return null;
  }
}

export async function snapshot3d(map3d, { scale = 3, hud = {} } = {}) {
  await waitIdle(map3d);
  const frame = await grab3dFrame(map3d);
  const container = map3d.getContainer();
  const origin = container.getBoundingClientRect();
  const cssW = container.clientWidth;
  const cssH = container.clientHeight;
  const s = Math.max(scale, frame.width / cssW);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(cssW * s);
  canvas.height = Math.round(cssH * s);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
  ctx.scale(s, s);
  drawDomLabels(ctx, container, origin);
  drawHud(ctx, cssW, cssH, {
    ...hud,
    bearing: map3d.getBearing() || 0,
    metersPerPx: metersPerPx3d(map3d),
  });
  return canvas;
}
