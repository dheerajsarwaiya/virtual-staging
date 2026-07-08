import { useMemo, useRef, useState } from 'react';
import { calibrate } from '../lib/api';
import type { SceneCalibration } from '../lib/calibration';
import { formatFeetInches, parseFeetInches } from '../lib/units';

interface Props {
  onCalibrated: (cal: SceneCalibration, imageUrl: string, imageFile: File) => void;
}

type Shape = 'rect' | 'quad';
type RefMode = 'none' | 'ceiling' | 'corners' | 'farwall';
type Pt = [number, number];

const REF_WANTED: Record<RefMode, number> = { none: 0, ceiling: 4, corners: 4, farwall: 2 };

function LengthField({ label, value, onChange }: {
  label: string; value: string; onChange: (v: string) => void;
}) {
  const m = parseFeetInches(value);
  return (
    <label className="len">
      <span>{label}</span>
      <input value={value} placeholder={`e.g. 12' 6"`} onChange={(e) => onChange(e.target.value)} />
      <em>{value && !isNaN(m) ? formatFeetInches(m) : '—'}</em>
    </label>
  );
}

export function CalibrationCanvas({ onCalibrated }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState('');
  const [shape, setShape] = useState<Shape>('rect');

  const [clicks, setClicks] = useState<Pt[]>([]);     // 4 floor corners (raw px)
  const [refClicks, setRefClicks] = useState<Pt[]>([]); // height-reference clicks (raw px)

  // Rectangle inputs
  const [widthS, setWidthS] = useState("12'");
  const [lengthS, setLengthS] = useState("14'");
  // Quad inputs
  const [s12, setS12] = useState("12'");
  const [s23, setS23] = useState("14'");
  const [s34, setS34] = useState("12'");
  const [s41, setS41] = useState("14'");
  const [diag, setDiag] = useState("18' 5\"");
  const [quadConstraint, setQuadConstraint] = useState<'diagonal' | 'right'>('right');
  const [rightCorner, setRightCorner] = useState(0); // 0-based corner known to be 90°
  // Height reference (default: fit a box using the ceiling corners — most robust)
  const [refMode, setRefMode] = useState<RefMode>('ceiling');
  const [refHeight, setRefHeight] = useState("8'");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);

  const refWanted = REF_WANTED[refMode];
  const phase: 'floor' | 'ref' | 'done' =
    clicks.length < 4 ? 'floor' : refClicks.length < refWanted ? 'ref' : 'done';

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setImageUrl(URL.createObjectURL(f));
    setClicks([]);
    setRefClicks([]);
    setError('');
  }

  function toRaw(e: React.MouseEvent<HTMLImageElement>): Pt {
    const img = imgRef.current!;
    const rect = img.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) / rect.width) * img.naturalWidth,
      ((e.clientY - rect.top) / rect.height) * img.naturalHeight,
    ];
  }

  function onImageClick(e: React.MouseEvent<HTMLImageElement>) {
    const p = toRaw(e);
    if (phase === 'floor') setClicks([...clicks, p]);
    else if (phase === 'ref') setRefClicks([...refClicks, p]);
  }

  function onSetRefMode(m: RefMode) {
    setRefMode(m);
    setRefClicks([]);
    setRefHeight(m === 'corners' ? "1'" : "8'"); // room/wall height vs a 1 ft mark
  }

  // Which floor corner each reference click belongs to. 'ceiling'/'corners' are in
  // order (ref i sits above corner i); 'farwall' picks the nearest floor corner.
  const refIndices = useMemo(
    () => refClicks.map((w, i) => {
      if (refMode === 'ceiling' || refMode === 'corners') return i;
      let best = 0, bestD = Infinity;
      clicks.forEach((c, j) => {
        const d = (c[0] - w[0]) ** 2 + (c[1] - w[1]) ** 2;
        if (d < bestD) { bestD = d; best = j; }
      });
      return best;
    }),
    [refClicks, clicks, refMode],
  );

  async function onCalibrate() {
    if (!file || clicks.length !== 4) return;
    setBusy(true);
    setError('');
    try {
      const req: Parameters<typeof calibrate>[0] = { image: file, floorCornersPx: clicks };
      if (shape === 'rect') {
        req.floorDimsM = { w: parseFeetInches(widthS), l: parseFeetInches(lengthS) };
      } else {
        const sides = [parseFeetInches(s12), parseFeetInches(s23), parseFeetInches(s34), parseFeetInches(s41)] as [number, number, number, number];
        req.floorQuadM = quadConstraint === 'right'
          ? { sides, right_angle_corner: rightCorner }
          : { sides, diagonal: parseFeetInches(diag) };
      }
      if (refMode !== 'none' && refClicks.length === refWanted) {
        req.wallTops = {
          height_m: parseFeetInches(refHeight),
          tops: refClicks.map((w, i) => [refIndices[i], w[0], w[1]] as [number, number, number]),
        };
      }
      const cal = await calibrate(req);
      onCalibrated(cal, imageUrl, file);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const sidesOk = [s12, s23, s34, s41].every((s) => parseFeetInches(s) > 0);
  const lengthsOk = shape === 'rect'
    ? parseFeetInches(widthS) > 0 && parseFeetInches(lengthS) > 0
    : sidesOk && (quadConstraint === 'right' || parseFeetInches(diag) > 0);
  const refOk = refMode === 'none'
    || (parseFeetInches(refHeight) > 0 && refClicks.length === refWanted);
  const ready = !!file && clicks.length === 4 && lengthsOk && refOk;

  const refLabel = refMode === 'ceiling'
    ? `Now click the 4 CEILING corners directly above each floor corner, in order 1→2→3→4. ${refClicks.length}/4`
    : refMode === 'corners'
      ? `Click ~${refHeight || '1 ft'} above each corner, in order 1→2→3→4. ${refClicks.length}/4`
      : `Click the 2 top corners of the FAR wall. ${refClicks.length}/2`;
  const hint = phase === 'floor'
    ? `Click the 4 floor corners in order, tracing the perimeter (corner 1→2 is the ${shape === 'rect' ? 'width' : 'first side'} edge). ${clicks.length}/4`
    : phase === 'ref' ? refLabel : 'All set — Calibrate.';

  return (
    <div className="calibration">
      <div className="panel">
        <h2>1 · Calibrate the room</h2>
        <input type="file" accept="image/*" onChange={onPickFile} />

        <div className="seg">
          <button className={shape === 'rect' ? 'on' : 'off'} onClick={() => setShape('rect')}>Rectangle</button>
          <button className={shape === 'quad' ? 'on' : 'off'} onClick={() => setShape('quad')}>Measured quad</button>
        </div>

        <p className="hint">{hint}</p>

        {shape === 'rect' ? (
          <div className="fields">
            <LengthField label="Width (1→2)" value={widthS} onChange={setWidthS} />
            <LengthField label="Length (2→3)" value={lengthS} onChange={setLengthS} />
          </div>
        ) : (
          <div className="fields">
            <LengthField label="Side 1→2" value={s12} onChange={setS12} />
            <LengthField label="Side 2→3" value={s23} onChange={setS23} />
            <LengthField label="Side 3→4" value={s34} onChange={setS34} />
            <LengthField label="Side 4→1" value={s41} onChange={setS41} />
            <p className="hint tiny">4 sides alone don't fix the shape — add one more constraint:</p>
            <div className="seg vert">
              <button className={quadConstraint === 'right' ? 'on' : 'off'} onClick={() => setQuadConstraint('right')}>A 90° corner</button>
              <button className={quadConstraint === 'diagonal' ? 'on' : 'off'} onClick={() => setQuadConstraint('diagonal')}>Diagonal</button>
            </div>
            {quadConstraint === 'right' ? (
              <label className="len">
                <span>Square corner</span>
                <select value={rightCorner} onChange={(e) => setRightCorner(Number(e.target.value))}>
                  <option value={0}>Corner 1</option>
                  <option value={1}>Corner 2</option>
                  <option value={2}>Corner 3</option>
                  <option value={3}>Corner 4</option>
                </select>
                <em>90°</em>
              </label>
            ) : (
              <LengthField label="Diagonal 1→3" value={diag} onChange={setDiag} />
            )}
          </div>
        )}

        <h3>Height reference</h3>
        <p className="hint tiny">Fixes the vertical scale so tall/near objects don't blow up. Ceiling is most accurate — it fits a box to the room.</p>
        <div className="seg vert">
          <button className={refMode === 'ceiling' ? 'on' : 'off'} onClick={() => onSetRefMode('ceiling')}>Ceiling (box)</button>
          <button className={refMode === 'corners' ? 'on' : 'off'} onClick={() => onSetRefMode('corners')}>1 ft / corner</button>
          <button className={refMode === 'farwall' ? 'on' : 'off'} onClick={() => onSetRefMode('farwall')}>Far wall</button>
          <button className={refMode === 'none' ? 'on' : 'off'} onClick={() => onSetRefMode('none')}>None</button>
        </div>
        {refMode !== 'none' && (
          <div className="fields">
            <LengthField
              label={refMode === 'ceiling' ? 'Ceiling height' : refMode === 'corners' ? 'Height / corner' : 'Wall height'}
              value={refHeight} onChange={setRefHeight} />
          </div>
        )}

        <div className="actions">
          <button disabled={!ready || busy} onClick={onCalibrate}>
            {busy ? 'Calibrating…' : 'Calibrate →'}
          </button>
          {(clicks.length > 0 || refClicks.length > 0) && (
            <button className="ghost" onClick={() => { setClicks([]); setRefClicks([]); }}>Reset clicks</button>
          )}
        </div>
        {error && <p className="error">{error}</p>}
      </div>

      {imageUrl && (
        <div className="image-wrap">
          <img ref={imgRef} src={imageUrl} alt="room" onClick={onImageClick} draggable={false} />
          {(() => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            const poly = (pts: Pt[]) => pts.map((p) => `${p[0]},${p[1]}`).join(' ');
            return (
              <svg className="wire" viewBox={`0 0 ${nw} ${nh}`} preserveAspectRatio="none">
                {clicks.length === 4 && <polygon points={poly(clicks)} className="floor-wire" />}
                {refMode === 'ceiling' && refClicks.length === 4 && <polygon points={poly(refClicks)} className="ceil-wire" />}
                {refMode === 'ceiling' && clicks.map((c, i) => refClicks[i] && (
                  <line key={i} x1={c[0]} y1={c[1]} x2={refClicks[i][0]} y2={refClicks[i][1]} className="vert-wire" />
                ))}
              </svg>
            );
          })()}
          {clicks.map((c, i) => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            return (
              <div key={`f${i}`} className="marker"
                style={{ left: `${(c[0] / nw) * 100}%`, top: `${(c[1] / nh) * 100}%` }}>{i + 1}</div>
            );
          })}
          {refClicks.map((c, i) => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            const label = refMode === 'farwall' ? 'T'
              : refMode === 'corners' ? `${refIndices[i] + 1}′` : `${refIndices[i] + 1}`;
            return (
              <div key={`r${i}`} className="marker vert"
                style={{ left: `${(c[0] / nw) * 100}%`, top: `${(c[1] / nh) * 100}%` }}>{label}</div>
            );
          })}
        </div>
      )}
    </div>
  );
}
