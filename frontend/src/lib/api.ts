// Backend client. Dev server proxies /calibrate and /catalog to FastAPI (see vite.config).

import type { SceneCalibration } from './calibration';

export interface CalibrateRequest {
  image: File;
  floorCornersPx: [number, number][]; // RAW image pixels, 4 corners tracing the floor
  // Supply exactly one floor-shape spec:
  floorDimsM?: { w: number; l: number }; // rectangle (meters)
  // measured quad: 4 sides (meters) + EITHER a diagonal (meters) OR a 0-based right-angle corner
  floorQuadM?: {
    sides: [number, number, number, number];
    diagonal?: number;
    right_angle_corner?: number;
  };
  // Optional wall-top clicks (e.g. the far wall) to harden the camera tilt:
  wallTops?: { height_m: number; tops: [number, number, number][] }; // [cornerIndex, x, y] raw px
}

export async function calibrate(req: CalibrateRequest): Promise<SceneCalibration> {
  const form = new FormData();
  form.append('image', req.image);
  form.append('floor_corners_px', JSON.stringify(req.floorCornersPx));
  if (req.floorDimsM) form.append('floor_dims_m', JSON.stringify(req.floorDimsM));
  if (req.floorQuadM) form.append('floor_quad_m', JSON.stringify(req.floorQuadM));
  if (req.wallTops) form.append('wall_tops', JSON.stringify(req.wallTops));

  const res = await fetch('/calibrate', { method: 'POST', body: form });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.detail ?? `calibrate failed (${res.status})`);
  }
  return res.json();
}

export interface CatalogItem {
  sku: string;
  title: string;
  category: string;
  dims_m: { w: number; d: number; h: number };
  glb_url: string;
  thumb_url: string;
  price: string;
  amazon_url: string;
}

export async function getCatalog(): Promise<CatalogItem[]> {
  const res = await fetch('/catalog');
  if (!res.ok) throw new Error(`catalog failed (${res.status})`);
  return res.json();
}
