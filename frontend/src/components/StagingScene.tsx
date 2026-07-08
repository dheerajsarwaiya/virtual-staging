import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { PerspectiveCamera as ThreePerspectiveCamera } from 'three';
import { applyCalibratedCamera } from '../lib/camera';
import type { PlacedObject, SceneCalibration } from '../lib/calibration';
import { formatDims, formatFeetInches } from '../lib/units';

interface Props {
  calibration: SceneCalibration;
  imageUrl: string;
  onBack: () => void;
}

let nextId = 1;
const FT = 0.3048;

// Presets stand in for real products (M3 swaps these for catalog GLBs). Metric dims;
// labels render in feet-and-inches.
const PRESETS: { name: string; dims_m: PlacedObject['dims_m']; color: string }[] = [
  { name: 'Cube', dims_m: { w: 2.0, d: 2.0, h: 2.0 }, color: '#e0663a' },
  { name: 'Sofa', dims_m: { w: 2.1, d: 0.95, h: 0.85 }, color: '#3a7de0' },
  { name: 'Chair', dims_m: { w: 0.6, d: 0.6, h: 0.9 }, color: '#37b24d' },
];

function CalibratedCamera({ calibration }: { calibration: SceneCalibration }) {
  const camera = useThree((s) => s.camera) as ThreePerspectiveCamera;
  useLayoutEffect(() => {
    const { K, R, t, frame } = calibration;
    applyCalibratedCamera(camera, K, R, t, frame.width, frame.height);
  }, [calibration, camera]);
  return null;
}

function FloorPlane({ onMove }: { onMove: (x: number, z: number) => void }) {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}
      onPointerMove={(e) => { e.stopPropagation(); onMove(e.point.x, e.point.z); }}>
      <planeGeometry args={[200, 200]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

function Box({ obj, selected, onSelect, onGrab, dragging }: {
  obj: PlacedObject; selected: boolean; onSelect: () => void; onGrab: () => void; dragging: boolean;
}) {
  const { w, d, h } = obj.dims_m;
  const emissive = selected ? '#ffffff' : '#000000';
  const emissiveIntensity = selected ? 0.15 : 0;
  return (
    <mesh
      position={[obj.position[0], h / 2, obj.position[2]]}
      rotation={[0, obj.rotationY, 0]}
      raycast={dragging ? () => null : undefined}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); onSelect(); onGrab(); }}
    >
      <boxGeometry args={[w, h, d]} />
      <meshStandardMaterial color={obj.color} transparent opacity={0.85}
        emissive={emissive} emissiveIntensity={emissiveIntensity} />
    </mesh>
  );
}

// The measured cuboid is a metric REFERENCE; the room is bigger. So draw the reference
// box outline (red) plus a 1 ft grid that EXTENDS beyond it across the surrounding floor,
// so furniture can be placed anywhere — not just inside the box.
const GRID_MARGIN_M = 1.83; // ~6 ft of grid beyond the reference box in every direction
function FloorGuides({ polygon }: { polygon: [number, number][] }) {
  const { outline, grid } = useMemo(() => {
    const Y = 0.005;
    const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const x0 = Math.floor((minX - GRID_MARGIN_M) / FT) * FT, x1 = maxX + GRID_MARGIN_M;
    const z0 = Math.floor((minZ - GRID_MARGIN_M) / FT) * FT, z1 = maxZ + GRID_MARGIN_M;
    const g: [number, number, number][][] = [];
    for (let x = x0; x <= x1 + 1e-6; x += FT) g.push([[x, Y, z0], [x, Y, z1]]);
    for (let z = z0; z <= z1 + 1e-6; z += FT) g.push([[x0, Y, z], [x1, Y, z]]);
    const ring: [number, number, number][] = [...polygon, polygon[0]].map((p) => [p[0], Y * 2, p[1]]);
    return { outline: ring, grid: g };
  }, [polygon]);
  return (
    <group>
      {grid.map((pts, i) => <Line key={i} points={pts} color="#38d430" lineWidth={1} opacity={0.25} transparent />)}
      <Line points={outline} color="#ff3b3b" lineWidth={2} />
    </group>
  );
}

