/** Geo helpers — milyem (6400), MGRS, distance, area, arc */

/** Tam daire = 6400 milyem */
const MIL_FULL = 6400;

export function deg2rad(d) { return (d * Math.PI) / 180; }
export function rad2deg(r) { return (r * 180) / Math.PI; }

export function degToMil(deg) {
  let m = (deg * MIL_FULL) / 360;
  m = ((m % MIL_FULL) + MIL_FULL) % MIL_FULL;
  return Math.round(m);
}

export function milToDeg(mil) {
  return (mil * 360) / MIL_FULL;
}

/** Normalize mils to 0..6399 */
export function normMil(m) {
  return ((Math.round(m) % MIL_FULL) + MIL_FULL) % MIL_FULL;
}

/** Haversine distance in meters */
export function distanceM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const φ1 = deg2rad(lat1);
  const φ2 = deg2rad(lat2);
  const Δφ = deg2rad(lat2 - lat1);
  const Δλ = deg2rad(lon2 - lon1);
  const a =
    Math.sin(Δφ / 2) ** 2 +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Forward azimuth degrees (0=N, clockwise) from p1 to p2 */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const φ1 = deg2rad(lat1);
  const φ2 = deg2rad(lat2);
  const Δλ = deg2rad(lon2 - lon1);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x =
    Math.cos(φ1) * Math.sin(φ2) -
    Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (rad2deg(Math.atan2(y, x)) + 360) % 360;
}

export function bearingMil(lat1, lon1, lat2, lon2) {
  return degToMil(bearingDeg(lat1, lon1, lat2, lon2));
}

/** Destination point given start, mils bearing, distance m */
export function destination(lat, lon, mils, distM) {
  const R = 6371000;
  const δ = distM / R;
  const θ = deg2rad(milToDeg(mils));
  const φ1 = deg2rad(lat);
  const λ1 = deg2rad(lon);
  const φ2 = Math.asin(
    Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ)
  );
  const λ2 =
    λ1 +
    Math.atan2(
      Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
      Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2)
    );
  return { lat: rad2deg(φ2), lon: ((rad2deg(λ2) + 540) % 360) - 180 };
}

/** Arc polyline: center, main mils, dist, left offset mils, right offset mils */
export function arcPoints(lat, lon, mainMil, distM, leftHudut, rightHudut, steps = 48) {
  const start = normMil(mainMil - leftHudut);
  const end = normMil(mainMil + rightHudut);
  let span = rightHudut + leftHudut;
  if (span <= 0) span = 1;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const mil = normMil(start + (span * i) / steps);
    pts.push(destination(lat, lon, mil, distM));
  }
  return { pts, startMil: start, endMil: end, mainMil: normMil(mainMil) };
}

/** Format distance */
export function fmtDist(m) {
  if (m == null || Number.isNaN(m)) return "—";
  if (m < 1000) return `${m.toFixed(1)} m`;
  return `${(m / 1000).toFixed(3)} km`;
}

/** Format area m2 */
export function fmtArea(m2) {
  if (m2 == null || Number.isNaN(m2)) return "—";
  if (m2 < 10000) return `${m2.toFixed(1)} m²`;
  if (m2 < 1e6) return `${(m2 / 10000).toFixed(3)} ha`;
  return `${(m2 / 1e6).toFixed(3)} km²`;
}

/** Circle area */
export function circleArea(r) {
  return Math.PI * r * r;
}

/** Spherical polygon area (m2) — pts [{lat,lon}] closed or open */
export function polygonArea(pts) {
  if (!pts || pts.length < 3) return 0;
  const R = 6371000;
  const ring = pts.slice();
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first.lat !== last.lat || first.lon !== last.lon) ring.push({ ...first });
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const p1 = ring[i];
    const p2 = ring[i + 1];
    total +=
      deg2rad(p2.lon - p1.lon) *
      (2 + Math.sin(deg2rad(p1.lat)) + Math.sin(deg2rad(p2.lat)));
  }
  return Math.abs((total * R * R) / 2);
}

/** Approximate slope % from center elev and nearby sample elevs (m) */
export function slopePercent(centerElev, samples) {
  // samples: [{distM, elev}]
  if (centerElev == null || !samples?.length) return null;
  let max = 0;
  for (const s of samples) {
    if (s.elev == null || !s.distM) continue;
    const g = (Math.abs(s.elev - centerElev) / s.distM) * 100;
    if (g > max) max = g;
  }
  return max;
}

/**
 * İki noktadan verilen istikametlerin (derece) kesişimi — büyük daire.
 * Kesişim yoksa / belirsizse null.
 */
