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

// Axis-aligned half-extents of a (possibly rotated) box footprint, in world XZ.
function halfExtents(o: PlacedObject) {
  const c = Math.abs(Math.cos(o.rotationY)), s = Math.abs(Math.sin(o.rotationY));
  return { hx: (o.dims_m.w / 2) * c + (o.dims_m.d / 2) * s, hz: (o.dims_m.w / 2) * s + (o.dims_m.d / 2) * c };
}

// The 4 footprint corners (world XZ) of a rotated box, at floor height.
function footprintRing(o: PlacedObject): [number, number, number][] {
  const { w, d } = o.dims_m;
  const [cx, , cz] = o.position;
  const c = Math.cos(o.rotationY), s = Math.sin(o.rotationY);
  const hw = w / 2, hd = d / 2;
  const local: [number, number][] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], [-hw, -hd]];
  return local.map(([lx, lz]) => [cx + lx * c + lz * s, 0.02, cz - lx * s + lz * c]);
}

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

function Box({ obj, selected, onSelect, onGrab, dragging, crossing }: {
  obj: PlacedObject; selected: boolean; onSelect: () => void; onGrab: () => void;
  dragging: boolean; crossing: boolean;
}) {
  const { w, d, h } = obj.dims_m;
  const emissive = crossing ? '#ff1a1a' : selected ? '#ffffff' : '#000000';
  const emissiveIntensity = crossing ? 0.5 : selected ? 0.15 : 0;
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

// Floor outline (from floor_polygon) + a ~1 ft grid that STICKS to the four corners.
// A bilinear map over the corners keeps the grid glued to the real edges for any quad
// shape, so lines never spill onto the walls or appear to float above the floor.
function FloorGuides({ polygon }: { polygon: [number, number][] }) {
  const { outline, grid } = useMemo(() => {
    const P = polygon; // 4 corners [x,z] in order P0,P1,P2,P3
    const Y = 0.005;   // hair above the floor to avoid z-fighting
    const lerp = (a: [number, number], b: [number, number], t: number): [number, number] =>
      [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const Q = (u: number, v: number): [number, number, number] => {
      const a = lerp(P[0], P[1], u); // bottom edge P0->P1
      const b = lerp(P[3], P[2], u); // top edge P3->P2
      const p = lerp(a, b, v);
      return [p[0], Y, p[1]];
    };
    const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const nu = Math.max(1, Math.round((dist(P[0], P[1]) + dist(P[3], P[2])) / 2 / FT));
    const nv = Math.max(1, Math.round((dist(P[0], P[3]) + dist(P[1], P[2])) / 2 / FT));
    const g: [number, number, number][][] = [];
    for (let i = 0; i <= nu; i++) g.push([Q(i / nu, 0), Q(i / nu, 1)]);
    for (let j = 0; j <= nv; j++) g.push([Q(0, j / nv), Q(1, j / nv)]);
    const ring: [number, number, number][] = [...P, P[0]].map((p) => [p[0], Y * 1.5, p[1]]);
    return { outline: ring, grid: g };
  }, [polygon]);
  return (
    <group>
      {grid.map((pts, i) => <Line key={i} points={pts} color="#38d430" lineWidth={1} opacity={0.35} transparent />)}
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

  // Room bounds (the walls). Objects should stay inside; crossing the back/side walls
  // is flagged in red. (The near edge is the open, camera-facing side.)
  const bounds = useMemo(() => {
    const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
  }, [polygon]);

  function isCrossing(o: PlacedObject): boolean {
    const { hx, hz } = halfExtents(o);
    const [x, , z] = o.position;
    const e = 0.01;
    return x + hx > bounds.maxX + e || x - hx < bounds.minX - e || z + hz > bounds.maxZ + e;
  }

  function snapWall(side: 'left' | 'right' | 'back') {
    if (!selectedId) return;
    setObjects((os) => os.map((o) => {
      if (o.id !== selectedId) return o;
      const { hx, hz } = halfExtents(o);
      const [x, , z] = o.position;
      const nx = side === 'left' ? bounds.minX + hx : side === 'right' ? bounds.maxX - hx : x;
      const nz = side === 'back' ? bounds.maxZ - hz : z;
      return { ...o, position: [nx, 0, nz] };
    }));
  }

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
            {isCrossing(selected) && <div className="error">⚠ crossing a wall — snap it back inside</div>}
            <div className="actions">
              <button onClick={rotateSelected}>Rotate (snap wall)</button>
              <button className="danger" onClick={removeSelected}>Remove</button>
            </div>
            <div className="mini">Snap against wall:</div>
            <div className="actions">
              <button className="ghost" onClick={() => snapWall('left')}>← Left</button>
              <button className="ghost" onClick={() => snapWall('back')}>↑ Back</button>
              <button className="ghost" onClick={() => snapWall('right')}>Right →</button>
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
          Show floor outline + 1 ft grid
        </label>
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
          {objects.map((o) => {
            const crossing = isCrossing(o);
            return (
              <group key={o.id}>
                <Box obj={o} selected={o.id === selectedId} dragging={o.id === draggingId} crossing={crossing}
                  onSelect={() => setSelectedId(o.id)}
                  onGrab={() => { draggingRef.current = o.id; setDraggingId(o.id); }} />
                {crossing && <Line points={footprintRing(o)} color="#ff1a1a" lineWidth={3} />}
              </group>
            );
          })}
        </Canvas>
      </div>
    </div>
  );
}
