import { useRef, useState } from 'react';
import { calibrate } from '../lib/api';
import type { SceneCalibration } from '../lib/calibration';

interface Props {
  onCalibrated: (
    cal: SceneCalibration,
    imageUrl: string,
    imageFile: File,
    floorDimsM: { w: number; l: number },
  ) => void;
}

// Capture a photo + 4 ordered floor-corner clicks (RAW image px) + real dimensions,
// then POST /calibrate. Clicks must trace the floor rectangle: adjacent corners are
// adjacent (not diagonal). Corner0->corner1 is the WIDTH edge, corner1->corner2 the LENGTH.
export function CalibrationCanvas({ onCalibrated }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState<string>('');
  const [clicks, setClicks] = useState<[number, number][]>([]);
  const [widthM, setWidthM] = useState('3.6');
  const [lengthM, setLengthM] = useState('4.2');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setImageUrl(URL.createObjectURL(f));
    setClicks([]);
    setError('');
  }

  // Map a click on the displayed <img> to RAW image pixels.
  function onImageClick(e: React.MouseEvent<HTMLImageElement>) {
    if (clicks.length >= 4) return;
    const img = imgRef.current!;
    const rect = img.getBoundingClientRect();
    const rawX = ((e.clientX - rect.left) / rect.width) * img.naturalWidth;
    const rawY = ((e.clientY - rect.top) / rect.height) * img.naturalHeight;
    setClicks([...clicks, [rawX, rawY]]);
  }

  async function onCalibrate() {
    if (!file || clicks.length !== 4) return;
    setBusy(true);
    setError('');
    try {
      const floorDimsM = { w: parseFloat(widthM), l: parseFloat(lengthM) };
      const cal = await calibrate({ image: file, floorCornersPx: clicks, floorDimsM });
      onCalibrated(cal, imageUrl, file, floorDimsM);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const ready = file && clicks.length === 4 && parseFloat(widthM) > 0 && parseFloat(lengthM) > 0;

  return (
    <div className="calibration">
      <div className="panel">
        <h2>1 · Calibrate the room</h2>
        <input type="file" accept="image/*" onChange={onPickFile} />
        <p className="hint">
          Click the <b>4 floor corners</b> in order, tracing the rectangle
          (corner&nbsp;1→2 is the <b>width</b> edge). Clicks: {clicks.length}/4
        </p>
        <div className="dims">
          <label>Width (m)<input value={widthM} onChange={(e) => setWidthM(e.target.value)} /></label>
          <label>Length (m)<input value={lengthM} onChange={(e) => setLengthM(e.target.value)} /></label>
        </div>
        <div className="actions">
          <button disabled={!ready || busy} onClick={onCalibrate}>
            {busy ? 'Calibrating…' : 'Calibrate →'}
          </button>
          {clicks.length > 0 && (
            <button className="ghost" onClick={() => setClicks([])}>Reset clicks</button>
          )}
        </div>
        {error && <p className="error">{error}</p>}
      </div>

      {imageUrl && (
        <div className="image-wrap">
          <img
            ref={imgRef}
            src={imageUrl}
            alt="room"
            onClick={onImageClick}
            draggable={false}
          />
          {clicks.map((c, i) => {
            const nw = imgRef.current?.naturalWidth ?? 1;
            const nh = imgRef.current?.naturalHeight ?? 1;
            return (
              <div
                key={i}
                className="marker"
                style={{ left: `${(c[0] / nw) * 100}%`, top: `${(c[1] / nh) * 100}%` }}
              >
                {i + 1}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
