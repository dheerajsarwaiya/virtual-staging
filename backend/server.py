"""FastAPI runtime — calibrate + serve catalog. Zero AI, zero generation.

The old Gradio ``app.py`` and the SD pipeline are NOT used here. This server only
turns floor clicks into a SceneCalibration and (later) serves the product catalog.
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .calibration import calibrate, read_exif_focal_px
from .frame import FRAME_SIZE, raw_to_padded, resize_and_pad

app = FastAPI(title="Virtual Staging — Metric Calibration", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],  # Vite dev (M2+)
    allow_methods=["*"],
    allow_headers=["*"],
)

CATALOG_DIR = Path(__file__).resolve().parent.parent / "catalog"


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/calibrate")
async def calibrate_endpoint(
    image: UploadFile = File(...),
    floor_corners_px: str = Form(...),      # JSON: [[x,y],... x4] in RAW image pixels
    floor_dims_m: Optional[str] = Form(None),   # JSON: {"w": <m>, "l": <m>} (rectangle)
    floor_quad_m: Optional[str] = Form(None),   # JSON: {"sides":[..x4], "diagonal": <m>}
    wall_tops: Optional[str] = Form(None),      # JSON: {"height_m": h, "tops": [[i,x,y],...]} (raw px)
) -> dict:
    """Calibrate from a raw photo + raw-pixel floor clicks.

    Clicks arrive in RAW image coordinates; we pad to the canonical frame and map them
    raw->padded before solving, honoring the frame contract (footgun #1). The floor shape
    is a rectangle (floor_dims_m) OR a measured quadrilateral (floor_quad_m). wall_tops
    is an optional set of wall-top clicks (e.g. the far wall) that harden the camera tilt.
    """
    try:
        corners_raw = json.loads(floor_corners_px)
        dims = json.loads(floor_dims_m) if floor_dims_m else None
        quad = json.loads(floor_quad_m) if floor_quad_m else None
        wall_obj = json.loads(wall_tops) if wall_tops else None
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=422, detail=f"invalid JSON in form field: {e}")

    if not isinstance(corners_raw, list) or len(corners_raw) != 4:
        raise HTTPException(status_code=422, detail="floor_corners_px must be exactly 4 [x,y] points")
    if quad is None and dims is None:
        raise HTTPException(status_code=422, detail="supply floor_dims_m (rectangle) or floor_quad_m (quad)")
    if dims is not None and (not isinstance(dims, dict) or "w" not in dims or "l" not in dims):
        raise HTTPException(status_code=422, detail='floor_dims_m must be {"w":<m>,"l":<m>}')

    raw = await image.read()
    try:
        pil = Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"could not decode image: {e}")

    orig_size = pil.size
    padded, crop_box = resize_and_pad(pil, FRAME_SIZE)

    # Map every wire coordinate raw -> padded frame.
    corners_padded = [raw_to_padded(tuple(pt), crop_box, orig_size) for pt in corners_raw]
    if wall_obj is not None:
        # tops = [[corner_index, x, y], ...] in raw px -> padded
        mapped = []
        for i, x, y in wall_obj["tops"]:
            mx, my = raw_to_padded((x, y), crop_box, orig_size)
            mapped.append([int(i), mx, my])
        wall_obj = {"height_m": wall_obj["height_m"], "tops": mapped}

    exif_focal = read_exif_focal_px(pil)

    try:
        result = calibrate(
            padded, corners_padded, floor_dims_m=dims, floor_quad_m=quad,
            wall_tops=wall_obj, exif_focal=exif_focal, crop_box=crop_box,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))

    return result.to_dict()


@app.get("/catalog")
def get_catalog() -> List[dict]:
    """Product catalog (M3/M4). M1 stub: empty list, or index.json if it exists."""
    index = CATALOG_DIR / "index.json"
    if index.exists():
        return json.loads(index.read_text())
    return []


# Serve catalog GLBs/thumbs when the dir exists (M3+); harmless no-op otherwise.
if CATALOG_DIR.exists():
    app.mount("/catalog-files", StaticFiles(directory=str(CATALOG_DIR)), name="catalog-files")