export function intersection(p1, brng1, p2, brng2) {
  const φ1 = deg2rad(p1.lat);
  const λ1 = deg2rad(p1.lon);
  const φ2 = deg2rad(p2.lat);
  const λ2 = deg2rad(p2.lon);
  const θ13 = deg2rad(brng1);
  const θ23 = deg2rad(brng2);
  const Δφ = φ2 - φ1;
  const Δλ = λ2 - λ1;
  const δ12 =
    2 * Math.asin(Math.sqrt(Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2));
  if (Math.abs(δ12) < Number.EPSILON) return null;
  const cosθa = (Math.sin(φ2) - Math.sin(φ1) * Math.cos(δ12)) / (Math.sin(δ12) * Math.cos(φ1));
  const cosθb = (Math.sin(φ1) - Math.sin(φ2) * Math.cos(δ12)) / (Math.sin(δ12) * Math.cos(φ2));
  const θa = Math.acos(Math.min(Math.max(cosθa, -1), 1));
  const θb = Math.acos(Math.min(Math.max(cosθb, -1), 1));
  const θ12 = Math.sin(λ2 - λ1) > 0 ? θa : 2 * Math.PI - θa;
  const θ21 = Math.sin(λ2 - λ1) > 0 ? 2 * Math.PI - θb : θb;
  const α1 = θ13 - θ12;
  const α2 = θ21 - θ23;
  if (Math.sin(α1) === 0 && Math.sin(α2) === 0) return null;
  if (Math.sin(α1) * Math.sin(α2) < 0) return null; // ışınlar ayrılıyor
  const cosα3 = -Math.cos(α1) * Math.cos(α2) + Math.sin(α1) * Math.sin(α2) * Math.cos(δ12);
  const δ13 = Math.atan2(
    Math.sin(δ12) * Math.sin(α1) * Math.sin(α2),
    Math.cos(α2) + Math.cos(α1) * cosα3
  );
  const φ3 = Math.asin(
    Math.min(Math.max(Math.sin(φ1) * Math.cos(δ13) + Math.cos(φ1) * Math.sin(δ13) * Math.cos(θ13), -1), 1)
  );
  const Δλ13 = Math.atan2(
    Math.sin(θ13) * Math.sin(δ13) * Math.cos(φ1),
    Math.cos(δ13) - Math.sin(φ1) * Math.sin(φ3)
  );
  return { lat: rad2deg(φ3), lon: ((rad2deg(λ1 + Δλ13) + 540) % 360) - 180 };
}

/** "39°55'12"K 32°51'00"D" / "39 55 12 N 32 51 0 E" → {lat, lon} ya da null */
export function parseDms(text) {
  const re = /(\d{1,3})\s*[°º:\s]\s*(\d{1,2})\s*['’′:\s]\s*(\d{1,2}(?:[.,]\d+)?)\s*["”″]?\s*([NSEWKGDB])/gi;
  let lat = null;
  let lon = null;
  let m;
  while ((m = re.exec(String(text || "")))) {
    const v = Number(m[1]) + Number(m[2]) / 60 + Number(m[3].replace(",", ".")) / 3600;
    const h = m[4].toUpperCase();
    if (h === "N" || h === "K") lat = v;
    else if (h === "S" || h === "G") lat = -v;
    else if (h === "E" || h === "D") lon = v;
    else if (h === "W" || h === "B") lon = -v;
  }
  return lat != null && lon != null ? { lat, lon } : null;
}

/** "36S 487181 4418888" / "36N 487181 4418888" → {lat, lon} ya da null */
export function parseUtm(text) {
  const m = String(text || "")
    .trim()
    .match(/^(\d{1,2})\s*([A-Za-z])?\s+(\d{5,7}(?:[.,]\d+)?)\s*[mE]?\s+(\d{6,8}(?:[.,]\d+)?)\s*[mN]?$/);
  if (!m) return null;
  const zone = Number(m[1]);
  if (zone < 1 || zone > 60) return null;
  const band = (m[2] || "N").toUpperCase();
  // Tek harf: N/S yarımküre ya da MGRS enlem bandı (C–M güney, N–X kuzey)
  const hemi = band >= "N" ? "N" : "S";
  return fromUtm(zone, hemi, Number(m[3].replace(",", ".")), Number(m[4].replace(",", ".")));
}

/** Toplam yol uzunluğu (m) — pts [{lat,lon}] */
export function pathLength(pts) {
  if (!pts || pts.length < 2) return 0;
  let t = 0;
  for (let i = 1; i < pts.length; i++) {
    t += distanceM(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  }
  return t;
}

/** Kapalı çokgen çevresi (m) */
export function perimeterLength(pts) {
  if (!pts || pts.length < 2) return 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  return pathLength(pts) + distanceM(b.lat, b.lon, a.lat, a.lon);
}

const COMPASS_16 = [
  "K", "KKD", "KD", "DKD", "D", "DGD", "GD", "GGD",
  "G", "GGB", "GB", "BGB", "B", "BKB", "KB", "KKB",
];

/** 0..360 derece → 16'lı pusula adı (K, KD, D, ...) */
export function compassName(deg) {
  const i = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS_16[i];
}

/** Rüzgarın geldiği yön (meteorolojik) → Türkçe rüzgar adı */
export function windNameTr(deg) {
  // K, KD, D, GD, G, GB, B, KB
  const order = ["Yıldız", "Poyraz", "Gündoğusu", "Keşişleme", "Kıble", "Lodos", "Günbatısı", "Karayel"];
  const i = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return order[i];
}

/** Derece → D° M' S.s" */
export function toDms(value, isLat) {
  const hemi = isLat ? (value >= 0 ? "K" : "G") : value >= 0 ? "D" : "B";
  const v = Math.abs(value);
  let d = Math.floor(v);
  let m = Math.floor((v - d) * 60);
  let s = ((v - d) * 60 - m) * 60;
  if (s >= 59.995) {
    s = 0;
    m += 1;
  }
  if (m >= 60) {
    m = 0;
    d += 1;
  }
  return `${d}°${String(m).padStart(2, "0")}'${s.toFixed(2).padStart(5, "0")}"${hemi}`;
}

/* —— UTM (WGS84) —— */
const UTM_A = 6378137;
const UTM_F = 1 / 298.257223563;
const UTM_K0 = 0.9996;
const UTM_E2 = UTM_F * (2 - UTM_F);
const UTM_EP2 = UTM_E2 / (1 - UTM_E2);

export function utmZoneFor(lat, lon) {
  let zone = Math.floor((lon + 180) / 6) + 1;
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  if (lat >= 72 && lat < 84) {
    if (lon >= 0 && lon < 9) zone = 31;
    else if (lon >= 9 && lon < 21) zone = 33;
    else if (lon >= 21 && lon < 33) zone = 35;
    else if (lon >= 33 && lon < 42) zone = 37;
  }
  return zone;
}

/** lat/lon → {zone, hemi, easting, northing}; zone zorlanabilir */
export function toUtm(lat, lon, forceZone) {
  const zone = forceZone || utmZoneFor(lat, lon);
  const lon0 = deg2rad((zone - 1) * 6 - 180 + 3);
  const φ = deg2rad(lat);
  const λ = deg2rad(lon);
  const N = UTM_A / Math.sqrt(1 - UTM_E2 * Math.sin(φ) ** 2);
  const T = Math.tan(φ) ** 2;
  const C = UTM_EP2 * Math.cos(φ) ** 2;
  const A = Math.cos(φ) * (λ - lon0);
  const e4 = UTM_E2 * UTM_E2;
  const e6 = e4 * UTM_E2;
  const M =
    UTM_A *
    ((1 - UTM_E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * φ -
      ((3 * UTM_E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * φ) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * φ) -
      ((35 * e6) / 3072) * Math.sin(6 * φ));
  const easting =
    UTM_K0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * UTM_EP2) * A ** 5) / 120) +
    500000;
  let northing =
    UTM_K0 *
    (M +
      N *
        Math.tan(φ) *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * UTM_EP2) * A ** 6) / 720));
  const hemi = lat >= 0 ? "N" : "S";
  if (lat < 0) northing += 10000000;
  return { zone, hemi, easting, northing };
}

