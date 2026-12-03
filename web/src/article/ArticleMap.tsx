// A small flat map for the article: areas coloured by a value, a hover
// tooltip, optional click. Scroll-wheel zoom is off so the page scrolls past it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import DeckGL, { type DeckGLRef } from "@deck.gl/react";
import { GeoJsonLayer } from "@deck.gl/layers";
import { WebMercatorViewport, type MapViewState, type PickingInfo } from "@deck.gl/core";
import type { AreaFeature } from "../data";
import type { RGB } from "../color";
import type { Theme } from "../theme";
import { featuresBBox, type BBox } from "../MapView";
import ExportPanel from "../ExportPanel";
import type { LegendSpec } from "../exportImage";

const FLAT = { depthCompare: "always", depthWriteEnabled: false } as const;

interface Props {
  features: AreaFeature[];
  colorOf: (id: string) => RGB;
  colorKey: string;
  /** Thicker lines drawn over the areas (e.g. county borders). */
  outlines?: AreaFeature[];
  /** Grey ground under the areas (e.g. the rest of the county). */
  context?: AreaFeature[];
  /** Frame these instead of all features. */
  frame?: AreaFeature[];
  selectedId?: string | null;
  tooltip: (id: string) => ReactNode;
  onClick?: (id: string) => void;
  theme: Theme;
  height: number;
  label: string;
  /** Offer a PNG download of the map with this title, legend and source. */
  exportInfo?: { title: string; subtitle?: string; legend: LegendSpec | null; source: string };
}

export default function ArticleMap({ features, colorOf, colorKey, outlines = [], context = [], frame, selectedId,
  tooltip, onClick, theme, height, label, exportInfo }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const deckRef = useRef<DeckGLRef>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width || 600);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bbox: BBox | null = useMemo(() => featuresBBox(frame ?? features), [frame, features]);
  const [view, setView] = useState<MapViewState | null>(null);
  const bboxKey = bbox?.join(",");
  useEffect(() => {
    if (!bbox || width < 50) return;
    const vp = new WebMercatorViewport({ width, height });
    const pad = Math.min(24, width * 0.04);
    const { longitude, latitude, zoom } = vp.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: pad });
    setView({ longitude, latitude, zoom: Math.min(zoom, 14), pitch: 0, bearing: 0 });
  }, [bboxKey, width, height]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = useMemo(() => features.filter((f) => f.properties.id === selectedId || f.properties.id === hover?.id),
    [features, selectedId, hover?.id]);

  const layers = [
    new GeoJsonLayer({
      id: "context", parameters: FLAT, data: context, filled: true, stroked: true,
      getFillColor: [...theme.contextFill, 255], getLineColor: [...theme.contextLine, 255],
      lineWidthMinPixels: 0.5, updateTriggers: { getFillColor: theme.name, getLineColor: theme.name },
    }),
    new GeoJsonLayer<AreaFeature["properties"]>({
      id: "areas", parameters: FLAT, data: features, filled: true, stroked: true, pickable: true,
      getFillColor: (f) => [...colorOf(f.properties.id), 255],
      getLineColor: [...theme.border, 255], lineWidthMinPixels: theme.borderWidth, lineWidthMaxPixels: theme.borderWidth,
      updateTriggers: { getFillColor: colorKey, getLineColor: theme.name },
      onHover: (info: PickingInfo) => {
        const f = info.object as AreaFeature | undefined;
        setHover(f ? { id: f.properties.id, x: info.x, y: info.y } : null);
      },
      onClick: (info: PickingInfo) => {
        const f = info.object as AreaFeature | undefined;
        if (f && onClick) onClick(f.properties.id);
      },
    }),
    new GeoJsonLayer({
      id: "outlines", parameters: FLAT, data: outlines, filled: false, stroked: true,
      getLineColor: [...theme.majorLine, 255], lineWidthMinPixels: theme.majorWidth, lineWidthMaxPixels: theme.majorWidth,
      updateTriggers: { getLineColor: theme.name },
    }),
    new GeoJsonLayer({
      id: "selected", parameters: FLAT, data: selected, filled: false, stroked: true,
      getLineColor: [...theme.selectedLine, 255], lineWidthMinPixels: 2, lineWidthMaxPixels: 2,
      updateTriggers: { getLineColor: theme.name },
    }),
  ];

  const tipLeft = hover ? Math.max(0, Math.min(hover.x + 14, width - 230)) : 0;
  return (
    <div className="amap-wrap">
    <div ref={ref} className="amap" style={{ height }} role="img" aria-label={label}
         onMouseLeave={() => setHover(null)}>
      {view && (
        <DeckGL
          ref={deckRef}
          viewState={view}
          onViewStateChange={({ viewState }) => setView(viewState as MapViewState)}
          controller={{ scrollZoom: false, dragRotate: false, touchRotate: false, doubleClickZoom: true }}
          layers={layers}
          getCursor={({ isHovering, isDragging }) => (isDragging ? "grabbing" : isHovering && onClick ? "pointer" : "grab")}
        />
      )}
    </div>
    {/* Outside the clipped map box, so a long tooltip near an edge is not cut off;
        in the lower half it opens upwards. */}
    {hover && (
      <div className="tooltip amap-tip"
           style={hover.y > height / 2
             ? { left: tipLeft, bottom: height - hover.y + 10 }
             : { left: tipLeft, top: hover.y + 14 }}>
        {tooltip(hover.id)}
      </div>
    )}
    {exportInfo && (
      <div className="amap-export">
        <ExportPanel getDeck={() => deckRef.current?.deck ?? null} defaultTitle={exportInfo.title}
                     defaultSubtitle={exportInfo.subtitle ?? ""} legend={exportInfo.legend} source={exportInfo.source}
                     onBefore={() => setHover(null)} />
      </div>
    )}
    </div>
  );
}
