import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { PerspectiveCamera as ThreePerspectiveCamera } from 'three';
import { applyCalibratedCamera } from '../lib/camera';
import type { PlacedObject, SceneCalibration } from '../lib/calibration';

interface Props {
  calibration: SceneCalibration;
  imageUrl: string;
  floorDims: { w: number; l: number };
  onBack: () => void;
}

let nextId = 1;

// Presets stand in for real products (M3 swaps these for catalog GLBs).
const PRESETS: { label: string; dims_m: PlacedObject['dims_m']; color: string }[] = [
  { label: '2.0 m cube', dims_m: { w: 2.0, d: 2.0, h: 2.0 }, color: '#e0663a' },
  { label: 'Sofa 2.1×0.95×0.85', dims_m: { w: 2.1, d: 0.95, h: 0.85 }, color: '#3a7de0' },
  { label: 'Chair 0.6×0.6×0.9', dims_m: { w: 0.6, d: 0.6, h: 0.9 }, color: '#37b24d' },
];

// Drives the R3F default camera straight from the calibration (footgun #2 lives in the
// helper). No OrbitControls — the camera is pinned to match the photo.
function CalibratedCamera({ calibration }: { calibration: SceneCalibration }) {
  const camera = useThree((s) => s.camera) as ThreePerspectiveCamera;
  useLayoutEffect(() => {
    const { K, R, t, frame } = calibration;
    applyCalibratedCamera(camera, K, R, t, frame.width, frame.height);
  }, [calibration, camera]);
  return null;
}

// Invisible floor at Y=0: raycast target for drag. opacity 0 + no depth write so it is
// unseen yet still hit-tested (visible={false} would drop pointer events).
function FloorPlane({ onMove }: { onMove: (x: number, z: number) => void }) {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}
      onPointerMove={(e) => { e.stopPropagation(); onMove(e.point.x, e.point.z); }}>
      <planeGeometry args={[200, 200]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

// A metric box. BoxGeometry is (x=w, y=h, z=d); rests on the floor at y=h/2.
function Box({ obj, selected, onSelect, onGrab, dragging }: {
  obj: PlacedObject;
  selected: boolean;
  onSelect: () => void;
  onGrab: () => void;
  dragging: boolean;
}) {
  const { w, d, h } = obj.dims_m;
  return (
    <mesh
      position={[obj.position[0], h / 2, obj.position[2]]}
      rotation={[0, obj.rotationY, 0]}
      // While dragging, stop intercepting rays so the floor receives pointer moves.
      raycast={dragging ? () => null : undefined}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); onSelect(); onGrab(); }}
    >
      <boxGeometry args={[w, h, d]} />
      <meshStandardMaterial color={obj.color} transparent opacity={0.85}
        emissive={selected ? '#ffffff' : '#000000'} emissiveIntensity={selected ? 0.15 : 0} />
    </mesh>
  );
}

// A 1 m grid + floor-rectangle outline on Y=0. If the camera basis is correct this
// overlays the photo's floor exactly — the in-browser analog of the M1 grid overlay.
function FloorGuides({ w, l }: { w: number; l: number }) {
  const lines = useMemo(() => {
    const segs: [number, number, number][][] = [];
    for (let x = 0; x <= Math.ceil(w); x++) segs.push([[x, 0.001, 0], [x, 0.001, l]]);
    for (let z = 0; z <= Math.ceil(l); z++) segs.push([[0, 0.001, z], [w, 0.001, z]]);
    return segs;
  }, [w, l]);
  return (
    <group>
      {lines.map((pts, i) => <Line key={i} points={pts} color="#38d430" lineWidth={1} opacity={0.5} transparent />)}
      <Line points={[[0, 0.002, 0], [w, 0.002, 0], [w, 0.002, l], [0, 0.002, l], [0, 0.002, 0]]}
        color="#ff3b3b" lineWidth={2} />
    </group>
  );
}