/** UTM → lat/lon */
export function fromUtm(zone, hemi, easting, northing) {
  const x = easting - 500000;
  const y = hemi === "S" ? northing - 10000000 : northing;
  const lon0 = deg2rad((zone - 1) * 6 - 180 + 3);
  const e4 = UTM_E2 * UTM_E2;
  const e6 = e4 * UTM_E2;
  const M = y / UTM_K0;
  const mu = M / (UTM_A * (1 - UTM_E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256));
  const e1 = (1 - Math.sqrt(1 - UTM_E2)) / (1 + Math.sqrt(1 - UTM_E2));
  const φ1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const N1 = UTM_A / Math.sqrt(1 - UTM_E2 * Math.sin(φ1) ** 2);
  const T1 = Math.tan(φ1) ** 2;
  const C1 = UTM_EP2 * Math.cos(φ1) ** 2;
  const R1 = (UTM_A * (1 - UTM_E2)) / (1 - UTM_E2 * Math.sin(φ1) ** 2) ** 1.5;
  const D = x / (N1 * UTM_K0);
  const lat =
    φ1 -
    ((N1 * Math.tan(φ1)) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * UTM_EP2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * UTM_EP2 - 3 * C1 * C1) * D ** 6) / 720);
  const lon =
    lon0 +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * UTM_EP2 + 24 * T1 * T1) * D ** 5) / 120) /
      Math.cos(φ1);
  return { lat: rad2deg(lat), lon: rad2deg(lon) };
}

export function fmtUtm(lat, lon) {
  const u = toUtm(lat, lon);
  return `${u.zone}${u.hemi} ${Math.round(u.easting)} ${Math.round(u.northing)}`;
}

/** Süre (sn) → "1 sa 05 dk" / "12 dk 03 sn" */
export function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h} sa ${String(m).padStart(2, "0")} dk`;
  if (m) return `${m} dk ${String(r).padStart(2, "0")} sn`;
  return `${r} sn`;
}

export function fmtCoord(lat, lon, digits = 6) {
  if (lat == null || lon == null) return "—";
  return `${lat.toFixed(digits)}, ${lon.toFixed(digits)}`;
}
