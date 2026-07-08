import { useMemo, useRef, useState } from 'react';
import { calibrate } from '../lib/api';
import type { SceneCalibration } from '../lib/calibration';
import { formatFeetInches, parseFeetInches } from '../lib/units';

interface Props {
  onCalibrated: (cal: SceneCalibration, imageUrl: string, imageFile: File) => void;
}

type Shape = 'rect' | 'quad';
type Pt = [number, number];

// A feet-and-inches text field with a live parsed preview.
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

  const [clicks, setClicks] = useState<Pt[]>([]);       // 4 floor corners (raw px)
  const [wallTops, setWallTops] = useState<Pt[]>([]);   // far-wall top clicks (raw px)

  // Rectangle inputs
  const [widthS, setWidthS] = useState("12'");
  const [lengthS, setLengthS] = useState("14'");
  // Quad inputs (sides in click order + one diagonal)
  const [s12, setS12] = useState("12'");
  const [s23, setS23] = useState("14'");
  const [s34, setS34] = useState("12'");
  const [s41, setS41] = useState("14'");
  const [diag, setDiag] = useState("18' 5\"");
  // Optional far-wall height
  const [useWall, setUseWall] = useState(false);
  const [wallH, setWallH] = useState("8'");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);

  const phase: 'floor' | 'wall' | 'done' =
    clicks.length < 4 ? 'floor' : useWall && wallTops.length < 2 ? 'wall' : 'done';

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setImageUrl(URL.createObjectURL(f));
    setClicks([]);
    setWallTops([]);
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
    else if (phase === 'wall') setWallTops([...wallTops, p]);
  }

  // Associate each wall-top click with the floor corner nearest below it (image space).
  const wallTopIndices = useMemo(
    () => wallTops.map((w) => {
      let best = 0, bestD = Infinity;
      clicks.forEach((c, i) => {
        const d = (c[0] - w[0]) ** 2 + (c[1] - w[1]) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    }),
    [wallTops, clicks],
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
        req.floorQuadM = {
          sides: [parseFeetInches(s12), parseFeetInches(s23), parseFeetInches(s34), parseFeetInches(s41)],
          diagonal: parseFeetInches(diag),
        };
      }
      if (useWall && wallTops.length >= 2) {
        req.wallTops = {
          height_m: parseFeetInches(wallH),
          tops: wallTops.map((w, i) => [wallTopIndices[i], w[0], w[1]] as [number, number, number]),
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

  const lengthsOk = shape === 'rect'
    ? parseFeetInches(widthS) > 0 && parseFeetInches(lengthS) > 0
    : [s12, s23, s34, s41, diag].every((s) => parseFeetInches(s) > 0);
  const wallOk = !useWall || (parseFeetInches(wallH) > 0 && wallTops.length >= 2);
  const ready = !!file && clicks.length === 4 && lengthsOk && wallOk;

  const hint = phase === 'floor'
    ? `Click the 4 floor corners in order, tracing the perimeter (corner 1→2 is the ${shape === 'rect' ? 'width' : 'first side'} edge). ${clicks.length}/4`
    : phase === 'wall'
      ? `Now click the 2 top corners of the FAR wall (above corners you already placed). ${wallTops.length}/2`
      : 'All set — Calibrate.';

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
            <LengthField label="Diagonal 1→3" value={diag} onChange={setDiag} />
            <p className="hint tiny">A diagonal is needed — 4 sides alone don't fix the shape.</p>
          </div>
        )}

        <label className="toggle">
          <input type="checkbox" checked={useWall} onChange={(e) => setUseWall(e.target.checked)} />
          Far-wall height (sharpens the camera angle)
        </label>
        {useWall && (
          <div className="fields">
            <LengthField label="Wall height" value={wallH} onChange={setWallH} />
            <p className="hint tiny">After the 4 floor clicks, click the far wall's 2 top corners.</p>
          </div>
        )}

        <div className="actions">
          <button disabled={!ready || busy} onClick={onCalibrate}>
            {busy ? 'Calibrating…' : 'Calibrate →'}
          </button>
          {(clicks.length > 0 || wallTops.length > 0) && (
            <button className="ghost" onClick={() => { setClicks([]); setWallTops([]); }}>Reset clicks</button>
          )}
        </div>
        {error && <p className="error">{error}</p>}
      </div>

      {imageUrl && (
        <div className="image-wrap">
          <img ref={imgRef} src={imageUrl} alt="room" onClick={onImageClick} draggable={false} />
          {clicks.map((c, i) => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            return (
              <div key={`f${i}`} className="marker"
                style={{ left: `${(c[0] / nw) * 100}%`, top: `${(c[1] / nh) * 100}%` }}>{i + 1}</div>
            );
          })}
          {wallTops.map((c, i) => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            return (
              <div key={`w${i}`} className="marker wall"
                style={{ left: `${(c[0] / nw) * 100}%`, top: `${(c[1] / nh) * 100}%` }}>T</div>
            );
          })}
        </div>
      )}
    </div>
  );
}