export function StagingScene({ calibration, imageUrl, onBack }: Props) {
  const [objects, setObjects] = useState<PlacedObject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showGuides, setShowGuides] = useState(true);
  const draggingRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const polygon = calibration.floor_polygon;
  const centroid = useMemo<[number, number]>(() => {
    const n = polygon.length;
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }, [polygon]);

  // Snap orientations = the real wall directions (+ their opposites). For a rectangle
  // these are 0°/90°/180°/270°; for a measured quad they follow the actual walls.
  const snapAngles = useMemo(() => {
    const set = new Set<number>();
    calibration.wall_dirs.forEach(([x, , z]) => {
      const a = Math.atan2(z, x);
      set.add(a); set.add(a + Math.PI);
    });
    return [...set].sort((p, q) => p - q);
  }, [calibration]);

  function addPreset(p: (typeof PRESETS)[number]) {
    const id = `obj-${nextId++}`;
    setObjects((os) => [...os, {
      id, label: p.name, dims_m: p.dims_m, color: p.color,
      position: [centroid[0], 0, centroid[1]], rotationY: snapAngles[0] ?? 0,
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
    setObjects((os) => os.map((o) => {
      if (o.id !== selectedId) return o;
      // advance to the next wall-aligned angle
      const cur = o.rotationY;
      const next = snapAngles.find((a) => a > cur + 1e-3) ?? snapAngles[0];
      return { ...o, rotationY: next };
    }));
  }

  function removeSelected() {
    if (!selectedId) return;
    setObjects((os) => os.filter((o) => o.id !== selectedId));
    setSelectedId(null);
  }

  function swapSelected(p: (typeof PRESETS)[number]) {
    if (!selectedId) return; // keep transform, change the product (M3 = swap GLB)
    setObjects((os) => os.map((o) =>
      o.id === selectedId ? { ...o, label: p.name, dims_m: p.dims_m, color: p.color } : o));
  }

  const selected = objects.find((o) => o.id === selectedId) ?? null;
  const endDrag = () => { draggingRef.current = null; setDraggingId(null); };

  return (
    <div className="staging">
      <div className="panel">
        <h2>2 · Stage furniture</h2>
        <button className="ghost" onClick={onBack}>← Re-calibrate</button>
        <p className="hint">
          camera height {formatFeetInches(calibration.camera_height_m)} ·
          reproj {calibration.reproj_error_px.toFixed(2)} px
          {calibration.ceiling_height_m != null && <> · wall {formatFeetInches(calibration.ceiling_height_m)}</>}
          {calibration.warning && <span className="error"> · {calibration.warning}</span>}
        </p>

        <h3>Add</h3>
        <div className="preset-list">
          {PRESETS.map((p) => (
            <button key={p.name} onClick={() => addPreset(p)}>+ {p.name} · {formatDims(p.dims_m)}</button>
          ))}
        </div>

        <h3>Selected</h3>
        {selected ? (
          <div className="selected">
            <div><b>{selected.label}</b> · {formatDims(selected.dims_m)}</div>
            <div className="mini">
              floor pos ({formatFeetInches(selected.position[0])}, {formatFeetInches(selected.position[2])})
            </div>
            <div className="actions">
              <button onClick={rotateSelected}>Rotate (align to box)</button>
              <button className="danger" onClick={removeSelected}>Remove</button>
            </div>
            <div className="mini">Swap to:</div>
            <div className="preset-list">
              {PRESETS.map((p) => (
                <button key={p.name} className="ghost" onClick={() => swapSelected(p)}>{p.name} · {formatDims(p.dims_m)}</button>
              ))}
            </div>
          </div>
        ) : <p className="hint">Click a box to select. Drag to move.</p>}

        <label className="toggle">
          <input type="checkbox" checked={showGuides} onChange={(e) => setShowGuides(e.target.checked)} />
          Show reference box + 1 ft grid
        </label>
        <p className="hint tiny">The red box is your measured reference; the grid extends across the floor — place furniture anywhere.</p>
      </div>

      <div className="stage">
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
          {showGuides && <FloorGuides polygon={polygon} />}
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
