import { useEffect, useRef, useState } from 'react';
import { calibrate, type CalibrateRequest } from '../lib/api';
import type { SceneCalibration } from '../lib/calibration';
import { formatFeetInches, parseFeetInches } from '../lib/units';
import { edgeLengthFromSubsegment, lineIntersect, paddedToRaw, projectPadded } from '../lib/perspective';

interface Props {
  onCalibrated: (cal: SceneCalibration, imageUrl: string, imageFile: File) => void;
}

type Pt = [number, number];
type Dim = 'w' | 'l' | 'h';

// Default box as fractions of the image (floor + ceiling, traced 0→1→2→3).
const DEF_FLOOR: Pt[] = [[0.10, 0.90], [0.32, 0.62], [0.68, 0.62], [0.90, 0.90]];
const DEF_CEIL: Pt[] = [[0.10, 0.30], [0.32, 0.15], [0.68, 0.15], [0.90, 0.30]];

// The 12 cuboid edges. Each contributes to one metric dimension (w, l, or h).
interface Edge { id: string; group: 'floor' | 'ceil' | 'vert'; ai: number; bi: number; dim: Dim }
const EDGES: Edge[] = [
  { id: 'f01', group: 'floor', ai: 0, bi: 1, dim: 'w' },
  { id: 'f12', group: 'floor', ai: 1, bi: 2, dim: 'l' },
  { id: 'f23', group: 'floor', ai: 2, bi: 3, dim: 'w' },
  { id: 'f30', group: 'floor', ai: 3, bi: 0, dim: 'l' },
  { id: 'c01', group: 'ceil', ai: 0, bi: 1, dim: 'w' },
  { id: 'c12', group: 'ceil', ai: 1, bi: 2, dim: 'l' },
  { id: 'c23', group: 'ceil', ai: 2, bi: 3, dim: 'w' },
  { id: 'c30', group: 'ceil', ai: 3, bi: 0, dim: 'l' },
  { id: 'v0', group: 'vert', ai: 0, bi: 0, dim: 'h' },
  { id: 'v1', group: 'vert', ai: 1, bi: 1, dim: 'h' },
  { id: 'v2', group: 'vert', ai: 2, bi: 2, dim: 'h' },
  { id: 'v3', group: 'vert', ai: 3, bi: 3, dim: 'h' },
];
const DIM_NAME: Record<Dim, string> = { w: 'Width', l: 'Depth', h: 'Height' };

// Each edge's world-parallel partner — their image lines meet at the edge's vanishing point.
const PARTNER: Record<string, string> = {
  f01: 'f23', f23: 'f01', f12: 'f30', f30: 'f12',
  c01: 'c23', c23: 'c01', c12: 'c30', c30: 'c12',
  v0: 'v2', v2: 'v0', v1: 'v3', v3: 'v1',
};