export function StagingScene({ calibration, imageUrl, floorDims, onBack }: Props) {
  const [objects, setObjects] = useState<PlacedObject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showGuides, setShowGuides] = useState(true);
  const draggingRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  // Snap axis from wall_dirs[0] (angle in the XZ plane); rotations step by 90°.
  const wallAngle = useMemo(() => {
    const [x, , z] = calibration.wall_dirs[0] ?? [1, 0, 0];
    return Math.atan2(z, x);
  }, [calibration]);

  function addPreset(p: (typeof PRESETS)[number]) {
    const id = `obj-${nextId++}`;
    setObjects((os) => [...os, {
      id, label: p.label, dims_m: p.dims_m, color: p.color,
      position: [floorDims.w / 2, 0, floorDims.l / 2], rotationY: wallAngle,
    }]);
    setSelectedId(id);
  }

  function updateSelectedPos(x: number, z: number) {
    const id = draggingRef.current;
    if (!id) return;
    setObjects((os) => os.map((o) => (o.id === id ? { ...o, position: [x, 0, z] } : o)));
  }

  function rotateSelected() {
    if (!selectedId) return;
    setObjects((os) => os.map((o) =>
      o.id === selectedId ? { ...o, rotationY: o.rotationY + Math.PI / 2 } : o));
  }

  function removeSelected() {
    if (!selectedId) return;
    setObjects((os) => os.filter((o) => o.id !== selectedId));
    setSelectedId(null);
  }

  function swapSelected(p: (typeof PRESETS)[number]) {
    if (!selectedId) return; // swap keeps transform, changes the product (M3 = swap GLB)
    setObjects((os) => os.map((o) =>
      o.id === selectedId ? { ...o, label: p.label, dims_m: p.dims_m, color: p.color } : o));
  }

  const selected = objects.find((o) => o.id === selectedId) ?? null;

  function endDrag() {
    draggingRef.current = null;
    setDraggingId(null);
  }

  return (
    <div className="staging">
      <div className="panel">
        <h2>2 · Stage furniture</h2>
        <button className="ghost" onClick={onBack}>← Re-calibrate</button>
        <p className="hint">
          camera height {calibration.camera_height_m.toFixed(2)} m ·
          reproj {calibration.reproj_error_px.toFixed(2)} px
          {calibration.warning && <span className="error"> · {calibration.warning}</span>}
        </p>

        <h3>Add</h3>
        <div className="preset-list">
          {PRESETS.map((p) => (
            <button key={p.label} onClick={() => addPreset(p)}>+ {p.label}</button>
          ))}
        </div>

        <h3>Selected</h3>
        {selected ? (
          <div className="selected">
            <div><b>{selected.label}</b></div>
            <div className="mini">pos ({selected.position[0].toFixed(2)}, {selected.position[2].toFixed(2)}) m</div>
            <div className="actions">
              <button onClick={rotateSelected}>Rotate 90° (snap wall)</button>
              <button className="danger" onClick={removeSelected}>Remove</button>
            </div>
            <div className="mini">Swap to:</div>
            <div className="preset-list">
              {PRESETS.map((p) => (
                <button key={p.label} className="ghost" onClick={() => swapSelected(p)}>{p.label}</button>
              ))}
            </div>
          </div>
        ) : <p className="hint">Click a box to select. Drag to move.</p>}

        <label className="toggle">
          <input type="checkbox" checked={showGuides} onChange={(e) => setShowGuides(e.target.checked)} />
          Show 1 m floor grid
        </label>
      </div>

      <div className="stage">
        {/* Backdrop = padded frame: square black box + photo object-fit:contain (== resize_and_pad). */}
        <div className="backdrop" style={{ backgroundImage: `url(${imageUrl})` }} />
        <Canvas
          className="r3f"
          gl={{ alpha: true, preserveDrawingBuffer: true }}
          onPointerMissed={() => setSelectedId(null)}
          onPointerUp={endDrag}
          onPointerLeave={endDrag}
        >
          <CalibratedCamera calibration={calibration} />
          <ambientLight intensity={0.8} />
          <directionalLight position={[3, 6, 2]} intensity={1.1} />
          <FloorPlane onMove={updateSelectedPos} />
          {showGuides && <FloorGuides w={floorDims.w} l={floorDims.l} />}
          {objects.map((o) => (
            <Box key={o.id} obj={o} selected={o.id === selectedId} dragging={o.id === draggingId}
              onSelect={() => setSelectedId(o.id)}
              onGrab={() => { draggingRef.current = o.id; setDraggingId(o.id); }} />
          ))}
        </Canvas>
      </div>
    </div>
  );
}
