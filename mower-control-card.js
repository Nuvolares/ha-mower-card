/*
 * Mower Control Card
 * A Lovelace card for robot lawn mowers from the Lymow integration (domain "lymow").
 * It draws the map itself from the integration's "Map GeoJSON" sensor and uses only
 * the integration's public entities and services.
 */

const VERSION = "0.2.0";
const DOMAIN = "lymow";
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320;

/* ------------------------------------------------------------------ */
/* Geometry                                                           */
/* ------------------------------------------------------------------ */

/**
 * Build a projection from GeoJSON features to local metres (x east, y north).
 * WGS84 features (lon/lat) use an equirectangular projection around the first point;
 * features marked "_crs": "ENU_metres" are already metres.
 */
export function makeProjection(features, rotationDeg = 0) {
  let ref = null;
  let enu = false;
  for (const f of features || []) {
    const g = f && f.geometry;
    if (!g) continue;
    if (g._crs === "ENU_metres") enu = true;
    const p = firstCoord(g);
    if (p && !ref) ref = p;
  }
  const rad = ((Number(rotationDeg) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cosLat = ref && !enu ? Math.cos((ref[1] * Math.PI) / 180) : 1;
  const rot = ([x, y]) => [x * cos - y * sin, x * sin + y * cos];
  return {
    enu,
    /** [lon, lat] (or [east, north] for ENU) -> [x, y] metres, rotated. */
    project(c) {
      if (enu || !ref) return rot([c[0], c[1]]);
      return rot([(c[0] - ref[0]) * cosLat * M_PER_DEG_LON, (c[1] - ref[1]) * M_PER_DEG_LAT]);
    },
    /** Latitude/longitude (e.g. from a device tracker) -> [x, y]; null for ENU maps. */
    projectLatLon(lat, lon) {
      if (enu || !ref || lat == null || lon == null) return null;
      return this.project([lon, lat]);
    },
  };
}

function firstCoord(g) {
  if (g.type === "Point") return g.coordinates;
  if (g.type === "Polygon") return g.coordinates?.[0]?.[0];
  if (g.type === "MultiPolygon") return g.coordinates?.[0]?.[0]?.[0];
  return null;
}

/** Outer ring of a Polygon (or the first polygon of a MultiPolygon). */
export function outerRing(g) {
  if (!g) return [];
  if (g.type === "Polygon") return g.coordinates?.[0] || [];
  if (g.type === "MultiPolygon") return g.coordinates?.[0]?.[0] || [];
  return [];
}

export function bbox(pointLists) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pts of pointLists) {
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** Area-weighted centroid of a ring; falls back to the bbox centre for degenerate rings. */
export function centroid(pts) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % n];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const b = bbox([pts]);
    return b ? [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] : [0, 0];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

export function polygonArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % n];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) / 2;
}

/** Turn the integration's GeoJSON attributes into projected shapes. */
export function parseMap(attrs, rotationDeg = 0) {
  const all = attrs?.geojson?.features || [];
  const proj = makeProjection(all, rotationDeg);
  const byType = (t) => all.filter((f) => f?.properties?.type === t);
  const poly = (f) => outerRing(f.geometry).map((c) => proj.project(c));
  const point = (f) => (f?.geometry?.type === "Point" ? proj.project(f.geometry.coordinates) : null);
  const zones = byType("zone")
    .map((f, i) => {
      const pts = poly(f);
      return {
        id: f.properties.hashId || f.properties.name || String(i),
        name: f.properties.name || `Zone ${i + 1}`,
        pts,
        area: polygonArea(pts),
        center: centroid(pts),
      };
    })
    .filter((z) => z.pts.length >= 3)
    // Draw big zones first so small ones stay clickable on top.
    .sort((a, b) => b.area - a.area);
  const nogo = byType("nogo_zone").map(poly).filter((p) => p.length >= 3);
  const mowed = byType("mowed_area").map(poly).filter((p) => p.length >= 3);
  const dockF = byType("dock")[0];
  const robotF = byType("robot")[0];
  return {
    proj,
    zones,
    nogo,
    mowed,
    dock: dockF ? { pos: point(dockF), heading: dockF.properties?.heading } : null,
    robot: robotF ? { pos: point(robotF), heading: robotF.properties?.heading } : null,
    box: bbox([...zones.map((z) => z.pts), ...nogo]),
  };
}

/* ------------------------------------------------------------------ */
/* Card                                                               */
/* ------------------------------------------------------------------ */

const Base = globalThis.HTMLElement ?? class {};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const NO_VALUE = ["unavailable", "unknown", "none", "None", ""];

/* Names are the integration's entity names (has_entity_name), matched after the device name. */
const N = {
  battery: "battery",
  status: "status",
  zone: "current zone",
  error: "error",
  warning: "warning",
  area: "session mowed area",
  time: "session duration",
  progress: "session progress",
  remain: "session remaining",
  geojson: "map geojson",
  tracker: "mower position",
  camera: "live camera",
  charging: "charging",
  lifted: "lifted",
  rain: "rain delay",
  theft: "theft lock",
  resume: "resume",
};

const INFO = [
  ["total clean area", "Total mowed", "mdi:texture-box"],
  ["total clean time", "Total time", "mdi:timer-outline"],
  ["map total area", "Lawn area", "mdi:grass"],
  ["rtk gps", "RTK", "mdi:crosshairs-gps"],
  ["gnss satellites", "Satellites", "mdi:satellite-variant"],
  ["wifi signal", "WiFi", "mdi:wifi"],
  ["4g signal", "4G", "mdi:signal"],
  ["blade height", "Blade height", "mdi:scissors-cutting"],
  ["firmware", "Firmware", "mdi:chip"],
];

