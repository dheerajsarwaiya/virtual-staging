# Metric Calibration + Box-Fitting

Recover a camera's pose and a **metric** floor plane from a single room photo, so real
furniture can be dropped into it at true real-world size. Pure classical geometry — no ML,
no GPU, no diffusion. This is the calibration core of the Path-B "shop-the-look" compositing
tool (M1–M2 of the build).

## Why

The product composites **real 3D furniture** into a room photo at correct perspective and
correct size. That requires knowing, from one image, where the camera is and how large a
meter is on the floor. Classical PnP solves this deterministically from a few clicked
correspondences plus a known real dimension — no generation, no per-run randomness. Getting
the scale right is the linchpin: without a metric floor, every placed object is the wrong size.

## Architecture

Two processes, one contract (`SceneCalibration`):

```
React + R3F frontend                     FastAPI backend (backend/)
────────────────────                     ──────────────────────────
Fit-the-box calibration view   ──POST──► /calibrate  (cv2.solvePnP, SQPNP)
  drag 8 nodes, measure edges              → SceneCalibration JSON
Staging view (R3F)             ◄────────── {K, R, t, floor_plane, wall_dirs,
  camera from K,R,t                          floor_polygon, camera_height_m, …}
  photo backdrop + metric boxes           GET /catalog  (stub → M3/M4)
```

### The padded-1024 frame contract (footgun #1)

Every pixel coordinate on the wire lives in the **padded 1024×1024 frame** produced by
`resize_and_pad` (`backend/frame.py`, ported from the old `app.py`). `K` is expressed in that
frame; the client maps clicks raw→padded before sending; the R3F camera fov comes from that
`K`. Raw-image and padded pixels are never mixed. The frontend stores nodes in image-native
pixels (= raw), and the server maps them through `resize_and_pad`'s crop box.

### Calibration pipeline (`backend/calibration.py`)

1. **Build the world floor shape** from the request: a rectangle (`floor_dims_m {w,l}`) or a
   measured quadrilateral (`floor_quad_m` = 4 sides + a diagonal OR a right-angle corner,
   reconstructed by two-circle trilateration).
2. **Add vertical references** if given (`wall_tops` / `ceiling`): points at a known height
   above chosen floor corners (~1 ft mark, far wall, or the full ceiling → a cuboid fit).
3. **Recover focal length** — never trusted from the seed. `_refine_focal_full` sweeps focal
   and re-solves, keeping the minimum-reprojection focal. Off-plane reference points make this
   robust; a wrong focal = wrong field of view = wrong vertical scale.
4. **Resolve the fold/mirror** — a shape and its reflection share every measurement, so both
   orientations are tried and the **camera-above-floor** solution is preferred (a camera below
   the floor is never a real photo).
5. Assemble `SceneCalibration`: `K, R, t` (OpenCV world→camera), `camera_height_m`,
   `floor_plane` (Y=0), `wall_dirs` (real floor edges), `floor_polygon`, `reproj_error_px`.

### OpenCV → three.js camera (footgun #2)

`solvePnP` returns world→camera in OpenCV convention (+X right, **+Y down**, +Z forward).
three.js is +X right, **+Y up**, looking down −Z. `frontend/src/lib/camera.ts`
(`applyCalibratedCamera`) transposes to camera→world, **flips the Y and Z axes**, and sets
position `= −Rᵀt`. Get it wrong and the room renders mirrored/upside-down. Sanity: the
resulting `camera.position.y` must ≈ `camera_height_m` (positive ~1.4 m).

### Solver note

The spec called for `SOLVEPNP_IPPE`, but IPPE was numerically unstable on oblique/wide floor
views (reprojection in the thousands of px on clean synthetic data). We use **`SOLVEPNP_SQPNP`**
(global, planar-capable) with an explicit physical-validity selection instead.

## API endpoints (`backend/server.py`)

- `POST /calibrate` — multipart image + form fields: `floor_corners_px` (4 raw-px clicks),
  one of `floor_dims_m` / `floor_quad_m`, optional `wall_tops`. Returns `SceneCalibration`.
  Validates inputs and fails 422 on bad geometry.
- `GET /health` → `{"status":"ok"}`.
- `GET /catalog` — M1 stub (`[]` or `catalog/index.json`); real catalog is M3/M4.

## Calibration UX (`frontend/src/components/CalibrationCanvas.tsx`)

A single "fit the box" flow: on image load a default cuboid overlays the photo; the user drags
its **8 nodes** (4 floor / 4 ceiling) onto the room corners and clicks any **edge** to type its
real length in feet-and-inches. Opposite edges are equal on a cuboid, so one Width, one Depth,
one Height suffice. The box fit is the most robust option — 8 correspondences make the fold
unambiguous and the ceiling's tall baseline locks the focal/vertical scale.

## Key files

- `backend/frame.py` — padded-1024 frame contract (`resize_and_pad`, raw↔padded, `fov_from_fy`).
- `backend/calibration.py` — `SceneCalibration`, `calibrate`, focal recovery, fold/mirror,
  quad + right-angle reconstruction, vertical references.
- `backend/server.py` — FastAPI `/calibrate`, `/health`, `/catalog`.
- `backend/synthetic.py` + `backend/tests/test_calibration.py` — 22 deterministic tests.
- `frontend/src/lib/camera.ts` — OpenCV→three.js camera helper.
- `frontend/src/lib/calibration.ts`, `frontend/src/lib/units.ts`, `frontend/src/lib/api.ts`.
- `frontend/src/components/CalibrationCanvas.tsx`, `StagingScene.tsx`.

## Notes

- **Feet-and-inches** live only at the UI boundary; meters are the internal unit everywhere.
- Needs a photo wide enough to show the ceiling corners for the box fit; when the ceiling is
  cropped, the floor + far-wall / 1 ft height references remain as fallbacks.
- The dropped Stable Diffusion stack (`app.py`, `inference.py`, …) is untouched and unwired.
- Next: M3 — real furniture catalog + GLB placement with automatic occlusion.