export function CalibrationCanvas({ onCalibrated }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState('');
  const [nat, setNat] = useState<[number, number] | null>(null);
  const [floor, setFloor] = useState<Pt[]>([]);
  const [ceil, setCeil] = useState<Pt[]>([]);
  const [measured, setMeasured] = useState<Record<string, number>>({}); // edgeId -> meters
  const [lockVert, setLockVert] = useState(true); // ceiling node shares floor node's X (straight walls)
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [lenInput, setLenInput] = useState('');
  const [measMode, setMeasMode] = useState<'whole' | 'part'>('whole');
  const [subPts, setSubPts] = useState<{ a: number; b: number }>({ a: 0.3, b: 0.7 }); // fractions along edge
  const [subInput, setSubInput] = useState("3'");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setImageUrl(URL.createObjectURL(f));
    setMeasured({});
    setSelEdge(null);
    setError('');
  }

  function onImgLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget;
    const nw = img.naturalWidth, nh = img.naturalHeight;
    setNat([nw, nh]);
    setFloor(DEF_FLOOR.map(([x, y]) => [x * nw, y * nh]));
    setCeil(DEF_CEIL.map(([x, y]) => [x * nw, y * nh]));
  }

  function toNat(clientX: number, clientY: number): Pt {
    const r = imgRef.current!.getBoundingClientRect();
    const [nw, nh] = nat!;
    return [((clientX - r.left) / r.width) * nw, ((clientY - r.top) / r.height) * nh];
  }

  function moveNode(group: 'floor' | 'ceil', idx: number, p: Pt) {
    if (group === 'floor') {
      setFloor((prev) => prev.map((n, i) => (i === idx ? p : n)));
      // Straight walls: the ceiling corner tracks the floor corner's X.
      if (lockVert) setCeil((prev) => prev.map((n, i) => (i === idx ? [p[0], n[1]] : n)));
    } else {
      setCeil((prev) => prev.map((n, i) => {
        if (i !== idx) return n;
        return lockVert ? [floor[idx][0], p[1]] : p; // locked: only height (Y) is free
      }));
    }
  }

  function toggleLock(v: boolean) {
    setLockVert(v);
    if (v) setCeil((prev) => prev.map((n, i) => [floor[i][0], n[1]])); // snap X onto floor nodes
  }

  function edgeEnds(e: Edge): [Pt, Pt] | null {
    if (!floor.length || !ceil.length) return null;
    if (e.group === 'floor') return [floor[e.ai], floor[e.bi]];
    if (e.group === 'ceil') return [ceil[e.ai], ceil[e.bi]];
    return [floor[e.ai], ceil[e.ai]];
  }

  function selectEdge(id: string) {
    setSelEdge(id);
    setMeasMode('whole');
    setSubPts({ a: 0.3, b: 0.7 });
    setLenInput(measured[id] != null ? formatFeetInches(measured[id]) : '');
    setError('');
  }

  function setLength() {
    if (!selEdge) return;
    const m = parseFeetInches(lenInput);
    if (!(m > 0)) return;
    setMeasured((prev) => ({ ...prev, [selEdge]: m }));
    setSelEdge(null);
    setLenInput('');
  }

  // Vanishing point of an edge = intersection of its line with its parallel partner's line.
  function vanishingPoint(e: Edge): Pt | null {
    const partner = EDGES.find((p) => p.id === PARTNER[e.id]);
    const ends = edgeEnds(e), pends = partner && edgeEnds(partner);
    if (!ends || !pends) return null;
    return lineIntersect(ends[0], ends[1], pends[0], pends[1]);
  }

  // Measure a known PART of the edge (e.g. a door) → compute the full edge length.
  function setPartLength() {
    const e = selEdge ? EDGES.find((x) => x.id === selEdge) : null;
    if (!e) return;
    const sub = parseFeetInches(subInput);
    if (!(sub > 0)) return;
    const ends = edgeEnds(e);
    if (!ends) return;
    const full = edgeLengthFromSubsegment(ends[0], ends[1], vanishingPoint(e), subPts.a, subPts.b, sub);
    if (!(full > 0) || !isFinite(full)) { setError('Could not compute — spread the two pins apart.'); return; }
    setMeasured((prev) => ({ ...prev, [e.id]: full }));
    setSelEdge(null);
  }

  // A measured edge fills its dimension slot (opposite edges are equal on a cuboid).
  const dims: Partial<Record<Dim, number>> = {};
  for (const e of EDGES) if (measured[e.id] != null) dims[e.dim] = measured[e.id];
  const ready = !!file && !!nat && dims.w != null && dims.l != null && dims.h != null;

  function buildRequest(): CalibrateRequest | null {
    if (!ready || !file) return null;
    return {
      image: file,
      floorCornersPx: floor,
      floorDimsM: { w: dims.w!, l: dims.l! },
      wallTops: {
        height_m: dims.h!,
        tops: ceil.map((c, i) => [i, c[0], c[1]] as [number, number, number]),
      },
    };
  }

  // Live fit check: whenever the box/measurements change, re-calibrate (debounced) and
  // overlay the RECOVERED floor on the photo. If the cyan outline matches your orange box
  // and the fit is green, the calibration is good; if it falls short (usually the depth),
  // fix that dimension before continuing.
  const [fit, setFit] = useState<{ reproj: number; outline: Pt[]; warning?: string } | null>(null);
  const fitTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const req = buildRequest();
    if (!req || !nat) { setFit(null); return; }
    clearTimeout(fitTimer.current);
    let cancelled = false;
    fitTimer.current = window.setTimeout(async () => {
      try {
        const cal = await calibrate(req);
        if (cancelled) return;
        const cb = cal.frame.crop_box;
        const outline = cal.floor_polygon.map(([x, z]) =>
          paddedToRaw(projectPadded(cal.K, cal.R, cal.t, [x, 0, z]), cb, nat[0], nat[1]));
        setFit({ reproj: cal.reproj_error_px, outline, warning: cal.warning });
      } catch { if (!cancelled) setFit(null); }
    }, 500);
    return () => { cancelled = true; clearTimeout(fitTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(floor), JSON.stringify(ceil), JSON.stringify(measured), file, nat?.[0]]);

  async function onCalibrate() {
    const req = buildRequest();
    if (!req || !file) return;
    setBusy(true);
    setError('');
    try {
      const cal = await calibrate(req);
      onCalibrated(cal, imageUrl, file);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const sel = selEdge ? EDGES.find((e) => e.id === selEdge)! : null;

  return (
    <div className="calibration">
      <div className="panel">
        <h2>1 · Fit the box to the room</h2>
        <input type="file" accept="image/*" onChange={onPickFile} />
        <p className="hint">
          Drag the <b>8 dots</b> onto the room's floor (orange) and ceiling (blue) corners.
          Then click an <b>edge</b> and enter its real length. You need one Width, one Depth,
          and one Height.
        </p>
        <label className="toggle">
          <input type="checkbox" checked={lockVert} onChange={(e) => toggleLock(e.target.checked)} />
          Straight walls (ceiling dots stay above floor dots)
        </label>

        <h3>Measurements</h3>
        <div className="dim-status">
          {(['w', 'l', 'h'] as Dim[]).map((d) => (
            <div key={d} className={dims[d] != null ? 'dim on' : 'dim'}>
              <span>{DIM_NAME[d]}</span>
              <b>{dims[d] != null ? formatFeetInches(dims[d]!) : '—'}</b>
            </div>
          ))}
        </div>

        {sel && (
          <div className="edge-edit">
            <div className="mini">{DIM_NAME[sel.dim]} edge selected:</div>
            <div className="seg">
              <button className={measMode === 'whole' ? 'on' : 'off'} onClick={() => setMeasMode('whole')}>Whole edge</button>
              <button className={measMode === 'part' ? 'on' : 'off'} onClick={() => setMeasMode('part')}>Part (e.g. door)</button>
            </div>
            {measMode === 'whole' ? (
              <div className="row">
                <input autoFocus value={lenInput} placeholder={`e.g. 12' 6"`}
                  onChange={(e) => setLenInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && setLength()} />
                <button onClick={setLength}>Set</button>
              </div>
            ) : (
              <>
                <p className="hint tiny">Drag the two yellow pins onto a known part of this edge (e.g. a door), then enter its real length — we compute the rest.</p>
                <div className="row">
                  <input autoFocus value={subInput} placeholder={`e.g. 3'`}
                    onChange={(e) => setSubInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && setPartLength()} />
                  <button onClick={setPartLength}>Set</button>
                </div>
              </>
            )}
            {measured[sel.id] != null && (
              <div className="mini">this edge = <b>{formatFeetInches(measured[sel.id])}</b>
                {' '}<button className="ghost" onClick={() => {
                  setMeasured((p) => { const n = { ...p }; delete n[sel.id]; return n; });
                  setSelEdge(null);
                }}>Clear</button></div>
            )}
          </div>
        )}

        {fit && (() => {
          const good = fit.reproj <= 5 && !fit.warning;
          return (
            <p className={`fit ${good ? 'good' : 'bad'}`}>
              fit {good ? '✓' : '⚠'} reproj {fit.reproj.toFixed(1)} px
              {fit.reproj > 5 && !fit.warning && <> — the dashed floor is the recovered fit; adjust the dimension that makes it match (usually Depth)</>}
              {fit.warning && <><br />{fit.warning}</>}
            </p>
          );
        })()}
        <div className="actions">
          <button disabled={!ready || busy} onClick={onCalibrate}>
            {busy ? 'Calibrating…' : 'Calibrate →'}
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>

      {imageUrl && (
        <div className="image-wrap">
          <img ref={imgRef} src={imageUrl} alt="room" onLoad={onImgLoad} draggable={false} />
          {nat && floor.length === 4 && ceil.length === 4 && (
            <svg className="box-svg" viewBox={`0 0 ${nat[0]} ${nat[1]}`} preserveAspectRatio="none">
              {fit && (
                <polygon points={fit.outline.map((p) => `${p[0]},${p[1]}`).join(' ')}
                  className={`recovered-floor ${fit.reproj <= 5 && !fit.warning ? 'good' : 'bad'}`} />
              )}
              {EDGES.map((e) => {
                const ends = edgeEnds(e);
                if (!ends) return null;
                const [a, b] = ends;
                const cls = [
                  'edge', e.group,
                  measured[e.id] != null ? 'measured' : '',
                  selEdge === e.id ? 'sel' : '',
                ].join(' ');
                return (
                  <g key={e.id} data-edge={e.id} onClick={() => selectEdge(e.id)}>
                    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="edge-hit" />
                    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className={cls} />
                    {measured[e.id] != null && (
                      <text x={(a[0] + b[0]) / 2} y={(a[1] + b[1]) / 2} className="edge-label">
                        {formatFeetInches(measured[e.id])}
                      </text>
                    )}
                  </g>
                );
              })}
              {sel && measMode === 'part' && (() => {
                const ends = edgeEnds(sel);
                if (!ends) return null;
                const [A, B] = ends;
                const at = (f: number): Pt => [A[0] + f * (B[0] - A[0]), A[1] + f * (B[1] - A[1])];
                const p1 = at(subPts.a), p2 = at(subPts.b);
                return <line x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]} className="door-seg" />;
              })()}
            </svg>
          )}
          {sel && measMode === 'part' && nat && (() => {
            const ends = edgeEnds(sel);
            if (!ends) return null;
            const [A, B] = ends;
            const AB: Pt = [B[0] - A[0], B[1] - A[1]];
            const len2 = AB[0] * AB[0] + AB[1] * AB[1];
            const projFrac = (cx: number, cy: number) => {
              const p = toNat(cx, cy);
              const f = ((p[0] - A[0]) * AB[0] + (p[1] - A[1]) * AB[1]) / len2;
              return Math.max(0, Math.min(1, f));
            };
            return (['a', 'b'] as const).map((key) => {
              const f = subPts[key];
              const x = A[0] + f * AB[0], y = A[1] + f * AB[1];
              return (
                <div key={key} className="sub-pin"
                  style={{ left: `${(x / nat[0]) * 100}%`, top: `${(y / nat[1]) * 100}%` }}
                  onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); }}
                  onPointerMove={(e) => { if (e.buttons === 1) setSubPts((p) => ({ ...p, [key]: projFrac(e.clientX, e.clientY) })); }}
                />
              );
            });
          })()}
          {nat && (['floor', 'ceil'] as const).flatMap((group) =>
            (group === 'floor' ? floor : ceil).map((n, i) => (
              <div
                key={`${group}${i}`}
                className={`box-node ${group}`}
                style={{ left: `${(n[0] / nat[0]) * 100}%`, top: `${(n[1] / nat[1]) * 100}%` }}
                onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); }}
                onPointerMove={(e) => { if (e.buttons === 1) moveNode(group, i, toNat(e.clientX, e.clientY)); }}
              >{i + 1}</div>
            )))}
        </div>
      )}
    </div>
  );
}