const STYLE = `
:host { display: block; }
[hidden] { display: none !important; }
ha-card { overflow: hidden; padding-bottom: 8px; }
.head { display: flex; align-items: center; gap: 12px; padding: 16px 16px 8px; }
.head .title { flex: 1; min-width: 0; }
.head .name { font-size: 1.15rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.head .sub { color: var(--secondary-text-color); font-size: 0.85rem; margin-top: 2px; }
.pill { display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 999px;
  background: var(--secondary-background-color); font-size: 0.85rem; white-space: nowrap; }
.pill ha-icon { --mdc-icon-size: 18px; }

.alert { display: flex; gap: 10px; align-items: flex-start; margin: 0 12px 8px; padding: 10px 12px; border-radius: 12px; font-size: .85rem; }
.alert ha-icon { --mdc-icon-size: 22px; flex: none; }
.alert .t { font-weight: 600; }
.alert .d { margin-top: 2px; opacity: .85; line-height: 1.35; }
.alert.err { background: color-mix(in srgb, var(--error-color, #db4437) 14%, transparent); color: var(--error-color, #db4437); }
.alert.warn { background: color-mix(in srgb, var(--warning-color, #ffa600) 16%, transparent); color: var(--primary-text-color); }
.alert.warn ha-icon { color: var(--warning-color, #ffa600); }

.map-wrap { position: relative; margin: 4px 12px; border-radius: 14px; overflow: hidden;
  background: var(--secondary-background-color); min-height: 120px; }
/* Inline: a box of exactly map_height px; the whole map is fitted inside it and centred. */
.map-fit { height: var(--map-h, 220px); display: flex; align-items: center; justify-content: center; }
.map-inner { position: relative; width: min(100%, calc(var(--map-h, 220px) * var(--map-aspect, 1))); }
.map-section.open .map-fit { height: auto; }
.map-inner svg { display: block; width: 100%; height: auto; aspect-ratio: var(--map-aspect, 1); touch-action: manipulation; }
.map-section.popup-only:not(.open) { display: none; }
.map-section:not(.open) .popup-head, .map-section:not(.open) .popup-actions { display: none; }
.map-section.open { position: fixed; z-index: 1001; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: min(96vw, 760px); max-height: 94vh; overflow-y: auto; padding: 4px 0 14px;
  background: var(--ha-card-background, var(--card-background-color, #fff)); color: var(--primary-text-color);
  border-radius: 20px; box-shadow: 0 12px 40px rgba(0,0,0,.35); }
.map-section.open .map-inner { width: min(100%, calc(65vh * var(--map-aspect, 1))); }
.map-section.open .map-btn { display: none; }
.map-backdrop { position: fixed; inset: 0; z-index: 1000; background: rgba(0,0,0,.5); }
.popup-head { display: flex; align-items: center; padding: 8px 12px 4px 16px; }
.popup-head .name { flex: 1; font-weight: 600; font-size: 1.1rem; }
.popup-actions { display: flex; gap: 8px; margin: 12px 12px 0; }
.popup-actions .big { flex: 1; justify-content: center; }
.map-stats { position: absolute; left: 8px; bottom: 8px; display: flex; flex-wrap: wrap; gap: 6px; pointer-events: none; max-width: calc(100% - 60px); }
.map-stats span, .map-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 9px; border-radius: 999px; font-size: .8rem;
  background: color-mix(in srgb, var(--card-background-color, #fff) 82%, transparent); backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px); box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.map-stats ha-icon, .map-btn ha-icon { --mdc-icon-size: 16px; color: var(--secondary-text-color); }
.map-btn { position: absolute; right: 8px; bottom: 8px; padding: 6px; }
.map-empty { padding: 48px 16px; text-align: center; color: var(--secondary-text-color); }

/* Map drawing */
.z { fill: #4caf50; fill-opacity: .28; stroke: #66bb6a; cursor: pointer; transition: fill-opacity .15s; }
.z:hover { fill-opacity: .4; }
.z.sel { fill: var(--primary-color); fill-opacity: .45; stroke: var(--primary-color); }
.mowed { fill: #2e7d32; fill-opacity: .35; stroke: none; pointer-events: none; }
.nogo { fill: var(--error-color, #db4437); fill-opacity: .25; stroke: var(--error-color, #db4437); stroke-dasharray: 2 1.5; pointer-events: none; }
.zl { font-weight: 600; paint-order: stroke; stroke: rgba(0,0,0,.55); fill: #fff; pointer-events: none; }
.zl.sel { fill: #fff; stroke: var(--primary-color); }
.dock { fill: var(--card-background-color, #fff); stroke: #455a64; }
.robot { fill: var(--accent-color, #ff9800); stroke: #fff; }
.robot-halo { fill: var(--accent-color, #ff9800); fill-opacity: .25; }

button { font: inherit; color: inherit; border: none; background: none; cursor: pointer; border-radius: 10px;
  padding: 8px 6px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
button:disabled { opacity: .4; cursor: default; }
button ha-icon { --mdc-icon-size: 20px; }
.panel { margin: 10px 12px 0; display: flex; flex-direction: column; gap: 10px; }
.hint { color: var(--secondary-text-color); font-size: .85rem; }
.row { display: flex; align-items: center; gap: 8px; }
.row .grow { flex: 1; }
.row.nowrap { flex-wrap: nowrap; min-height: 34px; }
.scroll-x { overflow-x: auto; scrollbar-width: none; min-width: 0; }
.scroll-x::-webkit-scrollbar { display: none; }
.chips { display: flex; gap: 6px; flex-wrap: nowrap; }
.chip { padding: 6px 12px; border-radius: 999px; border: 1px solid var(--divider-color); font-size: .85rem; white-space: nowrap; flex: none; }
.chip.on { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: var(--primary-color); }
.icon-btn { padding: 6px; border-radius: 999px; flex: none; }
.primary { background: var(--primary-color); color: var(--text-primary-color, #fff); padding: 8px 16px; border-radius: 999px; }
.ghost { border: 1px solid var(--divider-color); padding: 7px 14px; border-radius: 999px; }

.controls { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 12px 0; }
.controls.five { grid-template-columns: repeat(5, 1fr); }
.controls button { flex-direction: column; padding: 10px 4px; background: var(--secondary-background-color); border-radius: 14px; font-size: .8rem; }
.controls button ha-icon { --mdc-icon-size: 24px; }
.controls button.main { background: var(--primary-color); color: var(--text-primary-color, #fff); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(90px, 1fr)); gap: 8px; margin: 12px 12px 0; }
.stat { background: var(--secondary-background-color); border-radius: 12px; padding: 8px 10px; }
.stat .v { font-weight: 600; }
.stat .k { color: var(--secondary-text-color); font-size: .75rem; }

details { margin: 12px 12px 0; border-top: 1px solid var(--divider-color); padding-top: 8px; }
summary { cursor: pointer; font-weight: 600; padding: 4px 0; list-style: none; display: flex; align-items: center; gap: 8px; }
summary::-webkit-details-marker { display: none; }
summary::after { content: "▸"; margin-left: auto; transition: transform .2s; color: var(--secondary-text-color); }
details[open] summary::after { transform: rotate(90deg); }
.settings-body { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; padding: 6px 0; }
.setting label { display: block; color: var(--secondary-text-color); font-size: .75rem; margin-bottom: 3px; }
.setting select { width: 100%; font: inherit; padding: 7px 8px; border-radius: 10px; border: 1px solid var(--divider-color);
  background: var(--card-background-color, #fff); color: var(--primary-text-color); }
.setting .rng { display: flex; align-items: center; gap: 8px; }
.setting input[type=range] { flex: 1; accent-color: var(--primary-color); }
.setting .rng b { font-size: .85rem; min-width: 44px; text-align: right; font-weight: 500; }
.setting.sw { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }
.setting.sw label { margin: 0; font-size: .85rem; color: var(--primary-text-color); }
.toggle { position: relative; width: 40px; height: 22px; flex: none; appearance: none; -webkit-appearance: none; margin: 0;
  border-radius: 999px; background: var(--divider-color); cursor: pointer; transition: background .15s; }
.toggle::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .15s; }
.toggle:checked { background: var(--primary-color); }
.toggle:checked::after { left: 21px; }
.list { display: flex; flex-direction: column; gap: 8px; padding: 6px 0; }
.sched { display: flex; align-items: center; gap: 8px; }
.sched .grow { flex: 1; min-width: 0; }
.sched .s { color: var(--secondary-text-color); font-size: .8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.info { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; padding: 6px 0; }
.info .stat ha-icon { --mdc-icon-size: 16px; color: var(--secondary-text-color); float: right; }
.toast { margin: 10px 12px 0; padding: 8px 12px; border-radius: 10px; font-size: .85rem;
  background: color-mix(in srgb, var(--primary-color) 14%, transparent); }
.toast.err { background: color-mix(in srgb, var(--error-color, #db4437) 16%, transparent); color: var(--error-color, #db4437); }
.ver { text-align: right; font-size: .65rem; color: var(--secondary-text-color); opacity: .6; margin: 6px 12px 0; }
`;

