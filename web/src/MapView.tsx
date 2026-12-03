import { useEffect, useMemo, useRef, useState } from "react";
import DeckGL, { type DeckGLRef } from "@deck.gl/react";
import { GeoJsonLayer, PathLayer } from "@deck.gl/layers";
import {
  AmbientLight, DirectionalLight, FlyToInterpolator, LightingEffect, LinearInterpolator, WebMercatorViewport,
  type Deck, type MapViewState, type PickingInfo,
} from "@deck.gl/core";
import type { Position } from "geojson";
import type { AreaFeature } from "./data";
import type { RGB } from "./color";
import type { Theme } from "./theme";

export type BBox = [number, number, number, number]; // minX, minY, maxX, maxY

// Remote islands that belong to Taiwanese townships but would zoom the camera
// far out: 東沙群島 & 太平島 (高雄市旗津區), 釣魚臺列嶼 (宜蘭縣頭城鎮) and
// 彭佳嶼/棉花嶼 (基隆市中正區). They are still drawn; they just don't count
// when framing the view. (三貂角, the main island's eastern tip, is 122.00°E.)
const isRemote = (x: number, y: number) => x < 118 || x > 122.02 || y < 21.5;

export function featuresBBox(features: AreaFeature[]): BBox | null {
  const box = (skipRemote: boolean): BBox | null => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const part = (rings: Position[][]) => {
      const outer = rings[0];
      if (skipRemote && isRemote(outer[0][0], outer[0][1])) return;
      for (const c of outer) {
        if (c[0] < minX) minX = c[0];
        if (c[0] > maxX) maxX = c[0];
        if (c[1] < minY) minY = c[1];
        if (c[1] > maxY) maxY = c[1];
      }
    };
    for (const f of features) {
      const g = f.geometry;
      if (g.type === "Polygon") part(g.coordinates);
      else if (g.type === "MultiPolygon") g.coordinates.forEach(part);
    }
    return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
  };
  // Fall back to everything when an area consists only of remote islands.
  return box(true) ?? box(false);
}

// Ambient 0.72 + a light shining straight down at 0.28: top faces get exactly
// 1.0 (so the map shows the palette's true colours), walls get 0.72 (shaded),
// which keeps the raised block readable as 3D.
const LIGHTING = new LightingEffect({
  ambient: new AmbientLight({ color: [255, 255, 255], intensity: 0.72 }),
  top: new DirectionalLight({ color: [255, 255, 255], intensity: 0.28, direction: [0, 0, -1] }),
});
const MATERIAL = { ambient: 1, diffuse: 1, shininess: 0, specularColor: [0, 0, 0] as [number, number, number] };

interface Outline { id: string; path: [number, number, number][] }

function rings(features: AreaFeature[], z: number): Outline[] {
  const out: Outline[] = [];
  for (const f of features) {
    const g = f.geometry;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) for (const ring of poly) {
      out.push({ id: f.properties.id, path: ring.map((c): [number, number, number] => [c[0], c[1], z]) });
    }
  }
  return out;
}

// Flat layers all lie on the ground plane; with depth testing they flicker
// against each other (the grey context counties sit right under the areas).
// Draw them in layer order instead — only the raised blocks need depth.
const FLAT = { depthCompare: "always", depthWriteEnabled: false } as const;
const CAN_HOVER = window.matchMedia("(hover: hover)").matches;
const TILT = 40; // default pitch in 3D mode
const INITIAL: MapViewState = { longitude: 120.9, latitude: 23.7, zoom: 6.6, pitch: TILT, bearing: 0 };

interface Props {
  features: AreaFeature[];
  /** Areas one level above the unit, drawn as thicker boundaries. */
  major: AreaFeature[];
  /** Multiplier on the hover lift (smaller when many small units are shown). */
  hoverScale: number;
  context: AreaFeature[];
  bbox: BBox | null;
  colorOf: (id: string) => RGB;
  colorKey: string;
  hoveredId: string | null;
  selectedId: string | null;
  onHover: (id: string | null, x: number, y: number) => void;
  onClick: (id: string) => void;
  theme: Theme;
  /** Straight-down 2D view instead of the tilted 3D one. */
  flat: boolean;
  /** Increment to fly back to the default view (north up, default tilt). */
  resetCount: number;
  /** Set to the deck.gl instance once it exists (for image export). */
  deckHandle?: { current: Deck | null };
}

