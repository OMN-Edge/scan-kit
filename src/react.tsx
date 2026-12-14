import { useEffect, useRef, useState } from 'react';
import { greys, type Slice } from './dicom.js';
import type { ScanSource } from './scan.js';

/** The viewer's few words, in the app's language. */
export interface ViewerWords {
  /** "Slice 3 of 318". */
  slice: (n: number, of: number) => string;
  previous: string;
  next: string;
  /** The slider's name. */
  slider: string;
  /** While a slice is being fetched. */
  loading: string;
  /** A slice that did not come, or cannot be shown. */
  failed: string;
}

/**
 * A scan, slice by slice, as it was saved: through the slices it was taken in, each drawn with the display settings saved in its file (or the scan's own range of values when it
 * saves none), fitted to the width with each stored pixel drawn as it is (no smoothing). Moving through the slices is all it does: no ruler, no brightness or contrast, no
 * filter, no other plane, no 3D, no mark. That is the whole of it on purpose, so a viewer built on it stays one that only shows what was stored. Arrow keys and the slider move it.
 * Each slice is asked of `source` when it is shown; the last one drawn stays while the next comes, and goes if it does not.
 */
export function ScanViewer({ source, words, className = '' }: { source: ScanSource; words: ViewerWords; className?: string }) {
  const [at, setAt] = useState(Math.floor(source.count / 2));
  // Another scan given: its own middle slice, never a place past its end.
  const [was, setWas] = useState(source);
  if (was !== source) { setWas(source); setAt(Math.floor(source.count / 2)); }
  const [shown, setShown] = useState<{ i: number; slice: Slice } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let gone = false;
    setState('loading');
    source.slice(at).then(r => {
      if (gone) return;
      // A slice that cannot be shown leaves nothing of the one before on the screen, which would pass for it.
      if (r.ok) { setShown({ i: at, slice: r.slice }); setState('ready'); } else { setShown(null); setState('failed'); }
    }).catch(() => { if (!gone) { setShown(null); setState('failed'); } });
    return () => { gone = true; };
  }, [source, at]);
  useEffect(() => {
    const c = canvas.current, s = shown?.slice;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    if (!s) { ctx.clearRect(0, 0, c.width, c.height); return; }
    c.width = s.columns; c.height = s.rows;
    ctx.putImageData(new ImageData(greys(s, source.range), s.columns, s.rows), 0, 0);
  }, [shown, source]);
  const go = (n: number) => setAt(i => Math.max(0, Math.min(source.count - 1, i + n)));
  const s = shown?.slice;
  if (source.count === 0) return <div className={`sk-viewer ${className}`}><p className="sk-failed" role="alert">{words.failed}</p></div>;
  return (
    <div className={`sk-viewer ${className}`} onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); go(-1); } if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); go(1); } }}>
      <div className="sk-frame" aria-busy={state === 'loading'}>
        <canvas ref={canvas} role="img" aria-label={words.slice(at + 1, source.count)} className="sk-canvas" style={s ? { aspectRatio: `${s.columns} / ${s.rows}` } : undefined} />
        {state === 'failed' && <p className="sk-failed" role="alert">{words.failed}</p>}
        {state === 'loading' && !s && <p className="sk-loading" role="status">{words.loading}</p>}
      </div>
      <div className="sk-controls">
        <button type="button" className="sk-step" onClick={() => go(-1)} aria-label={words.previous}>←</button>
        <input type="range" className="sk-slider" min={1} max={source.count} value={at + 1} onChange={e => setAt(Number(e.target.value) - 1)} aria-label={words.slider} />
        <button type="button" className="sk-step" onClick={() => go(1)} aria-label={words.next}>→</button>
        <span className="sk-count" aria-live="polite">{words.slice(at + 1, source.count)}</span>
      </div>
    </div>
  );
}
