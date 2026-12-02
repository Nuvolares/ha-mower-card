import test from "node:test";
import assert from "node:assert/strict";
import { makeProjection, parseMap, centroid, polygonArea, bbox, outerRing } from "../mower-control-card.js";

const near = (a, b, eps = 0.05) => Math.abs(a - b) < eps;

// A 20 m x 10 m lawn around a WGS84 origin, plus a dock and a no-go zone, as the integration emits it.
const LAT0 = 48.0;
const LON0 = 11.0;
const dLat = (m) => m / 110540;
const dLon = (m) => m / (111320 * Math.cos((LAT0 * Math.PI) / 180));
const ring = (pts) => [...pts.map(([e, n]) => [LON0 + dLon(e), LAT0 + dLat(n)]), [LON0, LAT0]];

const ATTRS = {
  has_gps_origin: true,
  geojson: {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { type: "zone", name: "Front", hashId: "aaa" }, geometry: { type: "Polygon", coordinates: [ring([[0, 0], [20, 0], [20, 10], [0, 10]])] } },
      { type: "Feature", properties: { type: "zone", name: "Bed", hashId: "bbb" }, geometry: { type: "Polygon", coordinates: [ring([[0, 0], [2, 0], [2, 2], [0, 2]])] } },
      { type: "Feature", properties: { type: "nogo_zone", name: "Pond" }, geometry: { type: "Polygon", coordinates: [ring([[5, 5], [7, 5], [7, 7], [5, 7]])] } },
      { type: "Feature", properties: { type: "dock", name: "Dock" }, geometry: { type: "Point", coordinates: [LON0 + dLon(1), LAT0 + dLat(1)] } },
    ],
  },
};

test("WGS84 projection gives metres relative to the first point", () => {
  const m = parseMap(ATTRS);
  const front = m.zones.find((z) => z.id === "aaa");
  assert.ok(near(front.area, 200, 0.5), `area ${front.area}`);
  assert.ok(near(m.box.maxX - m.box.minX, 20) && near(m.box.maxY - m.box.minY, 10));
  assert.ok(near(m.dock.pos[0], 1) && near(m.dock.pos[1], 1));
});

test("zones are sorted big-first so small zones draw on top", () => {
  const m = parseMap(ATTRS);
  assert.deepEqual(m.zones.map((z) => z.id), ["aaa", "bbb"]);
  assert.equal(m.nogo.length, 1);
});

test("device tracker lat/lon lands in the same frame", () => {
  const m = parseMap(ATTRS);
  const p = m.proj.projectLatLon(LAT0 + dLat(10), LON0 + dLon(15));
  assert.ok(near(p[0], 15) && near(p[1], 10));
});

test("ENU maps pass metres through and can't place GPS points", () => {
  const proj = makeProjection([{ geometry: { type: "Polygon", _crs: "ENU_metres", coordinates: [[[3, 4], [5, 4], [5, 6]]] } }]);
  assert.deepEqual(proj.project([3, 4]), [3, 4]);
  assert.equal(proj.projectLatLon(48, 11), null);
});

test("rotation turns the map counter-clockwise", () => {
  const proj = makeProjection([{ geometry: { type: "Point", _crs: "ENU_metres", coordinates: [0, 0] } }], 90);
  const [x, y] = proj.project([1, 0]);
  assert.ok(near(x, 0, 1e-9) && near(y, 1, 1e-9));
});

test("centroid, area, bbox, outerRing", () => {
  const sq = [[0, 0], [4, 0], [4, 2], [0, 2]];
  assert.deepEqual(centroid(sq), [2, 1]);
  assert.equal(polygonArea(sq), 8);
  assert.deepEqual(bbox([sq]), { minX: 0, minY: 0, maxX: 4, maxY: 2 });
  assert.deepEqual(centroid([[1, 1], [1, 1], [1, 1]]), [1, 1]);
  assert.deepEqual(outerRing({ type: "MultiPolygon", coordinates: [[[[1, 2]]]] }), [[1, 2]]);
  assert.equal(bbox([]), null);
});

test("empty or missing GeoJSON gives an empty map", () => {
  const m = parseMap({});
  assert.equal(m.zones.length, 0);
  assert.equal(m.box, null);
});