class MowerControlCard extends Base {
  constructor() {
    super();
    this._sel = [];
    this._built = false;
  }

  static getStubConfig(hass) {
    const ids = Object.keys(hass.states).filter((e) => e.startsWith("lawn_mower."));
    const lymow = ids.find((e) => hass.entities?.[e]?.platform === DOMAIN);
    return { entity: lymow || ids[0] || "" };
  }

  static getConfigElement() {
    return document.createElement("mower-control-card-editor");
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Set 'entity' to your lawn_mower entity");
    this._config = {
      show_map: true,
      map_display: "inline",
      map_height: 220,
      map_rotation: 0,
      show_mowed: true,
      show_settings: true,
      show_schedules: true,
      show_info: true,
      ...config,
    };
    this._built = false;
    this._mapKey = null;
    if (this._hass) this._build();
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    if (!this._config) return;
    if (!this._built) return this._build();
    if (!old || (this._watch || []).some((id) => old.states[id] !== hass.states[id])) this._update();
  }

  getCardSize() {
    return 8;
  }

  disconnectedCallback() {
    if (this._popupOpen) this._setPopup(false);
  }

  /* ---------------- data ---------------- */

  get _mower() {
    return this._hass.states[this._config.entity];
  }

  get _deviceId() {
    return this._hass.entities?.[this._config.entity]?.device_id;
  }

  get _popupOnly() {
    return this._config.map_display === "popup";
  }

  _deviceEntities() {
    const reg = this._hass.entities || {};
    const dev = this._deviceId;
    if (!dev) return [];
    return Object.values(reg)
      .filter((e) => e.device_id === dev && !e.hidden && this._hass.states[e.entity_id])
      .map((e) => ({ id: e.entity_id, category: e.entity_category }));
  }

  /** Entity name without the device name, lower-case ("Lymow One Battery" -> "battery"). */
  _short(id) {
    const s = this._hass.states[id];
    if (!s) return id;
    const full = s.attributes.friendly_name || id;
    const dev = this._mower?.attributes.friendly_name;
    return dev && full.startsWith(dev + " ") ? full.slice(dev.length + 1) : full;
  }

