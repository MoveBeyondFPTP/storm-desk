/* Storm Desk — weather model maps for a phone home screen.
   Data: Open-Meteo (free, non-commercial). For a map, the app asks Open-Meteo for a grid of
   points across the visible area (all fields in one request, so switching fields is free),
   then paints the grid onto a canvas with the region's borders on top. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("sd." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("sd." + k, JSON.stringify(v)); } catch (e) {} },
  };

  // ---------- Models ----------
  // id: Open-Meteo `models=` value. meta: name of its /data/<meta>/static/meta.json (latest run time).
  // km: grid spacing. every: hours between runs. step: hours between output steps. hours: forecast length.
  // lag: typical hours from start of a run until it is on Open-Meteo (used only if meta.json can't be read).
  // domain: [west, south, east, north] it covers; null = whole globe.
  const CONUS = [-134, 21, -60, 53];
  const MODELS = [
    { id: "ncep_hrrr_conus", meta: "ncep_hrrr_conus", name: "HRRR", org: "NOAA", km: 3, every: 1, step: 1, hours: 48, lag: 2, kind: "hires", domain: CONUS },
    { id: "ncep_rrfs_conus", meta: "ncep_rrfs_conus", name: "RRFS", org: "NOAA", km: 3, every: 1, step: 1, hours: 60, lag: 2, kind: "hires", domain: CONUS },
    { id: "ncep_nbm_conus", meta: "ncep_nbm_conus", name: "NBM", org: "NOAA blend", km: 2.5, every: 1, step: 1, hours: 168, lag: 2, kind: "hires", domain: [-134, 19, -60, 54] },
    { id: "cmc_gem_hrdps", meta: "cmc_gem_hrdps", name: "HRDPS", org: "Canada", km: 2.5, every: 6, step: 1, hours: 48, lag: 5, kind: "hires", domain: [-152, 27, -40, 70] },
    { id: "dwd_icon_d2", meta: "dwd_icon_d2_native", name: "ICON-D2", org: "DWD", km: 2, every: 3, step: 1, hours: 48, lag: 2, kind: "hires", domain: [-4, 43, 21, 59] },
    { id: "meteofrance_arome_france", meta: "meteofrance_arome_france0025", name: "AROME", org: "Météo-France", km: 2.5, every: 3, step: 1, hours: 42, lag: 3, kind: "hires", domain: [-12, 37.5, 16, 55.4] },
    { id: "ukmo_uk_deterministic_2km", meta: "ukmo_uk_deterministic_2km", name: "UKV", org: "Met Office", km: 2, every: 3, step: 1, hours: 54, lag: 3, kind: "hires", domain: [-18, 44, 17, 63] },
    { id: "jma_msm", meta: "jma_msm", name: "JMA MSM", org: "JMA", km: 5, every: 3, step: 1, hours: 78, lag: 3, kind: "hires", domain: [120, 22.4, 150, 47.6] },
    { id: "dwd_icon_eu", meta: "dwd_icon_eu_native", name: "ICON-EU", org: "DWD", km: 7, every: 3, step: 1, hours: 120, lag: 3, kind: "regional", domain: [-23.5, 29.5, 62.5, 70.5] },
    { id: "ecmwf_ifs", meta: "ecmwf_ifs", name: "ECMWF", org: "ECMWF IFS", km: 9, every: 6, step: 1, hours: 360, lag: 6, kind: "global", domain: null },
    { id: "ncep_gfs_global", meta: "ncep_gfs013", name: "GFS", org: "NOAA", km: 13, every: 6, step: 1, hours: 384, lag: 5, kind: "global", domain: null },
    { id: "dwd_icon_global", meta: "dwd_icon_global_native", name: "ICON", org: "DWD", km: 13, every: 6, step: 1, hours: 180, lag: 4, kind: "global", domain: null },
    { id: "ukmo_global_deterministic_10km", meta: "ukmo_global_deterministic_10km", name: "UKMO", org: "Met Office", km: 10, every: 6, step: 1, hours: 168, lag: 6, kind: "global", domain: null },
    { id: "cmc_gem_gdps", meta: "cmc_gem_gdps_15km", name: "GEM", org: "Canada", km: 15, every: 12, step: 3, hours: 240, lag: 5, kind: "global", domain: null },
    { id: "ecmwf_aifs025_single", meta: "ecmwf_aifs025_single", name: "AIFS", org: "ECMWF", km: 25, every: 6, step: 6, hours: 360, lag: 6, kind: "global", ai: true, domain: null },
    { id: "ncep_aigfs025", meta: "ncep_aigfs025", name: "AIGFS", org: "NOAA (GraphCast)", km: 25, every: 6, step: 6, hours: 384, lag: 5, kind: "global", ai: true, domain: null },
    { id: "dwd_aicon_global_native", meta: "dwd_aicon_global_native", name: "AICON", org: "DWD", km: 13, every: 6, step: 1, hours: 180, lag: 4, kind: "global", ai: true, domain: null },
  ];
  const LINE_COLORS = ["#38bdf8", "#f59e0b", "#f472b6", "#a3e635", "#c084fc", "#fb7185", "#2dd4bf", "#facc15", "#60a5fa", "#fdba74", "#e879f9", "#94a3b8", "#4ade80", "#f87171", "#22d3ee", "#d9f99d", "#fda4af"];

  // ---------- Fields ----------
  // Values arrive in US units (°F, inches, mph). `si` converts for the metric setting.
  function ramp(anchors, start, stop, by) {
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const out = [];
    for (let v = start; v <= stop + 1e-9; v += by) {
      let k = 0; while (k < anchors.length - 2 && v > anchors[k + 1][0]) k++;
      const [a, ca] = anchors[k], [b, cb] = anchors[k + 1];
      const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
      const A = hex(ca), B = hex(cb);
      out.push([+v.toFixed(2), A.map((x, i) => Math.round(x + (B[i] - x) * t))]);
    }
    return out;
  }
  const hexList = (vals, cols) => vals.map((v, i) => [v, [1, 3, 5].map((k) => parseInt(cols[i].slice(k, k + 2), 16))]);
  const FIELDS = [
    { id: "radar", name: "Radar", noaa: true, us: "dBZ", siU: "dBZ", si: (x) => x, bands: [] },
    { id: "ptype", name: "Precip type", derived: true, us: "in/h", siU: "mm/h", si: (x) => x * 25.4, bands: [] },
    { id: "precip", name: "Total precip", v: "precipitation", accum: true, clear: true,
      us: "in", siU: "mm", si: (x) => x * 25.4,
      bands: hexList([0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6], ["#1f7a3a", "#2fa34a", "#5cc95b", "#a8e05f", "#f2e35b", "#f5b942", "#f08a35", "#e4572e", "#c81e3a", "#9b1d5f", "#7a2fa3", "#c79bf2"]) },
    { id: "snow", name: "Total snow", v: "snowfall", accum: true, clear: true,
      us: "in", siU: "cm", si: (x) => x * 2.54,
      bands: hexList([0.1, 1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48], ["#cfe8ff", "#9fd0ff", "#6bb2f2", "#3d8fd6", "#2563c8", "#3a3db8", "#6a35b8", "#9b3db8", "#c84bb0", "#e46aa0", "#f29ac2", "#ffd1e6"]) },
    { id: "temp", name: "Temperature", v: "temperature_2m",
      us: "°F", siU: "°C", si: (x) => (x - 32) * 5 / 9,
      bands: ramp([[-20, "#f0d9ff"], [0, "#9b6bdc"], [15, "#4a50c8"], [30, "#3d8fd6"], [40, "#46c2b5"], [50, "#7ccf6a"], [60, "#d8e05a"], [70, "#f5c044"], [80, "#f08a35"], [90, "#e0442e"], [100, "#a3172f"], [110, "#6e0b3a"]], -20, 110, 5) },
    { id: "dew", name: "Dew point", v: "dew_point_2m",
      us: "°F", siU: "°C", si: (x) => (x - 32) * 5 / 9,
      bands: ramp([[-10, "#7a4b2a"], [20, "#b08a5a"], [40, "#c9c48a"], [50, "#7ccf6a"], [60, "#2fa34a"], [65, "#1f8a6a"], [70, "#2a7fb0"], [75, "#3a3db8"], [80, "#7a2fa3"]], -10, 80, 5) },
    { id: "gust", name: "Wind gust", v: "wind_gusts_10m", clear: true,
      us: "mph", siU: "km/h", si: (x) => x * 1.609,
      bands: hexList([10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 100], ["#2a5c8a", "#2f7fb0", "#35a3b8", "#46c29a", "#8bd35e", "#e6d84a", "#f5a742", "#ee6a33", "#d63a3a", "#a8236a", "#e3b3ff"]) },
    { id: "wind", name: "Wind", v: "wind_speed_10m", clear: true,
      us: "mph", siU: "km/h", si: (x) => x * 1.609,
      bands: hexList([5, 10, 15, 20, 25, 30, 40, 50, 60, 75], ["#2a5c8a", "#2f7fb0", "#35a3b8", "#46c29a", "#8bd35e", "#e6d84a", "#f5a742", "#ee6a33", "#d63a3a", "#a8236a"]) },
    { id: "cloud", name: "Cloud cover", v: "cloud_cover", clear: true,
      us: "%", siU: "%", si: (x) => x,
      bands: ramp([[10, "#334055"], [100, "#e6edf7"]], 10, 100, 10) },
    { id: "mslp", name: "Pressure", v: "pressure_msl",
      us: "mb", siU: "hPa", si: (x) => x,
      bands: ramp([[960, "#6a35b8"], [990, "#2f7fb0"], [1013, "#c9d6e6"], [1030, "#f08a35"], [1050, "#a3172f"]], 960, 1052, 4) },
    { id: "cape", name: "CAPE", v: "cape", clear: true,
      us: "J/kg", siU: "J/kg", si: (x) => x,
      bands: hexList([100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000], ["#2a5c8a", "#2f8fb0", "#46c29a", "#8bd35e", "#e6d84a", "#f5a742", "#ee6a33", "#d63a3a", "#b0236a", "#e070e0"]) },
  ];
  const VARS = FIELDS.filter((f) => f.v).map((f) => f.v); // 9 variables: still counts as one call per point on Open-Meteo
  // Forecast radar: built from NOAA's HRRR files by this repo's GitHub job (scripts/hrrr_radar.py).
  const RADAR_BASE = "https://raw.githubusercontent.com/MoveBeyondFPTP/storm-desk/data/";
  const HRRR = "ncep_hrrr_conus";
  // Radar layers built by the repo's job. ECMWF's open data has no reflectivity, so its layer is
  // precipitation rate shown radar-style.
  const RADAR_SOURCES = {
    ncep_hrrr_conus: { dir: "", kind: "hrrr", label: "Radar", note: "NOAA · radar from HRRR files" },
    ncep_gfs_global: { dir: "gfs/", kind: "global", label: "Radar", note: "NOAA · radar from GFS files" },
    ecmwf_ifs: { dir: "ecmwf/", kind: "global", label: "Radar-style", note: "ECMWF · rate & type (no radar in open data)" },
  };
  const radarSrc = () => RADAR_SOURCES[S.model];
  // Full-detail maps for the Colorado area, built by the job from NOAA's and ECMWF's own files.
  const DETAIL = {
    ncep_hrrr_conus: { dir: "co/hrrr/", note: "NOAA · full 3 km grid (Colorado area)" },
    ecmwf_ifs: { dir: "co/ecmwf/", note: "ECMWF · full 0.1° grid (Colorado area)" },
  };
  const DETAIL_DOMAIN = [-111, 34.5, -100.5, 43.5];
  const DETAIL_FIELDS = ["temp", "precip", "snow", "ptype"];
  function useDetail() {
    if (!DETAIL[S.model] || !DETAIL_FIELDS.includes(S.field)) return false;
    const b = regionById(S.region).bbox, d = DETAIL_DOMAIN;
    return b[0] >= d[0] && b[1] >= d[1] && b[2] <= d[2] && b[3] <= d[3];
  }
  const sourceKind = () => (isRadar() ? "radar" : useDetail() ? "detail" : "om");
  const isRadar = () => S.field === "radar" && !!radarSrc();
  function radarRamp(anchors) {
    const out = new Array(75);
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    for (let l = 0; l < 75; l++) {
      const v = l + 5;
      let k = 0; while (k < anchors.length - 2 && v > anchors[k + 1][0]) k++;
      const [x0, c0] = anchors[k], [x1, c1] = anchors[k + 1];
      const t = Math.max(0, Math.min(1, (v - x0) / (x1 - x0))), A = hex(c0), B = hex(c1);
      out[l] = A.map((x, i) => Math.round(x + (B[i] - x) * t));
    }
    return out;
  }
  const RADAR_TYPES = [
    { name: "Rain", ramp: radarRamp([[5, "#9fe0a8"], [15, "#3fae5a"], [25, "#1f7a3a"], [30, "#e6d84a"], [40, "#f5a742"], [45, "#ee6a33"], [50, "#d63a3a"], [55, "#a8236a"], [65, "#e070e0"], [80, "#ffffff"]]) },
    { name: "Snow", ramp: radarRamp([[5, "#d6ecff"], [15, "#8cc4f5"], [20, "#4f9be8"], [25, "#2563c8"], [30, "#3a3db8"], [40, "#6a35b8"], [80, "#f0e0ff"]]) },
    { name: "Mix", ramp: radarRamp([[5, "#ffd1e6"], [15, "#f7a6cf"], [25, "#e46aa0"], [35, "#c84bb0"], [80, "#7a2fa3"]]) },
  ];
  const RADAR_LUT = new Uint8Array(256 * 4);
  for (let c = 1; c < 256; c++) {
    const t = Math.floor((c - 1) / 80), l = (c - 1) % 80;
    if (t > 2 || l > 74) continue;
    const rgb = RADAR_TYPES[t].ramp[l];
    RADAR_LUT.set([rgb[0], rgb[1], rgb[2], l < 5 ? 150 : 225], c * 4);
  }
  const decodeRadar = (c) => (c ? { dbz: ((c - 1) % 80) + 5, type: RADAR_TYPES[Math.floor((c - 1) / 80)].name.toLowerCase() } : null);

  const API_UNITS = "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timeformat=unixtime&timezone=GMT&cell_selection=nearest";

  // ---------- State ----------
  const S = {
    region: store.get("region", "fortcollins"),
    model: store.get("model", "ncep_hrrr_conus"),
    field: store.get("field", "precip"),
    units: store.get("units", "us"),
    detail: store.get("detail", 200),
    days: store.get("days", 7),
    favs: store.get("favs", ["fortcollins", "co"]),
    point: store.get("point", null),
    run: "latest",
    tab: "map",
    validTime: null,
  };
  // "Near me" is a small box around the phone's location, saved after the first time it's used.
  const nearSaved = store.get("near", null);
  if (nearSaved) REGIONS.unshift(nearSaved);
  const regionById = (id) => REGIONS.find((r) => r.id === id) || REGIONS.find((r) => r.id === "fortcollins");
  const modelById = (id) => MODELS.find((m) => m.id === id);
  const fieldById = (id) => FIELDS.find((f) => f.id === id) || FIELDS[0];

  // ---------- Small helpers ----------
  const pad2 = (n) => String(n).padStart(2, "0");
  const zHour = (t) => pad2(new Date(t * 1000).getUTCHours()) + "Z";
  const isoHour = (t) => new Date(t * 1000).toISOString().slice(0, 16);
  const dayShort = (t) => new Date(t * 1000).toLocaleDateString([], { weekday: "short", timeZone: "UTC" });
  const runLong = (t) => zHour(t) + " " + new Date(t * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const localWhen = (t) => new Date(t * 1000).toLocaleString([], { weekday: "short", hour: "numeric" });
  const inBox = (lon, lat, b) => !b || (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]);
  const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;

  function fmtVal(f, v) {
    if (v == null || Number.isNaN(v)) return "—";
    const x = S.units === "si" ? f.si(v) : v;
    let s;
    if (f.id === "precip") s = S.units === "si" ? (x >= 10 ? x.toFixed(0) : x.toFixed(1)) : x.toFixed(2);
    else if (f.id === "snow") s = x >= 10 ? x.toFixed(0) : x.toFixed(1);
    else s = Math.round(x).toString();
    return s + (f.us === "%" ? "%" : " " + (S.units === "si" ? f.siU : f.us));
  }
  const unitOf = (f) => (S.units === "si" ? f.siU : f.us);
  function fmtTick(f, v) {
    const x = S.units === "si" ? f.si(v) : v;
    if (Math.abs(x) >= 10 || Number.isInteger(x)) return String(Math.round(x));
    return x < 1 ? String(+x.toFixed(2)).replace(/^0\./, ".") : String(+x.toFixed(1));
  }

  // Daily allowance tracking (Open-Meteo's free tier: 10,000 calls a day; each point counts as a call).
  function addUsage(n) {
    const day = new Date().toISOString().slice(0, 10);
    const u = store.get("usage", { day, n: 0 });
    if (u.day !== day) { u.day = day; u.n = 0; }
    u.n += n; store.set("usage", u);
  }
  function usedToday() {
    const day = new Date().toISOString().slice(0, 10);
    const u = store.get("usage", { day, n: 0 });
    return u.day === day ? u.n : 0;
  }
  function usageText() {
    const day = new Date().toISOString().slice(0, 10);
    const u = store.get("usage", { day, n: 0 });
    const n = u.day === day ? u.n : 0;
    return `About ${n.toLocaleString()} of 10,000 calls used today on this phone (UTC day). A new map costs about one call per grid point (${S.detail} now). Maps you've already opened, including the latest run until a newer one comes out, are reused for free. Past 7,000 the app drops to Fast; near 10,000 it stops fetching new maps until 00Z (5 PM in Colorado).`;
  }

  // ---------- Run times ----------
  const metaCache = {};
  async function getMeta(m, force) {
    const c = metaCache[m.id];
    if (!force && c && Date.now() - c.at < 5 * 60e3) return c.v;
    try {
      const r = await fetch(`https://api.open-meteo.com/data/${m.meta}/static/meta.json?cb=${Date.now()}`);
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      if (!j.last_run_initialisation_time) throw new Error("no time");
      const v = {
        init: j.last_run_initialisation_time,
        every: Math.max(1, Math.round((j.update_interval_seconds || m.every * 3600) / 3600)),
        step: Math.max(1, Math.round((j.temporal_resolution_seconds || m.step * 3600) / 3600)),
        end: j.data_end_time || null,
      };
      metaCache[m.id] = { at: Date.now(), v };
      return v;
    } catch (e) {
      const now = Date.now() / 1000, every = m.every * 3600;
      const v = { init: Math.floor((now - m.lag * 3600) / every) * every, every: m.every, step: m.step, end: null, guessed: true };
      metaCache[m.id] = { at: Date.now() - 4 * 60e3, v };
      return v;
    }
  }
  // Latest run plus earlier runs from the last 24 hours. Open-Meteo archives at most one run every 3 hours.
  function runList(meta) {
    const L = meta.init, gap = Math.max(meta.every, 3) * 3600;
    const out = [{ key: "latest", init: L }];
    let t = Math.floor((L - 1) / gap) * gap;
    while (t >= L - 24 * 3600) { out.push({ key: String(t), init: t }); t -= gap; }
    return out;
  }
  function horizon(m, meta) {
    let h = m.hours;
    if (meta.end && meta.end > meta.init) h = Math.min(h, Math.round((meta.end - meta.init) / 3600));
    const cap = m.kind === "global" ? S.days * 24 : Math.max(S.days * 24, 48);
    return Math.max(6, Math.min(h, cap));
  }

  // ---------- Map geometry ----------
  const canvas = $("map"), ctx = canvas.getContext("2d"), mapEl = $("mapView");
  let W = 0, H = 0, dpr = 1, proj = null, pathCtx = null;
  let baseCanvas = null, lineCanvas = null;
  let geo = null; // { land, countries, states, stateFeatures }
  const FIELD_PX = 2; // CSS pixels per painted field pixel
  let pix = null; // per field-pixel [lon, lat] pairs for the current projection

  function regionShape(r) {
    const [w, s, e, n] = r.bbox, mx = (w + e) / 2;
    return { type: "MultiPoint", coordinates: [[w, s], [e, s], [e, n], [w, n], [mx, s], [mx, n]] };
  }
  function setupProjection() {
    const rect = mapEl.getBoundingClientRect();
    W = Math.max(50, Math.round(rect.width)); H = Math.max(50, Math.round(rect.height));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const r = regionById(S.region);
    proj = d3.geoMercator().fitExtent([[8, 8], [W - 8, H - 46]], regionShape(r));
    pathCtx = d3.geoPath(proj);
    const fw = Math.ceil(W / FIELD_PX), fh = Math.ceil(H / FIELD_PX);
    pix = new Float32Array(fw * fh * 2);
    for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
      const ll = proj.invert([x * FIELD_PX + FIELD_PX / 2, y * FIELD_PX + FIELD_PX / 2]) || [NaN, NaN];
      const k = (y * fw + x) * 2; pix[k] = ll[0]; pix[k + 1] = ll[1];
    }
    pix.fw = fw; pix.fh = fh;
    buildBasemap();
  }
  function visibleExtent() {
    const a = proj.invert([0, H]), b = proj.invert([W, 0]);
    let w = a[0], e = b[0];
    if (e < w) e += 360;
    return [w, Math.max(-85, a[1]), e, Math.min(85, b[1])].map((v) => Math.round(v * 100) / 100);
  }
  function buildBasemap() {
    const mk = () => { const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height; const x = c.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); return [c, x]; };
    let bx, lx;
    [baseCanvas, bx] = mk(); [lineCanvas, lx] = mk();
    bx.fillStyle = "#0b1626"; bx.fillRect(0, 0, W, H);
    if (!geo) return;
    const p = d3.geoPath(proj, bx);
    bx.beginPath(); p(geo.land); bx.fillStyle = "#15233d"; bx.fill();
    const q = d3.geoPath(proj, lx);
    const r = regionById(S.region);
    const nearUS = r.bbox[0] < -60 && r.bbox[2] > -170 && r.bbox[3] > 15 && r.bbox[1] < 72;
    const span = r.bbox[2] - r.bbox[0];
    if (nearUS && span <= 16) {
      if (geo.counties) { lx.beginPath(); q(geo.counties); lx.strokeStyle = "rgba(230,237,247,.28)"; lx.lineWidth = 0.6; lx.stroke(); }
      else loadExtras();
    }
    if (span <= 30) {
      if (geo.roads) drawRoads(lx, span);
      else loadExtras();
    }
    if (nearUS) { lx.beginPath(); q(geo.states); lx.strokeStyle = "rgba(230,237,247,.45)"; lx.lineWidth = 0.7; lx.stroke(); }
    lx.beginPath(); q(geo.countries); lx.strokeStyle = "rgba(230,237,247,.75)"; lx.lineWidth = 0.9; lx.stroke();
    lx.beginPath(); q(geo.coast); lx.strokeStyle = "rgba(230,237,247,.6)"; lx.lineWidth = 0.8; lx.stroke();
    if (r.fips) {
      const f = geo.stateFeatures.find((s) => s.id === r.fips);
      if (f) { lx.beginPath(); q(f); lx.strokeStyle = "#e6edf7"; lx.lineWidth = 2; lx.stroke(); }
    }
    drawCities(lx);
  }
  // Town labels for orientation. Local ones (l: true) show only on small maps.
  const CITIES = [
    ["Fort Collins", 40.585, -105.084, 1], ["Loveland", 40.398, -105.075, 1], ["Greeley", 40.423, -104.709, 1], ["Estes Park", 40.377, -105.521, 1],
    ["Longmont", 40.167, -105.102, 1], ["Boulder", 40.015, -105.27, 1], ["Cheyenne", 41.14, -104.82, 1], ["Laramie", 41.311, -105.591, 1],
    ["Wellington", 40.703, -105.009, 1], ["Windsor", 40.477, -104.901, 1], ["Red Feather Lakes", 40.808, -105.582, 1], ["Cameron Pass", 40.52, -105.89, 1],
    ["Sterling", 40.626, -103.208, 1], ["Fort Morgan", 40.25, -103.8, 1], ["Vail", 39.64, -106.374, 1], ["Breckenridge", 39.482, -106.038, 1],
    ["Steamboat", 40.485, -106.832, 1], ["Grand Junction", 39.064, -108.55, 1], ["Pueblo", 38.254, -104.609, 1], ["Aspen", 39.191, -106.818, 1],
    ["Denver", 39.739, -104.99], ["Colorado Springs", 38.834, -104.821], ["Salt Lake City", 40.761, -111.891], ["Albuquerque", 35.084, -106.65],
    ["Phoenix", 33.448, -112.074], ["Las Vegas", 36.17, -115.14], ["Los Angeles", 34.052, -118.244], ["San Francisco", 37.775, -122.419],
    ["Seattle", 47.606, -122.332], ["Portland", 45.515, -122.679], ["Boise", 43.615, -116.202], ["Billings", 45.783, -108.501],
    ["Dallas", 32.777, -96.797], ["Houston", 29.76, -95.37], ["Oklahoma City", 35.468, -97.516], ["Kansas City", 39.1, -94.578],
    ["Omaha", 41.257, -95.935], ["Minneapolis", 44.978, -93.265], ["Chicago", 41.878, -87.63], ["St. Louis", 38.627, -90.199],
    ["Atlanta", 33.749, -84.388], ["Miami", 25.762, -80.192], ["New Orleans", 29.951, -90.072], ["Nashville", 36.163, -86.781],
    ["Washington", 38.907, -77.037], ["New York", 40.713, -74.006], ["Boston", 42.36, -71.059], ["Detroit", 42.331, -83.046],
    ["Anchorage", 61.218, -149.9], ["Honolulu", 21.307, -157.858], ["Toronto", 43.653, -79.383], ["Mexico City", 19.433, -99.133],
    ["London", 51.507, -0.128], ["Paris", 48.857, 2.352], ["Berlin", 52.52, 13.405], ["Madrid", 40.417, -3.704], ["Rome", 41.903, 12.496],
    ["Tokyo", 35.676, 139.65], ["Beijing", 39.904, 116.407], ["Sydney", -33.869, 151.209], ["Delhi", 28.614, 77.209], ["Cairo", 30.044, 31.236],
  ];
  function drawCities(lx) {
    const r = regionById(S.region), span = r.bbox[2] - r.bbox[0];
    const big = span > 25;
    lx.font = "600 11px Inter, system-ui, sans-serif"; lx.textBaseline = "middle";
    const placed = [];
    for (const [name, lat, lon, local] of CITIES) {
      if (local && span > 6) continue;
      if (big && name.length && placed.length > 10) break;
      const p = proj([lon, lat]);
      if (!p || p[0] < 4 || p[1] < 4 || p[0] > W - 60 || p[1] > H - 50) continue;
      if (placed.some((q) => Math.abs(q[0] - p[0]) < 60 && Math.abs(q[1] - p[1]) < 14)) continue;
      placed.push(p);
      lx.fillStyle = "#e6edf7"; lx.beginPath(); lx.arc(p[0], p[1], 2.5, 0, 7); lx.fill();
      lx.lineWidth = 3; lx.lineJoin = "round"; lx.strokeStyle = "rgba(11,18,32,.85)"; lx.strokeText(name, p[0] + 5, p[1]);
      lx.fillText(name, p[0] + 5, p[1]);
    }
  }
  let extrasLoading = null;
  function loadExtras() {
    if (extrasLoading) return;
    extrasLoading = Promise.all([
      fetch("data/counties-10m.json").then((r) => r.json()).then((c) => {
        geo.counties = topojson.mesh(c, c.objects.counties, (a, b) => a !== b && a.id.slice(0, 2) === b.id.slice(0, 2));
      }),
      fetch("data/roads.json").then((r) => r.json()).then((rd) => {
        const prep = (list) => list.map(([label, c]) => {
          let w = 180, s = 90, e = -180, n = -90;
          for (let i = 0; i < c.length; i += 2) { if (c[i] < w) w = c[i]; if (c[i] > e) e = c[i]; if (c[i + 1] < s) s = c[i + 1]; if (c[i + 1] > n) n = c[i + 1]; }
          return { label, c, b: [w, s, e, n] };
        });
        geo.roads = { i: prep(rd.i), h: prep(rd.h) };
      }),
    ]).then(() => { if (S.tab === "map") { buildBasemap(); draw(); } }).catch((e) => console.warn("Map layers failed", e));
  }
  function drawRoads(lx, span) {
    const ext = visibleExtent();
    const vis = (b) => b[2] >= ext[0] && b[0] <= ext[2] && b[3] >= ext[1] && b[1] <= ext[3];
    const stroke = (list, style, width) => {
      lx.beginPath();
      for (const ln of list) {
        if (!vis(ln.b)) continue;
        for (let i = 0; i < ln.c.length; i += 2) {
          const p = proj([ln.c[i], ln.c[i + 1]]);
          if (!p) continue;
          if (i === 0) lx.moveTo(p[0], p[1]); else lx.lineTo(p[0], p[1]);
        }
      }
      lx.strokeStyle = style; lx.lineWidth = width; lx.lineJoin = "round"; lx.stroke();
    };
    if (span <= 12) stroke(geo.roads.h, "rgba(245,200,120,.38)", 0.8);
    stroke(geo.roads.i, "rgba(245,200,120,.75)", span <= 12 ? 1.5 : 1);
    if (span > 12) return;
    // Interstate shields, one per route in view.
    const seen = [];
    lx.font = "700 9px Inter, system-ui, sans-serif"; lx.textAlign = "center"; lx.textBaseline = "middle";
    for (const [list, fill] of [[geo.roads.i, "#1d4ed8"], span <= 5 ? [geo.roads.h, "#e6edf7"] : [[], ""]]) {
      for (const ln of list) {
        if (!ln.label || !vis(ln.b)) continue;
        const mid = Math.floor(ln.c.length / 4) * 2;
        const p = proj([ln.c[mid], ln.c[mid + 1]]);
        if (!p || p[0] < 16 || p[1] < 12 || p[0] > W - 16 || p[1] > H - 56) continue;
        if (seen.some((q) => (q[2] === ln.label && Math.hypot(q[0] - p[0], q[1] - p[1]) < 160) || Math.hypot(q[0] - p[0], q[1] - p[1]) < 26)) continue;
        seen.push([p[0], p[1], ln.label]);
        const w = 7 + ln.label.length * 5.5;
        lx.fillStyle = fill; lx.strokeStyle = "rgba(11,18,32,.9)"; lx.lineWidth = 1;
        lx.beginPath(); lx.roundRect ? lx.roundRect(p[0] - w / 2, p[1] - 7, w, 14, 3) : lx.rect(p[0] - w / 2, p[1] - 7, w, 14); lx.fill(); lx.stroke();
        lx.fillStyle = fill === "#1d4ed8" ? "#ffffff" : "#0b1220"; lx.fillText(ln.label, p[0], p[1] + 0.5);
      }
    }
    lx.textAlign = "start";
  }
  async function loadGeo() {
    const [world, us] = await Promise.all([fetch("data/countries-50m.json").then((r) => r.json()), fetch("data/states-10m.json").then((r) => r.json())]);
    geo = {
      land: topojson.feature(world, world.objects.land),
      coast: topojson.mesh(world, world.objects.land),
      countries: topojson.mesh(world, world.objects.countries, (a, b) => a !== b),
      states: topojson.mesh(us, us.objects.states, (a, b) => a !== b),
      stateFeatures: topojson.feature(us, us.objects.states).features,
    };
  }

  // ---------- Loading model data ----------
  const dataCache = new Map(); // key -> dataset
  let cur = null; // current dataset
  let loadToken = 0, aborter = null;

  function makeGrid(ext, m) {
    let [w, s, e, n] = ext;
    const kx = Math.cos(((s + n) / 2) * Math.PI / 180);
    const aspect = ((e - w) * kx) / (n - s);
    let nx = Math.max(4, Math.round(Math.sqrt(S.detail * aspect)));
    let ny = Math.max(4, Math.round(S.detail / nx));
    nx = Math.min(nx, Math.max(4, Math.floor(((e - w) * kx * 111) / m.km) + 1));
    ny = Math.min(ny, Math.max(4, Math.floor(((n - s) * 111) / m.km) + 1));
    const lats = [], lons = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      lats.push(+(n - (j * (n - s)) / (ny - 1)).toFixed(3));
      lons.push(+wrapLon(w + (i * (e - w)) / (nx - 1)).toFixed(3));
    }
    return { w, s, e, n, nx, ny, lats, lons };
  }

  async function fetchChunk(url, signal, tries = 3) {
    for (let a = 0; a < tries; a++) {
      const r = await fetch(url, { signal });
      if (r.ok) return { body: await r.json(), __cached: r.headers.get("x-sd-cache") === "hit" };
      let reason = "HTTP " + r.status;
      try { const j = await r.json(); if (j.reason) reason = j.reason; } catch (e) {}
      if (r.status === 429) throw new Error("Open-Meteo says the free limit is used up for now. Try again later.");
      if (r.status >= 500 && a < tries - 1) { await new Promise((ok) => setTimeout(ok, 1200 * (a + 1))); continue; }
      throw new Error(reason);
    }
  }

  let needsLoad = false;
  async function loadData() {
    // The map has to be on screen to know what area to fetch; load when it comes back.
    if (S.tab !== "map") { needsLoad = true; return; }
    needsLoad = false;
    const token = ++loadToken;
    if (aborter) aborter.abort();
    aborter = new AbortController();
    const signal = aborter.signal;
    const m = modelById(S.model);
    stopPlay();
    if (isRadar()) return loadRadar(token, signal);
    if (useDetail()) return loadDetail(token, signal);
    return loadOpenMeteo(token, signal);
  }
  async function loadOpenMeteo(token, signal) {
    const m = modelById(S.model);
    showStatus(`Checking latest ${m.name} run…`);
    const meta = await getMeta(m);
    if (token !== loadToken) return;
    const runs = runList(meta);
    renderRunChips(runs, meta);
    const run = runs.find((r) => r.key === S.run) || runs[0];
    if (run.key !== S.run) S.run = run.key;
    const hours = horizon(m, meta);
    const ext = visibleExtent();
    const grid = makeGrid(ext, m);
    const key = [m.id, run.init, ext.join(","), grid.nx, grid.ny, hours].join("|");
    if (dataCache.has(key)) { useDataset(dataCache.get(key)); hideStatus(); return; }

    const latest = run.key === "latest";
    const base = latest ? "https://api.open-meteo.com/v1/forecast" : "https://single-runs-api.open-meteo.com/v1/forecast";
    const runParam = latest ? "" : "&run=" + isoHour(run.init);
    // Latest runs: ask for just the hours we want. Past runs (single-runs API) don't accept start/end
    // hours and always return the whole run; ask for a length if the API takes it, else trim here.
    let timeParam = latest ? `&start_hour=${isoHour(run.init)}&end_hour=${isoHour(run.init + hours * 3600)}` : `&forecast_hours=${hours + 1}`;
    const N = grid.lats.length, CH = 100;
    const used = usedToday();
    if (used + N > 9500) { showStatus(`Today's free allowance is nearly used (${used.toLocaleString()} of 10,000). Saved runs still open; new ones resume after 00Z.`, true); return; }
    if (used > 7000 && S.detail > 100) { S.detail = 100; store.set("detail", 100); return loadData(); }
    const chunks = [];
    for (let i = 0; i < N; i += CH) chunks.push([i, Math.min(N, i + CH)]);
    let done = 0, fresh = 0, failed = false;
    showStatus(`Loading ${m.name} ${zHour(run.init)} · ${N} points…`);
    const results = new Array(chunks.length);
    try {
      let next = 0;
      const worker = async () => {
        while (next < chunks.length) {
          const c = next++;
          const [a, b] = chunks[c];
          const url = `${base}?latitude=${grid.lats.slice(a, b).join(",")}&longitude=${grid.lons.slice(a, b).join(",")}&hourly=${VARS.join(",")}&models=${m.id}${runParam}${timeParam}${API_UNITS}`;
          let j;
          try { j = await fetchChunk(url, signal); }
          catch (e) {
            if (latest || !/forecast_hours/.test(e.message) || !/&forecast_hours=/.test(url)) throw e;
            timeParam = ""; // this API won't take a length: ask for the whole run and trim it here
            j = await fetchChunk(url.replace(/&forecast_hours=\d+/, ""), signal);
          }
          if (!j.__cached) fresh += b - a;
          results[c] = Array.isArray(j.body) ? j.body : [j.body];
          done++;
          if (token === loadToken && !failed) showStatus(`Loading ${m.name} ${zHour(run.init)} · ${Math.round((done / chunks.length) * 100)}%`);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      addUsage(fresh);
    } catch (e) {
      failed = true;
      if (signal.aborted || token !== loadToken) return;
      showStatus(`Couldn't load ${m.name} ${zHour(run.init)}: ${e.message}`, true);
      cur = null; draw(); return;
    }
    if (token !== loadToken) return;
    const ds = buildDataset(results.flat(), grid, m, { ...run, last: run.init + hours * 3600 }, meta);
    dataCache.set(key, ds);
    if (dataCache.size > 10) dataCache.delete(dataCache.keys().next().value);
    useDataset(ds);
    hideStatus();
  }

  // ---------- Forecast radar from NOAA (via this repo's data branch) ----------
  let radarManifest = null, radarManifestAt = 0;
  const radarManifests = {};
  async function getRadarManifest(force) {
    const src = radarSrc(), c = radarManifests[src.dir];
    if (!force && c && Date.now() - c.at < 3 * 60e3) return c.v;
    const r = await fetch(RADAR_BASE + src.dir + "manifest.json?cb=" + Math.floor(Date.now() / 60e3), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "this layer is still being built for the first time; check back in about 30 minutes" : "HTTP " + r.status);
    const v = await r.json();
    radarManifests[src.dir] = { at: Date.now(), v };
    return v;
  }
  async function gunzip(url, signal) {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    if (typeof DecompressionStream === "undefined") throw new Error("this browser can't unpack radar files (needs iOS 16.4 or later)");
    const stream = r.body.pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function loadRadar(token, signal) {
    const src = radarSrc();
    if (src.kind === "global") return loadGlobalRadar(token, signal, src);
    const m = modelById(HRRR);
    showStatus("Checking latest HRRR radar run…");
    let man;
    try { man = await getRadarManifest(); } catch (e) { if (token === loadToken) { showStatus("Radar isn't available: " + e.message, true); cur = null; draw(); } return; }
    if (token !== loadToken) return;
    if (!man.runs || !man.runs.length) { showStatus("The radar layer has no runs yet; check back soon.", true); return; }
    const runs = man.runs.map((r, i) => ({ key: i === 0 ? "latest" : String(r.init), init: r.init, info: r }));
    renderRunChips(runs, { every: 1, guessed: false });
    $("modelNote").textContent = src.note;
    const run = runs.find((r) => r.key === S.run) || runs[0];
    if (run.key !== S.run) { S.run = run.key; renderRunChips(runs, { every: 1, guessed: false }); $("modelNote").textContent = src.note; }
    const info = run.info, T = info.hours + 1;
    const [D0, A0, D1, A1] = man.domain;
    const ext = visibleExtent();
    const fine = ext[2] - ext[0] <= 9;
    const key = ["radar", info.id, info.hours, fine ? ext.join(",") : "conus"].join("|");
    if (dataCache.has(key)) { useDataset(dataCache.get(key)); hideStatus(); return; }
    let grid, frames;
    try {
      if (fine) {
        const deg = man.tile.deg, px = man.tile.px, res = man.tile.res;
        const tlon0 = Math.max(D0, D0 + Math.floor((ext[0] - D0) / deg) * deg), tlon1 = Math.min(D1, D0 + Math.ceil((ext[2] - D0) / deg) * deg);
        const tlat0 = Math.max(A0, A0 + Math.floor((ext[1] - A0) / deg) * deg), tlat1 = Math.min(A1, A0 + Math.ceil((ext[3] - A0) / deg) * deg);
        if (tlon1 <= tlon0 || tlat1 <= tlat0) throw new Error("this area is outside HRRR's coverage");
        const ntx = (tlon1 - tlon0) / deg, nty = (tlat1 - tlat0) / deg, W2 = ntx * px, H2 = nty * px;
        frames = []; for (let t = 0; t < T; t++) frames.push(new Uint8Array(W2 * H2));
        const want = [];
        for (let ty = 0; ty < nty; ty++) for (let tx = 0; tx < ntx; tx++) {
          const lat = tlat1 - (ty + 1) * deg, lon = tlon0 + tx * deg, name = lat + "_" + lon;
          if (info.tiles.includes(name)) want.push([name, tx, ty]);
        }
        let done = 0;
        showStatus(`Loading HRRR radar ${zHour(info.init)}…`);
        await Promise.all(want.map(async ([name, tx, ty]) => {
          const buf = await gunzip(`${RADAR_BASE}runs/${info.id}/t_${name}.bin.gz?h=${info.hours}`, signal);
          for (let t = 0; t < T; t++) {
            const f = frames[t], o = t * px * px;
            for (let r = 0; r < px; r++) f.set(buf.subarray(o + r * px, o + (r + 1) * px), (ty * px + r) * W2 + tx * px);
          }
          done++; if (token === loadToken) showStatus(`Loading HRRR radar ${zHour(info.init)} · ${Math.round((done / want.length) * 100)}%`);
        }));
        grid = { w: tlon0, e: tlon1, s: tlat0, n: tlat1, nx: W2, ny: H2, res };
      } else {
        showStatus(`Loading HRRR radar ${zHour(info.init)} (whole US)…`);
        const buf = await gunzip(`${RADAR_BASE}runs/${info.id}/conus.bin.gz?h=${info.hours}`, signal);
        const cw = man.coarse.w, chh = man.coarse.h;
        frames = []; for (let t = 0; t < T; t++) frames.push(buf.subarray(t * cw * chh, (t + 1) * cw * chh));
        grid = { w: D0, e: D1, s: A0, n: A1, nx: cw, ny: chh, res: man.coarse.res };
      }
    } catch (e) {
      if (signal.aborted || token !== loadToken) return;
      showStatus("Couldn't load the radar: " + e.message, true); cur = null; draw(); return;
    }
    if (token !== loadToken) return;
    const times = []; for (let t = 0; t < T; t++) times.push(info.init + t * 3600);
    const ds = { radar: true, grid, frames, times, idx: times.map((_, i) => i), vals: {}, model: m, run: { key: run.key, init: info.init }, guessed: false };
    dataCache.set(key, ds);
    if (dataCache.size > 10) dataCache.delete(dataCache.keys().next().value);
    useDataset(ds);
    hideStatus();
  }
  // GFS / ECMWF: 30° tiles on the models' 0.25° point grid; one file per tile holds every step.
  async function loadGlobalRadar(token, signal, src) {
    const m = modelById(S.model);
    showStatus(`Checking latest ${m.name} ${src.label.toLowerCase()} run…`);
    let man;
    try { man = await getRadarManifest(); } catch (e) { if (token === loadToken) { showStatus(`${m.name} ${src.label.toLowerCase()} isn't available: ${e.message}`, true); cur = null; draw(); } return; }
    if (token !== loadToken) return;
    if (!man.runs || !man.runs.length) { showStatus("This layer has no runs yet; check back soon.", true); return; }
    const runs = man.runs.map((r, i) => ({ key: i === 0 ? "latest" : String(r.init), init: r.init, info: r }));
    const every = runs.length > 1 ? Math.round((runs[0].init - runs[1].init) / 3600) : 6;
    const run = runs.find((r) => r.key === S.run) || runs[0];
    S.run = run.key;
    renderRunChips(runs, { every, guessed: false });
    $("modelNote").textContent = src.note;
    const info = run.info, g = man.grid, T = info.steps.length;
    const ext = visibleExtent();
    const west = Math.max(-180, ext[0]), east = Math.min(180, ext[2]);
    const tw0 = -180 + Math.floor((west + 180) / g.tile) * g.tile, tw1 = -180 + Math.ceil((east + 180) / g.tile) * g.tile;
    const tn1 = 90 - Math.floor((90 - Math.min(90, ext[3])) / g.tile) * g.tile, tn0 = 90 - Math.ceil((90 - Math.max(-90, ext[1])) / g.tile) * g.tile;
    const ntx = Math.max(1, (tw1 - tw0) / g.tile), nty = Math.max(1, (tn1 - tn0) / g.tile), px = g.px;
    const key = [src.dir, info.id, tw0, tw1, tn0, tn1].join("|");
    if (dataCache.has(key)) { useDataset(dataCache.get(key)); hideStatus(); return; }
    const W2 = ntx * px, H2 = nty * px;
    const frames = []; for (let t = 0; t < T; t++) frames.push(new Uint8Array(W2 * H2));
    const want = [];
    for (let ty = 0; ty < nty; ty++) for (let tx = 0; tx < ntx; tx++) {
      const name = (tn1 - ty * g.tile) + "_" + (tw0 + tx * g.tile);
      if (info.tiles.includes(name)) want.push([name, tx, ty]);
    }
    try {
      let done = 0;
      showStatus(`Loading ${m.name} ${zHour(info.init)}…`);
      await Promise.all(want.map(async ([name, tx, ty]) => {
        const buf = await gunzip(`${RADAR_BASE}${src.dir}runs/${info.id}/t_${name}.bin.gz`, signal);
        for (let t = 0; t < T; t++) {
          const f = frames[t], o = t * px * px;
          for (let r = 0; r < px; r++) f.set(buf.subarray(o + r * px, o + (r + 1) * px), (ty * px + r) * W2 + tx * px);
        }
        done++; if (token === loadToken) showStatus(`Loading ${m.name} ${zHour(info.init)} · ${Math.round((done / want.length) * 100)}%`);
      }));
    } catch (e) {
      if (signal.aborted || token !== loadToken) return;
      showStatus(`Couldn't load ${m.name}: ${e.message}`, true); cur = null; draw(); return;
    }
    if (token !== loadToken) return;
    // Points sit at multiples of 0.25°, so each cell is centred on its point.
    const grid = { w: tw0 - g.res / 2, e: tw0 + ntx * g.tile - g.res / 2, n: tn1 + g.res / 2, s: tn1 - nty * g.tile + g.res / 2, nx: W2, ny: H2, res: g.res };
    const times = info.steps.map((h) => info.init + h * 3600);
    const ds = { radar: true, grid, frames, times, idx: times.map((_, i) => i), vals: {}, model: m, run: { key: run.key, init: info.init }, guessed: false };
    dataCache.set(key, ds);
    if (dataCache.size > 10) dataCache.delete(dataCache.keys().next().value);
    useDataset(ds);
    hideStatus();
  }
  // Blend reflectivity between the four nearest points; take the type from the nearest one.
  const dbzOf = (c) => (c ? ((c - 1) % 80) + 5 : 0);
  function radarSmooth(frame, g, lon, lat) {
    let x = lon; if (x < g.w) x += 360; else if (x >= g.w + 360) x -= 360;
    const fx = (x - g.w) / g.res - 0.5, fy = (g.n - lat) / g.res - 0.5;
    const i0 = Math.floor(fx), j0 = Math.floor(fy);
    if (i0 < -1 || j0 < -1 || i0 >= g.nx || j0 >= g.ny) return 0;
    const at = (i, j) => (i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : frame[j * g.nx + i]);
    const tx = fx - i0, ty = fy - j0;
    const z = dbzOf(at(i0, j0)) * (1 - tx) * (1 - ty) + dbzOf(at(i0 + 1, j0)) * tx * (1 - ty) + dbzOf(at(i0, j0 + 1)) * (1 - tx) * ty + dbzOf(at(i0 + 1, j0 + 1)) * tx * ty;
    if (z < 5) return 0;
    let near = at(Math.round(fx), Math.round(fy));
    if (!near) near = at(i0, j0) || at(i0 + 1, j0) || at(i0, j0 + 1) || at(i0 + 1, j0 + 1);
    const type = near ? Math.floor((near - 1) / 80) : 0;
    return 1 + type * 80 + Math.min(74, Math.floor(z - 5));
  }
  // ---------- Colorado full-detail maps ----------
  const detailManifests = {};
  async function getDetailManifest(force) {
    const src = DETAIL[S.model], c = detailManifests[src.dir];
    if (!force && c && Date.now() - c.at < 3 * 60e3) return c.v;
    const r = await fetch(RADAR_BASE + src.dir + "manifest.json?cb=" + Math.floor(Date.now() / 60e3), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "the full-detail maps are still being built for the first time" : "HTTP " + r.status);
    const v = await r.json();
    detailManifests[src.dir] = { at: Date.now(), v };
    return v;
  }
  // Frames are decoded only when shown (a full HRRR run would be ~90 MB as numbers).
  function lazyFrames(raw, spec, n, T) {
    const cache = new Map();
    const get = (t) => {
      if (cache.has(t)) return cache.get(t);
      const src = spec.dtype === "u1" ? raw.subarray(t * n, (t + 1) * n) : new Uint16Array(raw.buffer, raw.byteOffset + t * n * 2, n);
      const out = new Float32Array(n);
      for (let p = 0; p < n; p++) { const q = src[p]; out[p] = q === spec.missing ? NaN : q * spec.scale + spec.offset; }
      cache.set(t, out); if (cache.size > 8) cache.delete(cache.keys().next().value);
      return out;
    };
    return new Proxy({ length: T }, { get: (o, k) => (k === "length" ? T : typeof k === "string" && /^\d+$/.test(k) ? get(+k) : o[k]) });
  }
  async function loadDetail(token, signal) {
    const src = DETAIL[S.model], m = modelById(S.model);
    showStatus(`Checking latest ${m.name} run…`);
    let man;
    try { man = await getDetailManifest(); }
    catch (e) {
      // Fall back to Open-Meteo if the detail layer isn't there.
      if (token !== loadToken) return;
      console.warn("Detail maps unavailable:", e.message);
      return loadOpenMeteo(token, signal);
    }
    if (token !== loadToken) return;
    if (!man.runs || !man.runs.length) return loadOpenMeteo(token, signal);
    const runs = man.runs.map((r, i) => ({ key: i === 0 ? "latest" : String(r.init), init: r.init, info: r }));
    const every = runs.length > 1 ? Math.max(1, Math.round((runs[0].init - runs[runs.length - 1].init) / 3600 / (runs.length - 1))) : 1;
    const run = runs.find((r) => r.key === S.run) || runs[0];
    S.run = run.key;
    renderRunChips(runs, { every, guessed: false });
    $("modelNote").textContent = src.note;
    const info = run.info, g = man.grid, T = info.steps.length, n = g.nx * g.ny;
    const key = ["detail", src.dir, info.id, T].join("|");
    if (dataCache.has(key)) { useDataset(dataCache.get(key)); hideStatus(); return; }
    showStatus(`Loading ${m.name} ${zHour(info.init)} (full detail)…`);
    const vals = {};
    try {
      await Promise.all(["temp", "precip", "snow"].map(async (name) => {
        const raw = await gunzip(`${RADAR_BASE}${src.dir}runs/${info.id}/${name}.bin.gz?s=${T}`, signal);
        vals[name] = lazyFrames(raw, man.fields[name], n, T);
      }));
    } catch (e) {
      if (signal.aborted || token !== loadToken) return;
      showStatus(`Couldn't load ${m.name} detail: ${e.message}`, true); cur = null; draw(); return;
    }
    if (token !== loadToken) return;
    const grid = { w: g.lon0, n: g.lat0, e: g.lon0 + (g.nx - 1) * g.d, s: g.lat0 - (g.ny - 1) * g.d, nx: g.nx, ny: g.ny };
    const times = info.steps.map((h) => info.init + h * 3600);
    const ds = { grid, times, vals, idx: times.map((_, i) => i), model: m, run: { key: run.key, init: info.init }, guessed: false, detail: true };
    dataCache.set(key, ds);
    if (dataCache.size > 10) dataCache.delete(dataCache.keys().next().value);
    useDataset(ds);
    hideStatus();
  }

  function radarAt(frame, g, lon, lat) {
    let x = lon; if (x < g.w) x += 360; else if (x >= g.w + 360) x -= 360;
    const c = Math.floor((x - g.w) / g.res), r = Math.floor((g.n - lat) / g.res);
    if (c < 0 || r < 0 || c >= g.nx || r >= g.ny) return 0;
    return frame[r * g.nx + c];
  }

  function buildDataset(locs, grid, m, run, meta) {
    const times = (locs[0] && locs[0].hourly && locs[0].hourly.time) || [];
    const T = times.length, P = grid.nx * grid.ny;
    const vals = {};
    for (const f of FIELDS) {
      const arrs = []; for (let t = 0; t < T; t++) arrs.push(new Float32Array(P).fill(NaN));
      let any = false;
      for (let p = 0; p < P && p < locs.length; p++) {
        const s = locs[p].hourly && locs[p].hourly[f.v];
        if (!s) continue;
        for (let t = 0; t < T; t++) { const v = s[t]; if (v != null) { arrs[t][p] = v; any = true; } }
      }
      if (f.accum) {
        // Running total from the start of the run (the value at the start hour belongs to the hour before it).
        for (let p = 0; p < P; p++) {
          let sum = 0;
          for (let t = 0; t < T; t++) {
            const v = arrs[t][p];
            if (times[t] <= run.init) { arrs[t][p] = Number.isNaN(v) ? NaN : 0; continue; }
            if (Number.isNaN(v)) { arrs[t][p] = NaN; sum = NaN; } else { sum += v; arrs[t][p] = sum; }
          }
        }
      }
      vals[f.id] = any ? arrs : null;
    }
    const step = Math.max(m.step, meta.step || 1) * 3600;
    const idx = [];
    times.forEach((t, i) => { if (t >= run.init && (!run.last || t <= run.last) && (t - run.init) % step === 0) idx.push(i); });
    return { grid, times, vals, idx, model: m, run, guessed: !!meta.guessed };
  }

  function useDataset(ds) {
    cur = ds;
    const sl = $("slider");
    sl.max = Math.max(0, ds.idx.length - 1);
    // Keep the same valid time if we can; otherwise the step closest to now.
    let k = -1;
    if (S.validTime != null) k = ds.idx.findIndex((i) => ds.times[i] === S.validTime);
    if (k < 0) {
      const now = Date.now() / 1000; let best = Infinity;
      ds.idx.forEach((i, j) => { const d = Math.abs(ds.times[i] - now); if (d < best) { best = d; k = j; } });
      const f0 = fieldById(S.field);
      if ((f0.accum || f0.derived) && k === 0 && ds.idx.length > 1) k = 1;
    }
    sl.value = Math.max(0, k);
    renderTicks();
    onTime();
  }

  // ---------- Painting ----------
  let fieldCanvas = null;
  function colorFor(f, v) {
    const b = f.bands;
    if (v < b[0][0]) return f.clear ? null : b[0][1];
    let lo = 0, hi = b.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b[mid][0] <= v) lo = mid; else hi = mid - 1; }
    return b[lo][1];
  }
  function sampleAt(arr, g, lon, lat) {
    let x = lon; if (x < g.w) x += 360; if (x > g.e && x - 360 >= g.w) x -= 360;
    const fi = ((x - g.w) / (g.e - g.w)) * (g.nx - 1), fj = ((g.n - lat) / (g.n - g.s)) * (g.ny - 1);
    if (!(fi >= 0 && fj >= 0 && fi <= g.nx - 1 && fj <= g.ny - 1)) return NaN;
    const i0 = Math.floor(fi), j0 = Math.floor(fj), i1 = Math.min(i0 + 1, g.nx - 1), j1 = Math.min(j0 + 1, g.ny - 1);
    const tx = fi - i0, ty = fj - j0, nx = g.nx;
    const v = [arr[j0 * nx + i0], arr[j0 * nx + i1], arr[j1 * nx + i0], arr[j1 * nx + i1]];
    const w = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
    let s = 0, ws = 0;
    for (let q = 0; q < 4; q++) if (!Number.isNaN(v[q])) { s += v[q] * w[q]; ws += w[q]; }
    return ws > 0.25 ? s / ws : NaN;
  }
  // Precip type for any Open-Meteo model: average rate over the last step, split into rain / snow / mix
  // by how much of it fell as snow (Open-Meteo snowfall is snow depth; water is about 1/7 of it).
  // Shown radar-style with Z = 200 R^1.6 so it reads like the radar layers.
  let ptCache = null;
  function ptypeGrid(j) {
    if (!cur || cur.radar || j < 1) return null;
    if (ptCache && ptCache.ds === cur && ptCache.j === j) return ptCache;
    const P = cur.vals.precip, Sn = cur.vals.snow, Tm = cur.vals.temp;
    if (!P) return null;
    const i = cur.idx[j], i0 = cur.idx[j - 1], hrs = Math.max(1, (cur.times[i] - cur.times[i0]) / 3600);
    const n = cur.grid.nx * cur.grid.ny, dbz = new Float32Array(n), typ = new Uint8Array(n), rate = new Float32Array(n);
    const Pi = P[i], Pi0 = P[i0], Si = Sn && Sn[i], Si0 = Sn && Sn[i0], Ti = Tm && Tm[i];
    for (let p = 0; p < n; p++) {
      const pr = (Pi[p] - Pi0[p]) / hrs; // in/h
      rate[p] = pr;
      if (Number.isNaN(pr)) { dbz[p] = NaN; continue; }
      const mm = pr * 25.4;
      dbz[p] = mm >= 0.1 ? 10 * Math.log10(200 * Math.pow(mm, 1.6)) : 0;
      let frac = NaN;
      // Open-Meteo snowfall is ~7:1 snow-to-water; the detail maps use 10:1.
      // Very light totals are too coarse in the stored data to split reliably; use temperature then.
      if (Si && pr > 0 && !(cur.detail && pr * hrs < 0.03)) { const sw = (Si[p] - Si0[p]) / hrs / (cur.detail ? 10 : 7); frac = sw / pr; }
      if (Number.isNaN(frac) && Ti) { const t = Ti[p]; frac = t <= 32 ? 1 : t >= 37 ? 0 : 0.5; }
      typ[p] = frac >= 0.66 ? 1 : frac > 0.25 ? 2 : 0;
    }
    ptCache = { ds: cur, j, dbz, typ, rate };
    return ptCache;
  }
  function nearestCell(g, lon, lat) {
    let x = lon; if (x < g.w) x += 360; if (x > g.e && x - 360 >= g.w) x -= 360;
    const i = Math.round(((x - g.w) / (g.e - g.w)) * (g.nx - 1)), j = Math.round(((g.n - lat) / (g.n - g.s)) * (g.ny - 1));
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : j * g.nx + i;
  }
  function paintField() {
    if (!cur || !pix) return null;
    if (S.field === "ptype" && !cur.radar) {
      const pg = ptypeGrid(+$("slider").value);
      if (!pg) return null;
      const fw = pix.fw, fh = pix.fh, g = cur.grid;
      if (!fieldCanvas || fieldCanvas.width !== fw || fieldCanvas.height !== fh) { fieldCanvas = document.createElement("canvas"); fieldCanvas.width = fw; fieldCanvas.height = fh; }
      const fx = fieldCanvas.getContext("2d"), img = fx.createImageData(fw, fh), d = img.data;
      for (let p = 0, n = fw * fh; p < n; p++) {
        const lon = pix[p * 2], lat = pix[p * 2 + 1];
        const z = sampleAt(pg.dbz, g, lon, lat);
        if (!(z >= 5)) continue;
        const c = nearestCell(g, lon, lat);
        if (c < 0) continue;
        const code = 1 + pg.typ[c] * 80 + Math.min(74, Math.floor(z - 5)), k = p * 4, q = code * 4;
        d[k] = RADAR_LUT[q]; d[k + 1] = RADAR_LUT[q + 1]; d[k + 2] = RADAR_LUT[q + 2]; d[k + 3] = RADAR_LUT[q + 3];
      }
      fx.putImageData(img, 0, 0);
      return fieldCanvas;
    }
    if (cur.radar) {
      const frame = cur.frames[cur.idx[+$("slider").value]];
      if (!frame) return null;
      const fw = pix.fw, fh = pix.fh, g = cur.grid;
      if (!fieldCanvas || fieldCanvas.width !== fw || fieldCanvas.height !== fh) { fieldCanvas = document.createElement("canvas"); fieldCanvas.width = fw; fieldCanvas.height = fh; }
      const fx = fieldCanvas.getContext("2d"), img = fx.createImageData(fw, fh), d = img.data;
      const smooth = g.res >= 0.1; // GFS/ECMWF (25 km) and the whole-US HRRR layer: blend between points
      for (let p = 0, n = fw * fh; p < n; p++) {
        const code = smooth ? radarSmooth(frame, g, pix[p * 2], pix[p * 2 + 1]) : radarAt(frame, g, pix[p * 2], pix[p * 2 + 1]);
        if (!code) continue;
        const k = p * 4, q = code * 4; d[k] = RADAR_LUT[q]; d[k + 1] = RADAR_LUT[q + 1]; d[k + 2] = RADAR_LUT[q + 2]; d[k + 3] = RADAR_LUT[q + 3];
      }
      fx.putImageData(img, 0, 0);
      return fieldCanvas;
    }
    const f = fieldById(S.field), set = cur.vals[f.id];
    if (!set) return null;
    const arr = set[cur.idx[+$("slider").value]];
    if (!arr) return null;
    const fw = pix.fw, fh = pix.fh;
    if (!fieldCanvas || fieldCanvas.width !== fw || fieldCanvas.height !== fh) { fieldCanvas = document.createElement("canvas"); fieldCanvas.width = fw; fieldCanvas.height = fh; }
    const fx = fieldCanvas.getContext("2d");
    const img = fx.createImageData(fw, fh), d = img.data, g = cur.grid;
    for (let p = 0, n = fw * fh; p < n; p++) {
      const v = sampleAt(arr, g, pix[p * 2], pix[p * 2 + 1]);
      if (Number.isNaN(v)) continue;
      const c = colorFor(f, v);
      if (!c) continue;
      const k = p * 4; d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = 215;
    }
    fx.putImageData(img, 0, 0);
    return fieldCanvas;
  }
  function draw() {
    if (!proj) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (baseCanvas) ctx.drawImage(baseCanvas, 0, 0);
    const fc = paintField();
    if (fc) { ctx.imageSmoothingEnabled = true; ctx.drawImage(fc, 0, 0, canvas.width, canvas.height); }
    if (lineCanvas) ctx.drawImage(lineCanvas, 0, 0);
    const f = fieldById(S.field);
    if (cur && !cur.radar && !f.derived && !cur.vals[f.id]) showStatus(`${cur.model.name} doesn't provide ${f.name.toLowerCase()}.`, true);
    else if ($("status").dataset.kind === "field") hideStatus();
    updateTip();
  }

  function renderLegend() {
    const f = fieldById(S.field), b = f.bands;
    if (f.noaa || f.derived) {
      const bar = (t) => { const cols = []; for (let l = 0; l <= 60; l += 5) cols.push(`<span style="background:rgb(${t.ramp[l].join(",")})"></span>`); return cols.join(""); };
      $("legend").innerHTML = RADAR_TYPES.map((t, i) => `<div style="flex:1"><div class="ticks" style="margin:0 0 3px;color:#e6edf7">${t.name}</div><div class="bar">${bar(t)}</div>${i === 0 ? '<div class="ticks"><span>5</span><span>35</span><span>65</span></div>' : '<div class="ticks"><span>&nbsp;</span></div>'}</div>`).join("") + '<span class="u">dBZ</span>';
      return;
    }
    const every = Math.ceil(b.length / 6);
    const ticks = b.filter((_, i) => i % every === 0).map((x) => `<span>${fmtTick(f, x[0])}</span>`).join("");
    $("legend").innerHTML = `<span class="u">${unitOf(f)}</span><div style="flex:1"><div class="bar">${b.map((x) => `<span style="background:rgb(${x[1].join(",")})"></span>`).join("")}</div><div class="ticks">${ticks}</div></div>`;
  }

  // ---------- Tap readout ----------
  function updateTip() {
    const tip = $("tip"), dot = $("dot");
    if (!S.point || !proj) { tip.hidden = dot.hidden = true; return; }
    const xy = proj([S.point.lon, S.point.lat]);
    if (!xy || xy[0] < 0 || xy[1] < 0 || xy[0] > W || xy[1] > H) { tip.hidden = dot.hidden = true; return; }
    dot.hidden = false; dot.style.left = xy[0] + "px"; dot.style.top = xy[1] + "px";
    const f = fieldById(S.field);
    let v = NaN;
    if (cur && cur.radar) {
      const c = radarAt(cur.frames[cur.idx[+$("slider").value]], cur.grid, S.point.lon, S.point.lat), rr = decodeRadar(c);
      tip.hidden = false;
      tip.style.left = Math.min(W - 60, Math.max(60, xy[0])) + "px"; tip.style.top = xy[1] + "px";
      tip.innerHTML = `${rr ? rr.dbz + " dBZ · " + rr.type : "No echo"}<small>${S.point.lat.toFixed(2)}, ${S.point.lon.toFixed(2)}</small>`;
      return;
    }
    if (f.derived && cur && !cur.radar) {
      const pg = ptypeGrid(+$("slider").value);
      let txt = "—";
      if (pg) {
        const r = sampleAt(pg.rate, cur.grid, S.point.lon, S.point.lat), c = nearestCell(cur.grid, S.point.lon, S.point.lat);
        const x = S.units === "si" ? r * 25.4 : r;
        txt = !(r > 0.002) ? "Dry" : `${S.units === "si" ? x.toFixed(1) : x.toFixed(2)} ${unitOf(f)} · ${["rain", "snow", "mix"][pg.typ[c] || 0]}`;
      }
      tip.hidden = false;
      tip.style.left = Math.min(W - 60, Math.max(60, xy[0])) + "px"; tip.style.top = xy[1] + "px";
      tip.innerHTML = `${txt}<small>${S.point.lat.toFixed(2)}, ${S.point.lon.toFixed(2)}</small>`;
      return;
    }
    if (cur && !cur.radar && cur.vals[f.id]) v = sampleAt(cur.vals[f.id][cur.idx[+$("slider").value]], cur.grid, S.point.lon, S.point.lat);
    tip.hidden = false;
    tip.style.left = Math.min(W - 60, Math.max(60, xy[0])) + "px"; tip.style.top = xy[1] + "px";
    tip.innerHTML = `${fmtVal(f, v)}<small>${S.point.lat.toFixed(2)}, ${S.point.lon.toFixed(2)}</small>`;
  }
  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    const ll = proj && proj.invert([e.clientX - r.left, e.clientY - r.top]);
    if (!ll) return;
    S.point = { lon: +wrapLon(ll[0]).toFixed(3), lat: +ll[1].toFixed(3) };
    store.set("point", S.point);
    updateTip();
  });

  // ---------- Timeline ----------
  function onTime() {
    const sl = $("slider");
    const p = sl.max > 0 ? (sl.value / sl.max) * 100 : 0;
    sl.style.setProperty("--p", p + "%");
    if (cur && cur.idx.length) {
      const t = cur.times[cur.idx[+sl.value]];
      S.validTime = t;
      const fh = Math.round((t - cur.run.init) / 3600);
      sl.setAttribute("aria-valuetext", `F${pad2(fh)}, valid ${localWhen(t)}`);
      $("sub").textContent = `Run ${runLong(cur.run.init)}${cur.guessed ? " (estimated)" : ""} · valid ${localWhen(t)} (${zHour(t)} ${dayShort(t)}) · F${pad2(fh)}`;
    }
    draw();
  }
  function renderTicks() {
    if (!cur || !cur.idx.length) { $("ticks").innerHTML = ""; return; }
    const n = cur.idx.length, k = Math.min(5, n);
    let html = "";
    for (let i = 0; i < k; i++) {
      const j = Math.round((i * (n - 1)) / Math.max(1, k - 1));
      const fh = Math.round((cur.times[cur.idx[j]] - cur.run.init) / 3600);
      html += `<span>F${fh >= 100 ? fh : pad2(fh)}</span>`;
    }
    $("ticks").innerHTML = html;
  }
  let playTimer = null;
  function stopPlay() {
    if (playTimer) clearInterval(playTimer); playTimer = null;
    $("playIcon").innerHTML = '<path d="M7 4l13 8-13 8z"/>';
    $("play").setAttribute("aria-label", "Play loop");
  }
  $("play").addEventListener("click", () => {
    if (playTimer) return stopPlay();
    if (!cur) return;
    $("playIcon").innerHTML = '<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>';
    $("play").setAttribute("aria-label", "Pause loop");
    playTimer = setInterval(() => {
      const sl = $("slider");
      const first = (fieldById(S.field).accum || fieldById(S.field).derived) && +sl.max > 0 ? 1 : 0;
      sl.value = +sl.value >= +sl.max ? first : +sl.value + 1;
      onTime();
    }, 450);
  });
  $("slider").addEventListener("input", () => { stopPlay(); onTime(); });
  $("prev").addEventListener("click", () => { stopPlay(); const sl = $("slider"); sl.value = Math.max(0, +sl.value - 1); onTime(); });
  $("next").addEventListener("click", () => { stopPlay(); const sl = $("slider"); sl.value = Math.min(+sl.max, +sl.value + 1); onTime(); });

  // ---------- Chips ----------
  function modelsForRegion(r) {
    const [lon, lat] = center(r.bbox);
    return MODELS.filter((m) => inBox(lon, lat, m.domain));
  }
  function chip(label, pressed, onClick, extra) {
    const b = document.createElement("button");
    b.className = "chip"; b.type = "button";
    b.setAttribute("aria-pressed", pressed ? "true" : "false");
    b.innerHTML = label; if (extra) b.title = extra;
    b.addEventListener("click", onClick);
    return b;
  }
  function renderFieldChips() {
    const box = $("fieldChips"); box.innerHTML = "";
    for (const f of FIELDS.filter((x) => !x.noaa || radarSrc())) box.appendChild(chip(f.noaa ? radarSrc().label : f.name, f.id === S.field, () => {
      const was = sourceKind();
      S.field = f.id; store.set("field", f.id); renderFieldChips(); renderHeader(); renderLegend();
      if (was !== sourceKind() && S.tab === "map") { S.run = "latest"; loadData(); } else draw();
      if (S.tab === "point") loadPoint();
    }));
  }
  function renderModelChips() {
    const box = $("modelChips"); box.innerHTML = "";
    const list = modelsForRegion(regionById(S.region));
    for (const m of list) box.appendChild(chip(`${m.name}${m.ai ? ' <span class="ai">AI</span>' : ""} <span class="km">${m.km} km</span>`, m.id === S.model, () => {
      if (m.id === S.model) return;
      S.model = m.id; S.run = "latest"; store.set("model", m.id);
      if (S.field === "radar" && !RADAR_SOURCES[m.id]) { S.field = "ptype"; store.set("field", S.field); renderLegend(); }
      renderFieldChips(); renderModelChips(); renderHeader(); loadData();
    }, `${m.org} · ${m.km} km grid`));
    const sel = box.querySelector('[aria-pressed="true"]'); if (sel) sel.scrollIntoView({ inline: "center", block: "nearest" });
  }
  function renderRunChips(runs, meta) {
    const box = $("runChips"); box.innerHTML = "";
    const today = new Date(runs[0].init * 1000).getUTCDate();
    for (const r of runs) {
      const d = new Date(r.init * 1000);
      const label = r.key === "latest" ? `${zHour(r.init)} · latest` : zHour(r.init) + (d.getUTCDate() !== today ? " " + dayShort(r.init) : "");
      box.appendChild(chip(label, r.key === S.run, () => {
        if (r.key === S.run) return;
        S.run = r.key; renderRunChips(runs, meta); loadData();
      }, runLong(r.init)));
    }
    const m = modelById(S.model);
    $("runLabel").textContent = `RUN · LAST 24 H${meta.guessed ? " · run time estimated" : ""}`;
    $("modelNote").textContent = `${m.org} · new run every ${meta.every} h`;
  }
  function renderHeader() {
    const m = modelById(S.model), f = fieldById(S.field), r = regionById(S.region);
    const fname = f.noaa && radarSrc() ? radarSrc().label : f.name;
    $("title").textContent = S.tab === "point" ? `${f.name} · all models` : `${m.name} · ${fname}`;
    $("res").textContent = S.tab === "point" ? "" : `${m.km} km`;
    $("regionName").textContent = r.name;
    $("favBtn").setAttribute("aria-pressed", S.favs.includes(r.id) ? "true" : "false");
  }

  // ---------- Regions ----------
  function setRegion(id) {
    S.region = id; store.set("region", id);
    const list = modelsForRegion(regionById(id));
    if (!list.some((m) => m.id === S.model)) {
      const b = regionById(id).bbox;
      const covers = (m) => !m.domain || (b[0] >= m.domain[0] && b[1] >= m.domain[1] && b[2] <= m.domain[2] && b[3] <= m.domain[3]);
      const pick = list.find((m) => m.id === "ncep_hrrr_conus" && covers(m)) || list.find((m) => m.domain && covers(m)) || list.find((m) => m.id === "ecmwf_ifs");
      S.model = pick.id; store.set("model", S.model); S.run = "latest";
    }
    if (S.field === "radar" && !radarSrc()) { S.field = "ptype"; store.set("field", S.field); renderLegend(); }
    S.point = null; store.set("point", null);
    renderHeader(); renderFieldChips(); renderModelChips(); setupProjection(); cur = null; draw(); loadData();
    if (S.tab === "point") loadPoint();
  }
  function renderRegionList(q) {
    q = (q || "").trim().toLowerCase();
    const match = (r) => !q || r.name.toLowerCase().includes(q) || (r.short || "").toLowerCase() === q;
    const groups = [["Favorites", REGIONS.filter((r) => S.favs.includes(r.id))], ["Local", REGIONS.filter((r) => r.group === "Local")], ["United States", REGIONS.filter((r) => r.group === "United States")], ["US states", REGIONS.filter((r) => r.group === "US states")], ["World regions", REGIONS.filter((r) => r.group === "World regions")]];
    let html = "";
    for (const [name, list] of groups) {
      const items = list.filter(match);
      if (!items.length) continue;
      html += `<div class="group"><h3>${name}</h3><div class="grid-list">${items.map((r) => `<button data-r="${r.id}" ${r.id === S.region ? 'aria-current="true"' : ""}>${r.name}</button>`).join("")}</div></div>`;
    }
    const near = q ? "" : '<button class="wide-btn" id="nearBtn" type="button">Use my location (small area around you)</button>';
    $("regionList").innerHTML = near + (html || '<p class="note">No matches.</p>');
  }
  $("regionList").addEventListener("click", (e) => {
    if (e.target.closest("#nearBtn")) return useMyLocation();
    const b = e.target.closest("[data-r]"); if (!b) return;
    $("regionSheet").close(); setRegion(b.dataset.r);
  });
  $("regionSearch").addEventListener("input", (e) => renderRegionList(e.target.value));
  function useMyLocation() {
    const btn = $("nearBtn");
    if (!navigator.geolocation) { btn.textContent = "Location isn't available on this device"; return; }
    btn.textContent = "Finding you…";
    navigator.geolocation.getCurrentPosition((pos) => {
      const lat = +pos.coords.latitude.toFixed(2), lon = +pos.coords.longitude.toFixed(2);
      const near = { id: "near", name: "Near me", short: "Near me", group: "Local", bbox: [+(lon - 0.8).toFixed(2), +(lat - 0.55).toFixed(2), +(lon + 0.8).toFixed(2), +(lat + 0.55).toFixed(2)] };
      const i = REGIONS.findIndex((r) => r.id === "near");
      if (i >= 0) REGIONS.splice(i, 1);
      REGIONS.unshift(near); store.set("near", near);
      $("regionSheet").close(); setRegion("near");
    }, () => { btn.textContent = "Couldn't get your location. Check Settings › Privacy › Location Services for Safari."; }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  }
  function openRegions() { $("regionSearch").value = ""; renderRegionList(""); $("regionSheet").showModal(); }
  $("regionBtn").addEventListener("click", openRegions);
  $("favBtn").addEventListener("click", () => {
    const id = S.region;
    S.favs = S.favs.includes(id) ? S.favs.filter((x) => x !== id) : [...S.favs, id];
    store.set("favs", S.favs); renderHeader();
  });
  document.querySelectorAll("dialog").forEach((d) => {
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  });

  // ---------- Settings ----------
  function renderSettings() {
    document.querySelectorAll(".seg[data-setting]").forEach((seg) => {
      const k = seg.dataset.setting;
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v) === String(S[k]) ? "true" : "false"));
    });
    $("usage").textContent = usageText();
  }
  document.querySelectorAll(".seg[data-setting]").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const k = seg.dataset.setting, v = k === "units" ? b.dataset.v : +b.dataset.v;
    if (S[k] === v) return;
    S[k] = v; store.set(k, v); renderSettings();
    if (k === "units") { renderLegend(); onTime(); if (S.tab === "point") loadPoint(); }
    else { loadData(); if (k === "days" && S.tab === "point") loadPoint(); }
  }));
  $("setBtn").addEventListener("click", () => { renderSettings(); $("setSheet").showModal(); });
  $("clearCache").addEventListener("click", async () => {
    dataCache.clear(); pointCache.clear();
    try { await caches.delete("sd-runs"); } catch (e) {}
    $("clearCache").textContent = "Cleared";
    setTimeout(() => ($("clearCache").textContent = "Clear saved map data"), 1500);
  });

  // ---------- Point view ----------
  const pointCache = new Map();
  async function loadPoint() {
    const f = fieldById(S.field === "radar" || S.field === "ptype" ? "precip" : S.field);
    const r = regionById(S.region);
    const pt = S.point || { lon: +center(r.bbox)[0].toFixed(3), lat: +center(r.bbox)[1].toFixed(3) };
    const list = MODELS.filter((m) => inBox(pt.lon, pt.lat, m.domain));
    $("ptTitle").textContent = `${f.name} · ${S.point ? pt.lat.toFixed(2) + ", " + pt.lon.toFixed(2) : r.name + " (center)"}`;
    $("ptSub").textContent = (S.point ? "Spot you tapped on the map." : "Tap the map to choose a spot.") + (S.field === "radar" || S.field === "ptype" ? " Radar and precip type have no point view, so this shows total precip." : "");
    const days = Math.min(16, S.days);
    const key = [f.v, pt.lat, pt.lon, days, Math.floor(Date.now() / 1800e3)].join("|");
    let j = pointCache.get(key);
    if (!j) {
      $("ptChart").innerHTML = '<p class="note">Loading…</p>';
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${pt.lat}&longitude=${pt.lon}&hourly=${f.v}&models=${list.map((m) => m.id).join(",")}&forecast_days=${days}${API_UNITS}`;
        const res = await fetch(url);
        j = await res.json();
        if (!res.ok) throw new Error(j.reason || res.status);
        pointCache.set(key, j); addUsage(1);
      } catch (e) {
        $("ptChart").innerHTML = `<p class="note">Couldn't load the point forecast: ${e.message}</p>`; return;
      }
    }
    drawPointChart(j, list, f);
  }
  function drawPointChart(j, list, f) {
    const times = j.hourly.time, now = Date.now() / 1000;
    const start = times.findIndex((t) => t >= now - 3600);
    const series = [];
    list.forEach((m) => {
      const raw = j.hourly[`${f.v}_${m.id}`] || (list.length === 1 ? j.hourly[f.v] : null);
      if (!raw || !raw.some((v) => v != null)) return;
      let sum = 0;
      const pts = [];
      for (let i = Math.max(0, start); i < times.length; i++) {
        let v = raw[i];
        if (f.accum) { if (v != null) sum += v; v = raw.slice(i).some((x) => x != null) ? sum : null; }
        if (v != null) pts.push([times[i], S.units === "si" ? f.si(v) : v]);
      }
      if (pts.length) series.push({ m, pts, color: m.id === "ncep_nbm_conus" ? "#ffffff" : LINE_COLORS[MODELS.indexOf(m) % LINE_COLORS.length], blend: m.id === "ncep_nbm_conus" });
    });
    if (!series.length) { $("ptChart").innerHTML = '<p class="note">No model provides this field here.</p>'; $("ptLegend").innerHTML = ""; $("ptTotals").innerHTML = ""; return; }
    const w = Math.max(260, $("ptChart").clientWidth || 320), h = 220, L = 34, R = 6, T = 8, B = 22;
    const t0 = Math.min(...series.map((s) => s.pts[0][0])), t1 = Math.max(...series.map((s) => s.pts[s.pts.length - 1][0]));
    let lo = Math.min(...series.flatMap((s) => s.pts.map((p) => p[1]))), hi = Math.max(...series.flatMap((s) => s.pts.map((p) => p[1])));
    if (f.accum || f.clear) lo = Math.min(0, lo);
    if (hi - lo < 1e-6) hi = lo + 1;
    const padv = (hi - lo) * 0.06; hi += padv; if (!(f.accum || f.clear)) lo -= padv;
    const X = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (w - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
    let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${f.name} forecast lines by model" style="display:block">`;
    for (let k = 0; k <= 4; k++) {
      const v = lo + ((hi - lo) * k) / 4, y = Y(v);
      svg += `<line x1="${L}" x2="${w - R}" y1="${y}" y2="${y}" stroke="#1e2a44"/><text x="${L - 4}" y="${y + 3}" fill="#9fb0cc" font-size="10" text-anchor="end">${Math.abs(hi - lo) < 3 ? v.toFixed(2) : Math.round(v)}</text>`;
    }
    const d0 = new Date(t0 * 1000); d0.setHours(24, 0, 0, 0);
    for (let t = d0.getTime() / 1000; t < t1; t += 86400) {
      const x = X(t);
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${h - B}" stroke="#1e2a44"/><text x="${x + 3}" y="${h - 6}" fill="#9fb0cc" font-size="10">${new Date(t * 1000).toLocaleDateString([], { weekday: "short" })}</text>`;
    }
    // The National Blend of Models is drawn last, thick and white with a dark edge, so it stands out.
    const ordered = [...series.filter((s) => !s.blend), ...series.filter((s) => s.blend)];
    for (const s of ordered) {
      const pts = s.pts.map((p) => X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join(" ");
      if (s.blend) svg += `<polyline fill="none" stroke="#0b1220" stroke-width="6.5" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/><polyline fill="none" stroke="#ffffff" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>`;
      else svg += `<polyline fill="none" stroke="${s.color}" stroke-width="1.6" stroke-opacity=".85" stroke-linejoin="round" points="${pts}"/>`;
    }
    svg += "</svg>";
    $("ptChart").innerHTML = svg;
    $("ptLegend").innerHTML = [...series.filter((s) => s.blend), ...series.filter((s) => !s.blend)].map((s) => s.blend
      ? `<span style="font-weight:700"><i style="background:#fff;height:5px;width:18px;box-shadow:0 0 0 1.5px #0b1220"></i>NBM (blend)</span>`
      : `<span><i style="background:${s.color}"></i>${s.m.name}</span>`).join("");
    const u = unitOf(f), fmt = (x) => (f.id === "precip" && S.units === "us" ? x.toFixed(2) : x < 10 && f.accum ? x.toFixed(1) : Math.round(x)) + (u === "%" ? "%" : " " + u);
    if (f.accum) {
      $("ptTotTitle").textContent = "Total by end of each model's run";
      $("ptTotals").innerHTML = [...series.filter((s) => s.blend), ...series.filter((s) => !s.blend)].map((s) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${s.color};margin-right:8px"></i>${s.blend ? "<b>NBM (blend)</b>" : s.m.name}</td><td>${fmt(s.pts[s.pts.length - 1][1])}</td></tr>`).join("");
    } else {
      $("ptTotTitle").textContent = "High / low over the period";
      $("ptTotals").innerHTML = [...series.filter((s) => s.blend), ...series.filter((s) => !s.blend)].map((s) => { const v = s.pts.map((p) => p[1]); return `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${s.color};margin-right:8px"></i>${s.blend ? "<b>NBM (blend)</b>" : s.m.name}</td><td>${fmt(Math.max(...v))} / ${fmt(Math.min(...v))}</td></tr>`; }).join("");
    }
  }

  // ---------- Tabs ----------
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    const tab = t.dataset.tab;
    if (tab === "regions") return openRegions();
    S.tab = tab;
    document.querySelectorAll(".tab").forEach((x) => (x.dataset.tab === tab ? x.setAttribute("aria-current", "page") : x.removeAttribute("aria-current")));
    const map = tab === "map";
    renderHeader();
    $("mapView").hidden = !map; $("timeRow").hidden = !map; $("pointView").hidden = map;
    ["runChips", "runLabel", "modelChips", "modelLabel"].forEach((id) => ($(id).hidden = !map));
    if (map) { setupProjection(); if (needsLoad || !cur) loadData(); else onTime(); } else { stopPlay(); $("sub").textContent = "Latest run of every model that covers this spot"; loadPoint(); }
  }));

  // ---------- Status ----------
  function showStatus(msg, err) { const s = $("status"); s.textContent = msg; s.hidden = false; s.classList.toggle("err", !!err); s.dataset.kind = err && /provide/.test(msg) ? "field" : ""; }
  function hideStatus() { $("status").hidden = true; $("status").dataset.kind = ""; }

  // ---------- Start ----------
  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (S.tab === "map") { setupProjection(); draw(); } }, 120);
  }).observe(mapEl);

  // When the app comes back to the front, pick up a newer run if one is out.
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || S.run !== "latest" || !cur) return;
    if (useDetail()) {
      try { const man = await getDetailManifest(true); if (man.runs[0] && (man.runs[0].init > cur.run.init || man.runs[0].steps.length > cur.times.length) && S.run === "latest") loadData(); } catch (e) {}
      return;
    }
    if (isRadar()) {
      try { const man = await getRadarManifest(true); if (man.runs[0] && (man.runs[0].init > cur.run.init || (man.runs[0].hours && man.runs[0].hours + 1 > cur.times.length && S.run === "latest"))) loadData(); } catch (e) {}
      return;
    }
    const m = modelById(S.model);
    const meta = await getMeta(m, true);
    if (meta.init > cur.run.init) loadData();
  });

  async function start() {
    if (!REGIONS.some((r) => r.id === S.region)) S.region = "fortcollins";
    if (!modelsForRegion(regionById(S.region)).some((m) => m.id === S.model)) { S.model = modelsForRegion(regionById(S.region))[0].id; }
    // The app always opens on HRRR forecast radar where HRRR covers the region.
    if (modelsForRegion(regionById(S.region)).some((m) => m.id === HRRR)) { S.model = HRRR; S.field = "radar"; }
    else if (S.field === "radar" && !radarSrc()) S.field = "ptype";
    renderHeader(); renderFieldChips(); renderModelChips(); renderLegend();
    setupProjection(); draw();
    try { await loadGeo(); setupProjection(); draw(); } catch (e) { console.warn("Borders failed to load", e); }
    loadData();
  }
  start();

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
