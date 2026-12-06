/** GPX / KML / GeoJSON dışa ve içe aktarım */
import { destination, pathLength, polygonArea, fmtDist, fmtArea } from "./geo.js";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function circleRing(center, radius, steps = 72) {
  const pts = [];
  for (let i = 0; i <= steps; i++) pts.push(destination(center.lat, center.lon, (i / steps) * 6400, radius));
  return pts;
}

function closeRing(pts) {
  if (!pts?.length) return [];
  const a = pts[0];
  const b = pts[pts.length - 1];
  return a.lat === b.lat && a.lon === b.lon ? pts : [...pts, a];
}

/** Durumdaki her şeyi { points, lines:[{name,pts}], polys:[{name,pts}] } olarak düzleştir */
export function flattenState(state) {
  const points = (state.points || []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, desc: p.mgrs || "" }));
  const lines = [];
  const polys = [];
  for (const sh of state.shapes || []) {
    const name = sh.name || sh.type;
    if (sh.type === "circle" && sh.center && sh.radius) {
      polys.push({ name, pts: circleRing(sh.center, sh.radius), color: sh.color, desc: sh.summary });
    } else if (sh.type === "area" || sh.type === "parsel") {
      if (sh.pts?.length >= 3) polys.push({ name, pts: sh.pts, color: sh.color, desc: sh.summary });
    } else if (sh.type === "arc" && sh.center && sh.pts?.length) {
      polys.push({ name, pts: [sh.center, ...sh.pts, sh.center], color: sh.color, desc: sh.summary });
    } else if (sh.pts?.length >= 2) {
      lines.push({ name, pts: sh.pts, color: sh.color, desc: sh.summary, times: sh.times, alts: sh.alts });
    }
  }
  for (const d of state.drawings || []) {
    const strokes = d.strokes?.length ? d.strokes : d.pts ? [d.pts] : [];
    strokes.forEach((s, i) => {
      if (s?.length >= 2) lines.push({ name: strokes.length > 1 ? `${d.name || "Çizim"} ${i + 1}` : d.name || "Çizim", pts: s, color: "#e8b84a" });
    });
  }
  return { points, lines, polys };
}

export function toGpx(state) {
  const { points, lines, polys } = flattenState(state);
  const out = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="MKSI Harita" xmlns="http://www.topografix.com/GPX/1/1">`,
  ];
  for (const p of points) {
    out.push(`  <wpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"><name>${esc(p.name)}</name>${p.desc ? `<desc>${esc(p.desc)}</desc>` : ""}</wpt>`);
  }
  const trk = (l, closed) => {
    const pts = closed ? closeRing(l.pts) : l.pts;
    out.push(`  <trk><name>${esc(l.name)}</name>${l.desc ? `<desc>${esc(l.desc)}</desc>` : ""}<trkseg>`);
    pts.forEach((p, i) => {
      const ele = l.alts?.[i] != null ? `<ele>${Number(l.alts[i]).toFixed(1)}</ele>` : "";
      const time = l.times?.[i] ? `<time>${new Date(l.times[i]).toISOString()}</time>` : "";
      out.push(`    <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${ele}${time}</trkpt>`);
    });
    out.push(`  </trkseg></trk>`);
  };
  lines.forEach((l) => trk(l, false));
  polys.forEach((l) => trk(l, true));
  out.push(`</gpx>`);
  return out.join("\n");
}

function kmlColor(hex, alpha = "ff") {
  const h = String(hex || "#e8b84a").replace("#", "");
  if (h.length !== 6) return `${alpha}4ab8e8`;
  return `${alpha}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`;
}