  _byName(domain, name) {
    return this._ents.all.find((e) => e.id.startsWith(domain + ".") && this._short(e.id).toLowerCase() === name)?.id;
  }

  _collect() {
    const all = this._deviceEntities();
    this._ents = { all };
    const e = this._ents;
    e.battery = this._byName("sensor", N.battery);
    e.status = this._byName("sensor", N.status);
    e.zone = this._byName("sensor", N.zone);
    e.error = this._byName("sensor", N.error);
    e.warning = this._byName("sensor", N.warning);
    e.errorBin = this._byName("binary_sensor", N.error);
    e.area = this._byName("sensor", N.area);
    e.time = this._byName("sensor", N.time);
    e.progress = this._byName("sensor", N.progress);
    e.geojson = this._config.map_entity || this._byName("sensor", N.geojson);
    e.tracker = this._byName("device_tracker", N.tracker);
    e.heading = this._byName("sensor", "heading");
    e.camera = this._config.camera_entity || this._byName("camera", N.camera);
    e.charging = this._byName("binary_sensor", N.charging);
    e.lifted = this._byName("binary_sensor", N.lifted);
    e.rain = this._byName("binary_sensor", N.rain);
    e.theft = this._byName("binary_sensor", N.theft);
    e.resume = this._byName("button", N.resume);
    e.settings = this._config.settings
      ? this._config.settings.filter((id) => this._hass.states[id])
      : all
          .filter((x) => /^(select|number|switch)\./.test(x.id) && x.category !== "diagnostic")
          .map((x) => x.id)
          .sort((a, b) => a.split(".")[0].localeCompare(b.split(".")[0]) || this._short(a).localeCompare(this._short(b)));
    e.schedules = all.filter((x) => x.id.startsWith("button.") && /^start schedule/i.test(this._short(x.id))).map((x) => x.id);
    e.info = INFO.map(([name, label, icon]) => ({ id: this._byName("sensor", name), label, icon })).filter((x) => x.id);
    this._watch = [
      this._config.entity,
      ...["battery", "status", "zone", "error", "warning", "errorBin", "area", "time", "progress", "geojson", "tracker", "heading", "charging", "lifted", "rain", "theft"].map((k) => e[k]),
      ...e.settings,
      ...e.schedules,
      ...e.info.map((x) => x.id),
    ].filter(Boolean);
  }

  _ok(id) {
    const s = id && this._hass.states[id];
    return !!s && !NO_VALUE.includes(s.state);
  }

  _fmt(id, state) {
    const s = this._hass.states[id];
    if (!s) return "";
    try {
      return this._hass.formatEntityState ? this._hass.formatEntityState(s, state) : state ?? s.state;
    } catch (_) {
      return state ?? s.state;
    }
  }

  /* ---------------- services ---------------- */

  async _call(domain, service, data = {}, ok) {
    try {
      await this._hass.callService(domain, service, data);
      if (ok) this._toast(ok);
      return true;
    } catch (err) {
      this._toast(err?.message || String(err), true);
      return false;
    }
  }

  _mowerCall(service, ok) {
    return this._call("lawn_mower", service, { entity_id: this._config.entity }, ok);
  }

  _lymowCall(service, data = {}, ok) {
    const device_id = this._deviceId;
    return this._call(DOMAIN, service, device_id ? { ...data, device_id } : data, ok);
  }

