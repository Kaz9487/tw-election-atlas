// "匯出圖片": a button that opens a small panel to title and download the
// current map as a PNG figure (see exportImage.ts).
import { useEffect, useRef, useState } from "react";
import type { Deck } from "@deck.gl/core";
import { downloadBlob, fileName, renderMapImage, type LegendSpec } from "./exportImage";

interface Props {
  getDeck: () => Deck | null;
  defaultTitle: string;
  defaultSubtitle: string;
  legend: LegendSpec | null;
  source: string;
  /** Called before rendering (e.g. to clear a hover highlight). */
  onBefore?: () => void;
}

export default function ExportPanel({ getDeck, defaultTitle, defaultSubtitle, legend, source, onBefore }: Props) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle);
  const [subtitle, setSubtitle] = useState(defaultSubtitle);
  const [width, setWidth] = useState(1800);
  const [withLegend, setWithLegend] = useState(true);
  const [crop, setCrop] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Each time the panel opens, start from the current map's title.
  useEffect(() => {
    if (open) { setTitle(defaultTitle); setSubtitle(defaultSubtitle); setError(null); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  const run = async () => {
    const deck = getDeck();
    if (!deck) { setError("地圖尚未載入完成"); return; }
    setBusy(true);
    setError(null);
    try {
      onBefore?.();
      const blob = await renderMapImage({ deck, title, subtitle, legend: withLegend ? legend : null, source, width, crop });
      downloadBlob(blob, fileName(title + (subtitle ? `_${subtitle}` : "")));
      setOpen(false);
    } catch (e) {
      setError(`匯出失敗：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="export" ref={box}>
      <button className="reset export-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              title="匯出地圖圖片（PNG）" aria-label="匯出地圖圖片">⤓</button>
      {open && (
        <div className="export-pop" role="dialog" aria-label="匯出地圖圖片"
             onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          <label className="export-field">標題
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="export-field">副標題
            <input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
          </label>
          <div className="export-row">
            <span>圖片寬度</span>
            <div className="seg" role="radiogroup" aria-label="圖片寬度（像素）">
              {[1200, 1800, 2400].map((n) => (
                <button key={n} role="radio" aria-checked={width === n} className={width === n ? "on" : ""}
                        onClick={() => setWidth(n)}>{n}</button>
              ))}
            </div>
          </div>
          <label className="export-check"><input type="checkbox" checked={withLegend} onChange={(e) => setWithLegend(e.target.checked)} disabled={!legend} />附圖例</label>
          <label className="export-check"><input type="checkbox" checked={crop} onChange={(e) => setCrop(e.target.checked)} />裁掉地圖周圍的空白</label>
          <p className="export-note muted">以目前的視角與配色重新繪製，不含按鈕與提示框；寬度單位為像素。</p>
          {error && <p className="export-error">{error}</p>}
          <button className="export-go" onClick={run} disabled={busy}>{busy ? "產生中…" : "下載 PNG"}</button>
        </div>
      )}
    </div>
  );
}