export default function MapView({ features, major, hoverScale, context, bbox, colorOf, colorKey, hoveredId, selectedId, onHover, onClick, theme, flat, resetCount, deckHandle }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [viewState, setViewState] = useState<MapViewState>(INITIAL);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Debounced: while the sidebar divider is dragged the map resizes
    // continuously; re-frame the view once it settles, not on every pixel.
    let timer = 0;
    // Measure once right away, so the first fit uses the real size, not the placeholder.
    const r = el.getBoundingClientRect();
    if (r.width && r.height) setSize({ width: r.width, height: r.height });
    const ro = new ResizeObserver(([e]) => {
      window.clearTimeout(timer);
      const { width, height } = e.contentRect;
      timer = window.setTimeout(() => setSize({ width, height }), 200);
    });
    ro.observe(el);
    return () => { ro.disconnect(); window.clearTimeout(timer); };
  }, []);

  // Fly to the current level's extent whenever it changes, keeping the user's
  // tilt and rotation ("重設視角" also brings them back to the defaults).
  const bboxKey = bbox?.join(",");
  const lastReset = useRef(0);
  useEffect(() => {
    // A pane too small to fit anything (e.g. a tab laid out while hidden)
    // would make fitBounds throw: wait for a real size.
    if (!bbox || size.width < 50 || size.height < 50) return;
    const vp = new WebMercatorViewport({ width: size.width, height: size.height });
    // Leave room for the breadcrumb (top) and the legend (bottom-left).
    // A phone has no hint row and starts with the legend folded, so it needs less.
    const phone = size.width < 600;
    const padding = {
      top: Math.min(phone ? 76 : 110, size.height * 0.3), // breadcrumb, hint and control rows
      bottom: Math.min(phone ? 52 : 110, size.height * 0.18),
      left: size.width * 0.06,
      right: size.width * 0.06,
    };
    const { longitude, latitude, zoom } = vp.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding });
    const reset = resetCount !== lastReset.current;
    lastReset.current = resetCount;
    setViewState((v) => {
      // fitBounds assumes a straight-down camera. When tilted, the near (south)
      // half is drawn larger, so zoom out a little more and aim a bit south so
      // the whole area stays above the legend.
      const pitch = flat ? 0 : reset ? TILT : (v.pitch ?? TILT);
      const tilt = pitch / TILT;
      return {
      ...v, longitude, latitude: latitude - (bbox[3] - bbox[1]) * 0.07 * tilt, zoom: Math.min(zoom - 0.08 - 0.2 * tilt, 15),
      pitch,
      bearing: reset ? 0 : v.bearing,
      transitionDuration: 900, transitionInterpolator: new FlyToInterpolator({ speed: 2 }),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bboxKey, size.width, size.height, resetCount]);

  // Tilt down to 2D / back up to 3D when the mode changes (not on first render).
  const firstFlat = useRef(true);
  useEffect(() => {
    if (firstFlat.current) { firstFlat.current = false; return; }
    setViewState((v) => ({
      ...v, pitch: flat ? 0 : TILT,
      transitionDuration: 500, transitionInterpolator: new LinearInterpolator(["pitch"]),
    }));
  }, [flat]);

  // Lift height scales with the size of the area on screen.
  const hoverH = useMemo(() => {
    if (!bbox) return 3000;
    const lat = ((bbox[1] + bbox[3]) / 2) * (Math.PI / 180);
    const dx = (bbox[2] - bbox[0]) * 111_000 * Math.cos(lat), dy = (bbox[3] - bbox[1]) * 111_000;
    return Math.hypot(dx, dy) * 0.05 * hoverScale;
  }, [bboxKey, hoverScale]); // eslint-disable-line react-hooks/exhaustive-deps

  // Animate the hovered block rising (0 → 1 over ~220ms) each time the hover changes.
  const [lift, setLift] = useState(1);
  useEffect(() => {
    if (!hoveredId) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 220);
      setLift(1 - (1 - t) ** 3); // ease-out
      if (t < 1) raf = requestAnimationFrame(step);
    };
    setLift(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [hoveredId]);

  const byId = useMemo(() => new Map(features.map((f) => [f.properties.id, f])), [features]);
  const hovered = hoveredId ? byId.get(hoveredId) : undefined;
  const selected = selectedId ? byId.get(selectedId) : undefined;
  const elevationOf = (id: string) => (id === hoveredId ? hoverH * lift : hoverH * 0.55);
  // Raised blocks (3D only): the selected area, plus the hovered one on top.
  const raised = flat ? [] : [selected, hovered].filter((f, i, a): f is AreaFeature => !!f && a.indexOf(f) === i);
  // Outlines of the hovered / selected areas, drawn at their raised height.
  const highlight = useMemo(() => {
    const out: Outline[] = [];
    for (const f of [selected, hovered]) {
      if (!f) continue;
      out.push(...rings([f], flat ? 0 : elevationOf(f.properties.id) + 1));
    }
    return out;
  }, [selected, hovered, flat, hoverH, lift]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dimming the other areas on hover means recolouring all of them, so only do
  // it when there are few enough.
  const dimOnHover = features.length <= 1500;
  // Border widths in metres, capped at the theme's pixel width: when thousands
  // of small villages fill the screen the lines shrink below a pixel instead
  // of painting over the areas, and they come back as you zoom in.
  const fine = Math.max(1, (bbox ? (bbox[2] - bbox[0]) : 1) * 111_000 / Math.max(features.length, 1) ** 0.5);

  // All areas are drawn flat with the library's own strokes, so borders always
  // sit exactly on the area edges (lines floating just above extruded tops
  // flickered in and out — depth fighting — when zoomed in). Only the hovered
  // and selected areas are extruded, as separate blocks.
  const layers = [
    new GeoJsonLayer({
      id: "context",
      parameters: FLAT,
      data: context,
      filled: true,
      stroked: true,
      getFillColor: [...theme.contextFill, 255],
      getLineColor: [...theme.contextLine, 255],
      updateTriggers: { getFillColor: theme.name, getLineColor: theme.name },
      lineWidthMinPixels: 0.8,
      pickable: false,
    }),
    new GeoJsonLayer<AreaFeature["properties"]>({
      id: "areas",
      parameters: FLAT,
      data: features,
      filled: true,
      stroked: true,
      pickable: true,
      getFillColor: (f) => {
        const c = colorOf(f.properties.id);
        const dim = dimOnHover && hoveredId && hoveredId !== f.properties.id ? 225 : 255;
        return [c[0], c[1], c[2], dim];
      },
      getLineColor: [...theme.border, 255],
      getLineWidth: fine * 0.03,
      lineWidthUnits: "meters",
      lineWidthMaxPixels: theme.borderWidth,
      material: MATERIAL,
      updateTriggers: {
        getFillColor: [colorKey, dimOnHover ? hoveredId : null],
        getLineColor: theme.name,
        getLineWidth: fine,
      },
      onHover: (info: PickingInfo) => {
        // Phones have no hover: a tap opens the area, and the mouse move the
        // browser fakes after the tap would leave a tooltip stuck on screen.
        if (!CAN_HOVER) return;
        const f = info.object as AreaFeature | undefined;
        onHover(f ? f.properties.id : null, info.x, info.y);
      },
      onClick: (info: PickingInfo) => {
        const f = info.object as AreaFeature | undefined;
        if (f) onClick(f.properties.id);
      },
    }),
    // Thicker boundaries of the level above the unit.
    new GeoJsonLayer({
      id: "major-borders",
      parameters: FLAT,
      data: major,
      filled: false,
      stroked: true,
      getLineColor: [...theme.majorLine, 255],
      getLineWidth: fine * 0.12,
      lineWidthUnits: "meters",
      lineWidthMinPixels: 0.6,
      lineWidthMaxPixels: theme.majorWidth,
      updateTriggers: { getLineColor: theme.name, getLineWidth: fine },
      pickable: false,
    }),
    new GeoJsonLayer<AreaFeature["properties"]>({
      id: "raised",
      data: raised,
      extruded: true,
      filled: true,
      pickable: false,
      getFillColor: (f) => [...colorOf(f.properties.id), 255],
      getElevation: (f) => elevationOf(f.properties.id),
      material: MATERIAL,
      updateTriggers: { getFillColor: colorKey, getElevation: [hoveredId, selectedId, hoverH, lift] },
    }),
    new PathLayer<Outline>({
      id: "highlight",
      data: highlight,
      getPath: (o) => o.path,
      getColor: [...theme.selectedLine, 255],
      getWidth: theme.selectedWidth,
      widthUnits: "pixels",
      updateTriggers: { getColor: theme.name, getWidth: theme.name },
      pickable: false,
    }),
  ];

  // deck.gl builds its picking buffer on the first pick. A mouse hovers before it
  // clicks, but on a phone the first tap is that first pick and comes back empty,
  // so the tap is lost. Pick once after the first draw to get it ready.
  const deckRef = useRef<DeckGLRef>(null);
  const warmed = useRef(false);
  const warmUp = () => {
    if (deckHandle) deckHandle.current = deckRef.current?.deck ?? null;
    if (warmed.current || !features.length) return;
    warmed.current = true;
    deckRef.current?.pickObject({ x: 1, y: 1 });
  };

  return (
    <div ref={ref} className="map" onMouseLeave={() => onHover(null, 0, 0)}>
      <DeckGL
        ref={deckRef}
        onAfterRender={warmUp}
        viewState={viewState}
        onViewStateChange={({ viewState: v }) => setViewState(v as MapViewState)}
        controller={{ dragRotate: true, touchRotate: true }}
        layers={layers}
        effects={[LIGHTING]}
        getCursor={({ isHovering, isDragging }) => (isDragging ? "grabbing" : isHovering ? "pointer" : "grab")}
      />
    </div>
  );
}