  _toast(msg, err = false) {
    this._toastMsg = { msg, err };
    this._renderToast();
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this._toastMsg = null;
      this._renderToast();
    }, 5000);
  }

  _moreInfo(entityId) {
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
  }

  /* ---------------- render ---------------- */

  _build() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const c = this._config;
    const root = this.shadowRoot;
    // Inline the map always takes map_height px, whatever its shape, so several cards line up.
    const mapH = Math.max(80, Math.min(1000, Number(c.map_height) || 220));
    root.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        <div class="head"></div>
        <div class="alert" hidden></div>
        ${c.show_map ? `<div class="map-backdrop" data-action="popup-close" hidden></div>
        <div class="map-section${this._popupOnly ? " popup-only" : ""}" style="--map-h:${mapH}px">
          <div class="popup-head"><span class="name">Map</span>
            <button class="icon-btn" data-action="popup-close" title="Close"><ha-icon icon="mdi:close"></ha-icon></button></div>
          <div class="map-wrap">
            <div class="map-fit"><div class="map-inner"><svg xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"></svg></div></div>
            <div class="map-stats"></div>
            <button class="map-btn" data-action="popup-open" title="Open large map"><ha-icon icon="mdi:arrow-expand"></ha-icon></button>
            <div class="map-empty" hidden></div>
          </div>
          <div class="panel"></div>
          <div class="popup-actions"></div>
        </div>` : ""}
        <div class="toast" hidden></div>
        <div class="controls"></div>
        ${c.show_map ? "" : `<div class="stats"></div>`}
        ${c.show_settings ? `<details class="settings"><summary><ha-icon icon="mdi:tune-variant"></ha-icon>Mowing settings</summary><div class="settings-body"></div></details>` : ""}
        ${c.show_schedules ? `<details class="schedules" hidden><summary><ha-icon icon="mdi:calendar-clock"></ha-icon>Schedules</summary><div class="list"></div></details>` : ""}
        ${c.show_info ? `<details class="infos" hidden><summary><ha-icon icon="mdi:information-outline"></ha-icon>Mower info</summary><div class="info"></div></details>` : ""}
        <div class="ver">v${VERSION}</div>
      </ha-card>`;
    this._svg = root.querySelector("svg");
    this._section = root.querySelector(".map-section");
    root.addEventListener("click", (e) => this._onClick(e));
    root.addEventListener("change", (e) => this._onChange(e));
    root.addEventListener("input", (e) => this._onInput(e));
    this._built = true;
    this._update();
  }

  _update() {
    if (!this._hass || !this._built) return;
    this._collect();
    if (!this._mower) {
      this.shadowRoot.querySelector(".head").innerHTML = `<div class="title"><div class="name">Entity not found: ${esc(this._config.entity)}</div></div>`;
      return;
    }
    this._renderHead();
    this._renderAlert();
    if (this._config.show_map) {
      this._renderMap();
      this._renderPanel();
    }
    this._renderControls();
    this._renderStats();
    if (this._config.show_settings) this._renderSettings();
    if (this._config.show_schedules) this._renderSchedules();
    if (this._config.show_info) this._renderInfo();
  }

  _renderHead() {
    const m = this._mower;
    const e = this._ents;
    const st = this._hass.states;
    const battery = e.battery ? Number(st[e.battery].state) : m.attributes.battery_level;
    const charging = e.charging && st[e.charging].state === "on";
    const icon = charging
      ? "mdi:battery-charging"
      : battery >= 95
        ? "mdi:battery"
        : `mdi:battery-${Math.max(10, Math.round((battery || 0) / 10) * 10)}`;
    const status = this._ok(e.status) ? this._fmt(e.status) : this._fmt(this._config.entity);
    const zone = this._ok(e.zone) ? this._fmt(e.zone) : "";
    this.shadowRoot.querySelector(".head").innerHTML = `
      <div class="title">
        <div class="name">${esc(this._config.title || m.attributes.friendly_name || this._config.entity)}</div>
        <div class="sub">${esc(status)}${zone ? " · " + esc(zone) : ""}</div>
      </div>
      ${battery != null && !Number.isNaN(battery) ? `<span class="pill"><ha-icon icon="${icon}"></ha-icon>${Math.round(battery)}%</span>` : ""}`;
  }

  /** Errors first, then warnings (lifted, theft lock, rain delay, warning codes). */
  _renderAlert() {
    const el = this.shadowRoot.querySelector(".alert");
    const e = this._ents;
    const st = this._hass.states;
    const on = (id) => id && st[id]?.state === "on";
    let alert = null;
    if (this._ok(e.error)) alert = { err: true, t: this._fmt(e.error) };
    else if (on(e.errorBin)) alert = { err: true, t: "Mower error", d: this._ok(e.status) ? this._fmt(e.status) : "" };
    else if (on(e.theft)) alert = { err: true, t: "Theft lock active" };
    else if (on(e.lifted)) alert = { t: "Mower lifted" };
    else if (this._ok(e.warning)) alert = { t: this._fmt(e.warning) };
    else if (on(e.rain)) alert = { t: "Rain delay", d: "Mowing waits until the grass has dried." };
    if (!alert) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.className = "alert " + (alert.err ? "err" : "warn");
    el.innerHTML = `<ha-icon icon="${alert.err ? "mdi:alert-circle-outline" : "mdi:alert-outline"}"></ha-icon>
      <div><div class="t">${esc(alert.t)}</div>${alert.d ? `<div class="d">${esc(alert.d)}</div>` : ""}</div>`;
  }

  /* ---------------- map ---------------- */

  _renderMap() {
    const e = this._ents;
    const st = this._hass.states;
    const geo = e.geojson && st[e.geojson];
    const empty = this.shadowRoot.querySelector(".map-empty");
    const btn = this.shadowRoot.querySelector(".map-btn");
    // Parse only when the GeoJSON sensor changes; robot position comes from the tracker.
    if (geo !== this._geoState) {
      this._geoState = geo;
      this._mapData = geo ? parseMap(geo.attributes, this._config.map_rotation) : null;
    }
    const m = this._mapData;
    if (!m || !m.box) {
      this._svg.style.display = "none";
      btn.hidden = true;
      empty.hidden = false;
      empty.innerHTML = esc(
        !e.geojson
          ? "Map sensor not found. Enable the “Map GeoJSON” sensor of your mower, or set map_entity."
          : geo?.attributes?.has_gps_origin === false && !(geo?.attributes?.zone_count > 0)
            ? "No map yet. Press “Refresh Map” on the mower device."
            : "No zones on the map yet."
      );
      this._renderMapStats();
      return;
    }
    empty.hidden = true;
    this._svg.style.display = "";
    btn.hidden = false;
    this._drawMap();
    this._renderMapStats();
  }

  _robot() {
    const m = this._mapData;
    const t = this._ents.tracker && this._hass.states[this._ents.tracker];
    // Live compass heading (°, clockwise from north) if that sensor is enabled; the GeoJSON one is cached.
    const hs = this._ents.heading && this._hass.states[this._ents.heading];
    const compass = hs && Number.isFinite(Number(hs.state)) ? Number(hs.state) : null;
    if (t) {
      const p = m.proj.projectLatLon(Number(t.attributes.latitude), Number(t.attributes.longitude));
      if (p && p.every(Number.isFinite)) return { pos: p, heading: m.robot?.heading, compass };
    }
    return m.robot?.pos ? { ...m.robot, compass } : null;
  }

  _drawMap() {
    const m = this._mapData;
    const b = m.box;
    const w = Math.max(1, b.maxX - b.minX);
    const h = Math.max(1, b.maxY - b.minY);
    const pad = Math.max(w, h) * 0.04;
    // SVG y grows downwards, so north (+y) is flipped.
    const vb = [b.minX - pad, -(b.maxY + pad), w + 2 * pad, h + 2 * pad];
    this._svg.setAttribute("viewBox", vb.join(" "));
    this._section?.style.setProperty("--map-aspect", String(vb[2] / vb[3]));
    const S = Math.max(vb[2], vb[3]);
    const sw = S / 400;
    const fs = S / 34;
    const P = (pts) => pts.map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`).join(" ");
    let out = "";
    for (const z of m.zones) {
      out += `<polygon class="z${this._sel.includes(z.id) ? " sel" : ""}" data-zone="${esc(z.id)}" points="${P(z.pts)}" stroke-width="${sw}"><title>${esc(z.name)}</title></polygon>`;
    }
    if (this._config.show_mowed) for (const p of m.mowed) out += `<polygon class="mowed" points="${P(p)}" />`;
    for (const p of m.nogo) out += `<polygon class="nogo" points="${P(p)}" stroke-width="${sw}" />`;
    for (const z of m.zones) {
      const i = this._sel.indexOf(z.id);
      out += `<text class="zl${i >= 0 ? " sel" : ""}" x="${z.center[0].toFixed(2)}" y="${(-z.center[1]).toFixed(2)}" font-size="${fs}" stroke-width="${fs / 6}" text-anchor="middle" dominant-baseline="middle">${i >= 0 ? i + 1 + ". " : ""}${esc(z.name)}</text>`;
    }
    if (m.dock?.pos) {
      const [x, y] = m.dock.pos;
      const r = fs * 0.6;
      out += `<g transform="translate(${x.toFixed(2)},${(-y).toFixed(2)})"><rect class="dock" x="${-r}" y="${-r}" width="${2 * r}" height="${2 * r}" rx="${r / 3}" stroke-width="${sw}" />
        <path d="M ${-r * 0.55} ${r * 0.1} L 0 ${-r * 0.5} L ${r * 0.55} ${r * 0.1} M ${-r * 0.35} 0 V ${r * 0.5} H ${r * 0.35} V 0" fill="none" stroke="#455a64" stroke-width="${sw * 1.2}" /></g>`;
    }
    const robot = this._robot();
    if (robot?.pos) {
      const [x, y] = robot.pos;
      const r = fs * 0.45;
      const rot = Number(this._config.map_rotation) || 0;
      // SVG rotate() is clockwise from "up" (north): compass works directly; theta is radians CCW from east.
      const theta = Number(robot.heading);
      const deg = robot.compass != null ? robot.compass - rot : Number.isFinite(theta) && robot.heading != null ? 90 - (theta * 180) / Math.PI - rot : null;
      out += `<g transform="translate(${x.toFixed(2)},${(-y).toFixed(2)})"><circle class="robot-halo" r="${r * 2.2}" /><circle class="robot" r="${r}" stroke-width="${sw * 1.5}" />
        ${deg != null ? `<path d="M 0 ${-r * 1.9} L ${r * 0.6} ${-r * 1.1} L ${-r * 0.6} ${-r * 1.1} Z" class="robot" stroke-width="${sw}" transform="rotate(${deg.toFixed(1)})" />` : ""}</g>`;
    }
    this._svg.innerHTML = out;
  }

  _renderMapStats() {
    const el = this.shadowRoot.querySelector(".map-stats");
    if (!el) return;
    const e = this._ents;
    const chip = (id, icon) => (this._ok(id) ? `<span><ha-icon icon="${icon}"></ha-icon>${esc(this._fmt(id))}</span>` : "");
    const mowing = ["mowing", "paused", "returning"].includes(this._mower.state);
    const html = chip(e.area, "mdi:texture-box") + chip(e.time, "mdi:timer-outline") + (mowing ? chip(e.progress, "mdi:progress-check") : "");
    el.innerHTML = html;
    el.hidden = !html || !this._mapData?.box;
  }

  _renderPanel() {
    const p = this.shadowRoot.querySelector(".panel");
    const zones = [...(this._mapData?.zones || [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!zones.length) {
      p.innerHTML = "";
      this._renderControls();
      return;
    }
    p.innerHTML = `<div class="row nowrap">
        <div class="grow scroll-x"><div class="chips">${zones
          .map((z) => {
            const i = this._sel.indexOf(z.id);
            return `<button class="chip${i >= 0 ? " on" : ""}" data-action="zone" data-v="${esc(z.id)}">${i >= 0 ? i + 1 + ". " : ""}${esc(z.name)}</button>`;
          })
          .join("")}</div></div>
        ${this._sel.length ? `<button class="icon-btn" data-action="clear" title="Clear selection"><ha-icon icon="mdi:close"></ha-icon></button>` : ""}
      </div>`;
    this._renderControls();
  }

  /* ---------------- controls ---------------- */

  _mainAction() {
    const s = this._mower.state;
    if (s === "mowing" || s === "returning") return { action: "pause", icon: "mdi:pause", label: "Pause" };
    if (s === "paused") return { action: "resume", icon: "mdi:play", label: "Resume" };
    const n = this._sel.length;
    if (n) return { action: "mow-zones", icon: "mdi:play", label: `Mow ${n} zone${n === 1 ? "" : "s"}` };
    return { action: "start", icon: "mdi:play", label: "Mow all" };
  }

  _renderControls() {
    if (!this._mower) return;
    const btn = (action, icon, label, cls = "") =>
      `<button data-action="${action}" class="${cls}"><ha-icon icon="${icon}"></ha-icon>${label}</button>`;
    const main = this._mainAction();
    const mapBtn = this._config.show_map && this._popupOnly;
    const items = [
      btn(main.action, main.icon, main.label, "main"),
      mapBtn ? btn("popup-open", "mdi:map-outline", "Map") : "",
      btn("stop", "mdi:stop", "Stop"),
      btn("dock", "mdi:home-import-outline", "Dock"),
      this._ents.camera ? btn("camera", "mdi:cctv", "Camera") : btn("dock-end", "mdi:home-remove-outline", "End & dock"),
    ].filter(Boolean);
    const controls = this.shadowRoot.querySelector(".controls");
    controls.classList.toggle("five", items.length === 5);
    controls.innerHTML = items.join("");
    const pa = this.shadowRoot.querySelector(".popup-actions");
    if (pa) {
      pa.innerHTML = `<button class="primary big" data-action="${main.action}"><ha-icon icon="${main.icon}"></ha-icon>${main.label}</button>
        <button class="ghost" data-action="stop"><ha-icon icon="mdi:stop"></ha-icon>Stop</button>
        <button class="ghost" data-action="dock"><ha-icon icon="mdi:home-import-outline"></ha-icon>Dock</button>`;
    }
  }

  _renderStats() {
    const el = this.shadowRoot.querySelector(".stats");
    if (!el) return;
    const e = this._ents;
    const stat = (id, k) => (this._ok(id) ? `<div class="stat"><div class="v">${esc(this._fmt(id))}</div><div class="k">${k}</div></div>` : "");
    const html = stat(e.area, "Mowed area") + stat(e.time, "Duration") + stat(e.progress, "Progress");
    el.innerHTML = html;
    el.hidden = !html;
  }

  /* ---------------- sections ---------------- */

  _renderSettings() {
    const body = this.shadowRoot.querySelector(".settings-body");
    const active = this.shadowRoot.activeElement;
    if (active && (active.tagName === "SELECT" || active.type === "range")) return; // don't fight the user's input
    const st = this._hass.states;
    const html = this._ents.settings
      .map((id) => {
        const s = st[id];
        const off = s.state === "unavailable";
        const name = esc(this._short(id));
        const domain = id.split(".")[0];
        if (domain === "select") {
          return `<div class="setting"><label>${name}</label><select data-entity="${id}" ${off ? "disabled" : ""}>${(s.attributes.options || [])
            .map((o) => `<option value="${esc(o)}" ${o === s.state ? "selected" : ""}>${esc(this._fmt(id, o))}</option>`)
            .join("")}</select></div>`;
        }
        if (domain === "number") {
          const a = s.attributes;
          const unit = a.unit_of_measurement ? " " + a.unit_of_measurement : "";
          return `<div class="setting"><label>${name}</label><div class="rng">
            <input type="range" data-entity="${id}" min="${a.min ?? 0}" max="${a.max ?? 100}" step="${a.step ?? 1}" value="${esc(s.state)}" ${off ? "disabled" : ""}>
            <b data-out="${id}">${esc(s.state)}${esc(unit)}</b></div></div>`;
        }
        return `<div class="setting sw"><label for="t-${id}">${name}</label>
          <input id="t-${id}" class="toggle" type="checkbox" data-entity="${id}" ${s.state === "on" ? "checked" : ""} ${off ? "disabled" : ""}></div>`;
      })
      .join("");
    body.innerHTML = html || `<div class="hint">No settings found for this mower.</div>`;
  }

  _renderSchedules() {
    const box = this.shadowRoot.querySelector(".schedules");
    const list = this._ents.schedules;
    box.hidden = !list.length;
    if (!list.length) return;
    box.querySelector(".list").innerHTML = list
      .map((id) => {
        const a = this._hass.states[id].attributes;
        const title = this._short(id).replace(/^start schedule\s*/i, "");
        const m = title.match(/^(.*?)\s*\((.*)\)$/);
        const when = m ? m[1] : title;
        const zones = (a.zone_names || []).join(", ") || (m ? m[2] : "");
        return `<div class="sched"><ha-icon icon="mdi:calendar-clock"></ha-icon>
          <div class="grow"><div>${esc(when || "Schedule")}</div><div class="s">${esc(zones)}</div></div>
          <button class="ghost" data-action="schedule" data-v="${id}" title="Start now"><ha-icon icon="mdi:play"></ha-icon></button></div>`;
      })
      .join("");
  }

  _renderInfo() {
    const box = this.shadowRoot.querySelector(".infos");
    const items = this._ents.info.filter((x) => this._ok(x.id));
    box.hidden = !items.length;
    box.querySelector(".info").innerHTML = items
      .map((x) => `<div class="stat"><ha-icon icon="${x.icon}"></ha-icon><div class="v">${esc(this._fmt(x.id))}</div><div class="k">${esc(x.label)}</div></div>`)
      .join("");
  }

  _renderToast() {
    const el = this.shadowRoot?.querySelector(".toast");
    if (!el) return;
    el.hidden = !this._toastMsg;
    el.className = "toast" + (this._toastMsg?.err ? " err" : "");
    el.textContent = this._toastMsg?.msg || "";
  }

  /* ---------------- interaction ---------------- */

  _setPopup(open) {
    if (!this._section) return;
    this._popupOpen = open;
    this._section.classList.toggle("open", open);
    this.shadowRoot.querySelector(".map-backdrop").hidden = !open;
    if (open) {
      this._escHandler = (e) => e.key === "Escape" && this._setPopup(false);
      window.addEventListener("keydown", this._escHandler);
    } else if (this._escHandler) {
      window.removeEventListener("keydown", this._escHandler);
    }
  }

  _toggleZone(id) {
    const i = this._sel.indexOf(id);
    if (i >= 0) this._sel.splice(i, 1);
    else this._sel.push(id);
    this._renderPanel();
    if (this._mapData?.box) this._drawMap();
  }

  _onInput(ev) {
    const r = ev.target;
    if (r.type !== "range") return;
    const out = this.shadowRoot.querySelector(`[data-out="${r.dataset.entity}"]`);
    const unit = this._hass.states[r.dataset.entity]?.attributes.unit_of_measurement;
    if (out) out.textContent = r.value + (unit ? " " + unit : "");
  }

  _onChange(ev) {
    const el = ev.target;
    const id = el.dataset?.entity;
    if (!id) return;
    const domain = id.split(".")[0];
    let p;
    if (domain === "select") p = this._hass.callService("select", "select_option", { entity_id: id, option: el.value });
    else if (domain === "number") p = this._hass.callService("number", "set_value", { entity_id: id, value: Number(el.value) });
    else if (domain === "switch") p = this._hass.callService("switch", el.checked ? "turn_on" : "turn_off", { entity_id: id });
    p?.catch((err) => this._toast(err.message, true));
    el.blur();
  }

  async _onClick(ev) {
    const zoneEl = ev.target.closest?.("[data-zone]");
    if (zoneEl) return this._toggleZone(zoneEl.dataset.zone);
    const b = ev.target.closest?.("[data-action]");
    if (!b || b.disabled) return;
    const v = b.dataset.v;
    switch (b.dataset.action) {
      case "zone":
        this._toggleZone(v);
        break;
      case "clear":
        this._sel = [];
        this._renderPanel();
        if (this._mapData?.box) this._drawMap();
        break;
      case "popup-open":
        this._setPopup(true);
        break;
      case "popup-close":
        this._setPopup(false);
        break;
      case "mow-zones":
        if (await this._lymowCall("start_zones", { zones: [...this._sel] }, "Mowing started.")) {
          this._sel = [];
          this._renderPanel();
          if (this._mapData?.box) this._drawMap();
        }
        break;
      case "start":
        await this._mowerCall("start_mowing", "Mowing started.");
        break;
      case "resume":
        // The integration has a dedicated Resume button; fall back to start_mowing.
        if (this._ents.resume) await this._call("button", "press", { entity_id: this._ents.resume }, "Resuming.");
        else await this._mowerCall("start_mowing", "Resuming.");
        break;
      case "pause":
        await this._mowerCall("pause");
        break;
      case "dock":
        await this._mowerCall("dock", "Returning to the dock.");
        break;
      case "stop":
        if (confirm("Stop and cancel the current task?")) await this._lymowCall("cancel_task", {}, "Task cancelled.");
        break;
      case "dock-end":
        if (confirm("Cancel the task and return to the dock?")) await this._lymowCall("dock_cancel_task", {}, "Returning to the dock.");
        break;
      case "camera":
        this._moreInfo(this._ents.camera);
        break;
      case "schedule":
        if (confirm(`${this._short(v)}?`)) await this._call("button", "press", { entity_id: v }, "Schedule started.");
        break;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Visual editor                                                      */
/* ------------------------------------------------------------------ */

const SCHEMA = [
  { name: "entity", required: true, selector: { entity: { domain: "lawn_mower" } } },
  { name: "title", selector: { text: {} } },
  {
    type: "grid",
    name: "",
    schema: [
      {
        name: "map_display",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "inline", label: "On the card (scaled)" },
              { value: "popup", label: "Popup only (Map button)" },
            ],
          },
        },
      },
      { name: "map_height", selector: { number: { min: 80, max: 800, step: 10, mode: "box", unit_of_measurement: "px" } } },
      { name: "map_rotation", selector: { number: { min: 0, max: 345, step: 15, mode: "slider", unit_of_measurement: "°" } } },
      { name: "show_mowed", selector: { boolean: {} } },
    ],
  },
  {
    type: "grid",
    name: "",
    schema: [
      { name: "show_map", selector: { boolean: {} } },
      { name: "show_settings", selector: { boolean: {} } },
      { name: "show_schedules", selector: { boolean: {} } },
      { name: "show_info", selector: { boolean: {} } },
    ],
  },
  { name: "map_entity", selector: { entity: { domain: "sensor" } } },
  { name: "camera_entity", selector: { entity: { domain: "camera" } } },
];

