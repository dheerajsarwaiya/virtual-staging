// Backend client. Dev server proxies /calibrate and /catalog to FastAPI (see vite.config).

import type { SceneCalibration } from './calibration';

export interface CalibrateRequest {
  image: File;
  floorCornersPx: [number, number][]; // RAW image pixels, 4 corners tracing the floor
  floorDimsM: { w: number; l: number };
  ceiling?: { height_m: number; corners_px: [number, number][] };
}

export async function calibrate(req: CalibrateRequest): Promise<SceneCalibration> {
  const form = new FormData();
  form.append('image', req.image);
  form.append('floor_corners_px', JSON.stringify(req.floorCornersPx));
  form.append('floor_dims_m', JSON.stringify(req.floorDimsM));
  if (req.ceiling) form.append('ceiling', JSON.stringify(req.ceiling));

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
