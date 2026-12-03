// Legislators' districts (立委選區) in a local election: each district's rows
// added up from the townships and villages it covers.
import type { Geometry } from "geojson";
import { loadDistrictGeo, loadGeo, type District, type ElectionRow, type PopRow } from "./data";
import { lyId, sumPop, sumRows } from "./metrics";

/** "63000_01" → "63000L01" (a district's area id in a local election). */
export const lyDistrictId = (key: string) => lyId(`D${key}`);

/** Counties with a township split between districts (only there do the
 *  villages matter). */
export const splitCounties = (districts: District[]) =>
  [...new Set(districts.filter((d) => d.villages?.length).map((d) => d.county))];

type Ring = number[][];
const polygons = (g: Geometry): Ring[][] =>
  g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
/** Even-odd ray casting over all rings (holes included). */
function inside(pt: number[], polys: Ring[][]): boolean {
  let hit = false;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) hit = !hit;
    }
  }
  return hit;
}

/** Villages of split townships that the district lists don't name (set up
 *  after the legislators' boundaries, e.g. 桃園's new villages from 2018):
 *  each goes to the district holding most of its outline's points. */
export async function assignUnlisted(boundaryYear: string, lySlug: string, districts: District[],
                                     villageIds: Iterable<string>): Promise<Map<string, string>> {
  const listed = new Set(districts.flatMap((d) => d.villages ?? []));
  const splitTowns = new Map<string, District[]>();
  for (const d of districts) for (const v of d.villages ?? []) {
    const t = v.slice(0, 8);
    const list = splitTowns.get(t) ?? [];
    if (!list.includes(d)) list.push(d);
    splitTowns.set(t, list);
  }
  const todo = [...new Set(villageIds)].filter((v) => v.length > 8 && !listed.has(v) && splitTowns.has(v.slice(0, 8)));
  const out = new Map<string, string>();
  if (!todo.length) return out;
  const dgeo = new Map((await loadDistrictGeo(lySlug)).map((f) => [f.properties.id, polygons(f.geometry)]));
  const counties = [...new Set(todo.map((v) => v.slice(0, 5)))];
  const vgeo = new Map((await Promise.all(counties.map((c) => loadGeo(boundaryYear, `villages/${c}.json`).catch(() => []))))
    .flat().map((f) => [f.properties.id, polygons(f.geometry)]));
  for (const v of todo) {
    const pts = (vgeo.get(v) ?? []).flat(2);
    let best: string | undefined, most = 0;
    for (const d of splitTowns.get(v.slice(0, 8))!) {
      const poly = dgeo.get(`D${d.key}`);
      const n = poly ? pts.filter((p) => inside(p, poly)).length : 0;
      if (n > most) { most = n; best = d.key; }
    }
    if (best) out.set(v, best);
  }
  return out;
}

/** Each district's rows added up from its townships and villages (plus the
 *  unlisted villages assigned to it), and for a district of several
 *  townships each split township's part ("<county>L<no>T<town>"). A district
 *  with a township that has no row (no election there: township mayors in
 *  the special municipalities) gets none. */
export function addLyRows(res: Map<string, ElectionRow>, pop: Map<string, PopRow>, districts: District[],
                          extra: Map<string, string>) {
  const more = new Map<string, string[]>();
  for (const [v, k] of extra) more.set(k, [...(more.get(k) ?? []), v]);
  for (const d of districts) {
    const id = lyDistrictId(d.key);
    const vs = [...(d.villages ?? []), ...(more.get(d.key) ?? [])];
    if ([...d.towns, ...vs.map((v) => v.slice(0, 8))].some((t) => !res.has(t))) continue;
    const parts = [...d.towns, ...vs];
    const r = sumRows(parts.map((x) => res.get(x)));
    if (r) res.set(id, r);
    const q = sumPop(parts.map((x) => pop.get(x)));
    if (q) pop.set(id, q);
    const split = [...new Set(vs.map((v) => v.slice(0, 8)))];
    if (d.towns.length + split.length < 2) continue;
    for (const t of split) {
      const mine = vs.filter((v) => v.startsWith(t));
      const rt = sumRows(mine.map((x) => res.get(x)));
      if (rt) res.set(`${id}T${t}`, rt);
      const qt = sumPop(mine.map((x) => pop.get(x)));
      if (qt) pop.set(`${id}T${t}`, qt);
    }
  }
}