const LABELS = {
  entity: "Lawn mower",
  title: "Title (optional)",
  map_display: "Map",
  map_height: "Map height on the card",
  map_rotation: "Rotate map",
  show_mowed: "Show mowed area",
  show_map: "Map",
  show_settings: "Mowing settings",
  show_schedules: "Schedules",
  show_info: "Mower info",
  map_entity: "Map GeoJSON sensor (optional, found automatically)",
  camera_entity: "Live camera (optional, found automatically)",
};

class MowerControlCardEditor extends Base {
  setConfig(config) {
    this._config = {
      show_map: true,
      map_display: "inline",
      map_height: 220,
      map_rotation: 0,
      show_mowed: true,
      show_settings: true,
      show_schedules: true,
      show_info: true,
      ...config,
    };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => LABELS[s.name] || s.name;
      this._form.addEventListener("value-changed", (e) => {
        this._config = e.detail.value;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._config }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.schema = SCHEMA;
    this._form.data = this._config;
  }
}

if (globalThis.customElements && !customElements.get("mower-control-card")) {
  customElements.define("mower-control-card", MowerControlCard);
  customElements.define("mower-control-card-editor", MowerControlCardEditor);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "mower-control-card",
    name: "Mower Control Card",
    description: "Zone map, zone mowing, controls, settings, schedules and status for Lymow robot mowers.",
    preview: false,
  });
  console.info(`%c MOWER-CONTROL-CARD %c ${VERSION} `, "background:#2e7d32;color:#fff", "background:#ddd;color:#000");
}