export function toKml(state) {
  const { points, lines, polys } = flattenState(state);
  const coords = (pts) => pts.map((p) => `${p.lon.toFixed(7)},${p.lat.toFixed(7)},0`).join(" ");
  const out = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>MKSI</name>`,
  ];
  for (const p of points) {
    out.push(`<Placemark><name>${esc(p.name)}</name>${p.desc ? `<description>${esc(p.desc)}</description>` : ""}<Point><coordinates>${p.lon.toFixed(7)},${p.lat.toFixed(7)},0</coordinates></Point></Placemark>`);
  }
  for (const l of lines) {
    out.push(`<Placemark><name>${esc(l.name)}</name><Style><LineStyle><color>${kmlColor(l.color)}</color><width>3</width></LineStyle></Style><LineString><tessellate>1</tessellate><coordinates>${coords(l.pts)}</coordinates></LineString></Placemark>`);
  }
  for (const l of polys) {
    out.push(`<Placemark><name>${esc(l.name)}</name><Style><LineStyle><color>${kmlColor(l.color)}</color><width>2</width></LineStyle><PolyStyle><color>${kmlColor(l.color, "55")}</color></PolyStyle></Style><Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(closeRing(l.pts))}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`);
  }
  out.push(`</Document></kml>`);
  return out.join("\n");
}

function uid() {
  return crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function lineShape(name, pts, extra = {}) {
  const dist = pathLength(pts);
  return {
    id: uid(),
    type: "track",
    name: name || "Hat",
    pts,
    dist,
    color: "#e85d4a",
    summary: fmtDist(dist),
    savedAt: new Date().toISOString(),
    ...extra,
  };
}

function areaShape(name, pts) {
  const ring = pts.slice();
  const a = ring[0];
  const b = ring[ring.length - 1];
  if (ring.length > 3 && a.lat === b.lat && a.lon === b.lon) ring.pop();
  const area = polygonArea(ring);
  return {
    id: uid(),
    type: "area",
    name: name || "Alan",
    pts: ring,
    area,
    color: "#4a9fd4",
    summary: fmtArea(area),
    savedAt: new Date().toISOString(),
  };
}

function parseKmlCoords(text) {
  return String(text || "")
    .trim()
    .split(/\s+/)
    .map((t) => t.split(",").map(Number))
    .filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]))
    .map(([lon, lat]) => ({ lat, lon }));
}

function childText(el, tag) {
  const c = [...el.children].find((x) => x.localName === tag);
  return c ? c.textContent.trim() : "";
}

/** GPX / KML / GeoJSON metnini { points, shapes } olarak çöz. Tanınmazsa null. */
export function parseGeoText(text) {
  const raw = String(text || "").trim();
  const points = [];
  const shapes = [];
  if (raw.startsWith("<")) {
    const doc = new DOMParser().parseFromString(raw, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("XML okunamadı");
    const root = doc.documentElement.localName;
    if (root === "gpx") {
      for (const w of doc.getElementsByTagNameNS("*", "wpt")) {
        points.push({ id: uid(), name: childText(w, "name") || "Nokta", lat: +w.getAttribute("lat"), lon: +w.getAttribute("lon"), createdAt: new Date().toISOString() });
      }
      for (const t of doc.getElementsByTagNameNS("*", "trk")) {
        const name = childText(t, "name") || "İz";
        for (const seg of t.getElementsByTagNameNS("*", "trkseg")) {
          const pts = [];
          const alts = [];
          const times = [];
          for (const p of seg.getElementsByTagNameNS("*", "trkpt")) {
            pts.push({ lat: +p.getAttribute("lat"), lon: +p.getAttribute("lon") });
            const ele = childText(p, "ele");
            alts.push(ele ? Number(ele) : null);
            const tm = childText(p, "time");
            times.push(tm ? Date.parse(tm) : null);
          }
          if (pts.length >= 2) {
            const extra = {};
            if (alts.some((x) => x != null)) extra.alts = alts;
            if (times.some((x) => x != null)) extra.times = times;
            shapes.push(lineShape(name, pts, extra));
          }
        }
      }
      for (const r of doc.getElementsByTagNameNS("*", "rte")) {
        const pts = [...r.getElementsByTagNameNS("*", "rtept")].map((p) => ({ lat: +p.getAttribute("lat"), lon: +p.getAttribute("lon") }));
        if (pts.length >= 2) shapes.push(lineShape(childText(r, "name") || "Rota", pts));
      }
      return { points, shapes };
    }
    if (root === "kml") {
      for (const pm of doc.getElementsByTagNameNS("*", "Placemark")) {
        const name = childText(pm, "name");
        for (const pt of pm.getElementsByTagNameNS("*", "Point")) {
          const c = parseKmlCoords(pt.getElementsByTagNameNS("*", "coordinates")[0]?.textContent)[0];
          if (c) points.push({ id: uid(), name: name || "Nokta", lat: c.lat, lon: c.lon, createdAt: new Date().toISOString() });
        }
        for (const ls of pm.getElementsByTagNameNS("*", "LineString")) {
          const pts = parseKmlCoords(ls.getElementsByTagNameNS("*", "coordinates")[0]?.textContent);
          if (pts.length >= 2) shapes.push(lineShape(name || "Hat", pts));
        }
        for (const pg of pm.getElementsByTagNameNS("*", "Polygon")) {
          const outer = pg.getElementsByTagNameNS("*", "outerBoundaryIs")[0] || pg;
          const pts = parseKmlCoords(outer.getElementsByTagNameNS("*", "coordinates")[0]?.textContent);
          if (pts.length >= 3) shapes.push(areaShape(name || "Alan", pts));
        }
      }
      return { points, shapes };
    }
    return null;
  }
  let gj;
  try {
    gj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!gj || (gj.type !== "FeatureCollection" && gj.type !== "Feature")) return null;
  const feats = gj.type === "Feature" ? [gj] : gj.features || [];
  const toPts = (arr) => arr.map(([lon, lat]) => ({ lat, lon }));
  for (const f of feats) {
    const g = f.geometry;
    const name = f.properties?.name || f.properties?.title || "";
    if (!g) continue;
    const handle = (type, c) => {
      if (type === "Point") points.push({ id: uid(), name: name || "Nokta", lat: c[1], lon: c[0], createdAt: new Date().toISOString() });
      else if (type === "LineString" && c.length >= 2) shapes.push(lineShape(name, toPts(c)));
      else if (type === "Polygon" && c[0]?.length >= 3) shapes.push(areaShape(name, toPts(c[0])));
    };
    if (g.type.startsWith("Multi")) g.coordinates.forEach((c) => handle(g.type.slice(5), c));
    else handle(g.type, g.coordinates);
  }
  return { points, shapes };
}
