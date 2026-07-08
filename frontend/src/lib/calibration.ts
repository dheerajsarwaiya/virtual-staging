// SceneCalibration — the calibration <-> placement contract (mirror of the backend
// dataclass). Every pixel coordinate here lives in the padded-1024 frame (footgun #1).

export type Mat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

export interface SceneCalibration {
  frame: { width: number; height: number; crop_box: [number, number, number, number] };
  K: Mat3; // padded-frame intrinsics
  R: Mat3; // world->camera rotation (OpenCV convention: +X right, +Y down, +Z forward)
  t: [number, number, number]; // meters
  camera_height_m: number;
  floor_plane: { normal: [number, number, number]; d: number };
  meters_per_unit: number;
  wall_dirs: [number, number, number][]; // world snap axes (from the real floor edges)
  floor_polygon: [number, number][]; // the 4 floor corners as [x,z] on Y=0
  ceiling_height_m: number | null;
  reproj_error_px: number;
  warning?: string;
}

// A placed metric object (M2: primitive box standing in for a product).
export interface PlacedObject {
  id: string;
  label: string;
  dims_m: { w: number; d: number; h: number }; // real-world size
  color: string;
  position: [number, number, number]; // world, on the floor (y = h/2)
  rotationY: number; // radians, snapped to wall_dirs
}
