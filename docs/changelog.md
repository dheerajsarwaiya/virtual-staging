# Changelog

All notable changes to the metric-3D "shop-the-look" build. Newest first.

Format: `` - `category`: description (files) ``
Categories: `feat` `fix` `refactor` `docs` `test` `chore`.

## [Unreleased]

- `docs`: refresh the metric-calibration feature doc — floor-first priority (floor is ground
  truth), single-view door metrology, live fit feedback, the reference-cuboid model, and a
  "hard-won learnings" section (`docs/features/07-07-metric-calibration.md`).
- `feat`: the cuboid is a metric REFERENCE, not the room boundary — the real room can be
  bigger. The floor grid now extends ~6 ft beyond the reference box across the surrounding
  floor, furniture places anywhere on it, and the wall-crossing warning + wall-snap buttons
  were removed (the true walls aren't marked). The red box is shown as the measured
  reference (`frontend/src/components/StagingScene.tsx`).
- `fix`: floor must match the clicked box — prefer the exact floor fit when the 8-point
  solve would pull the floor off the clicked corners (`backend/calibration.py`).
- `feat`: live fit feedback in the box editor — as you drag nodes / measure edges, it
  re-calibrates (debounced) and shows the reprojection error (green ✓ / amber ⚠), the
  recovered floor overlaid on the photo, and any inconsistency warning, so you can fix a
  wrong dimension (usually Depth) before continuing rather than discovering it in staging
  (`frontend/src/components/CalibrationCanvas.tsx`, `frontend/src/lib/perspective.ts`).
- `fix`: bad ceiling/height clicks no longer wreck the whole calibration (reported: floor
  outline came out small/shifted with ~80px reproj). Fit the floor from its 4 coplanar
  corners first (an exact homography), use the ceiling only when it's consistent, else keep
  the exact floor fit and warn — so the floor outline always matches the placed box
  (`backend/calibration.py` `_solve_scene`).
- `feat`: measure part of an edge (e.g. a door) → compute the whole edge. Single-view
  metrology: drag two pins onto a known sub-segment, enter its length, and the full edge
  length is recovered via the edge's vanishing point (cross-ratio), correcting for
  perspective foreshortening (`frontend/src/lib/perspective.ts`,
  `frontend/src/components/CalibrationCanvas.tsx`).
- `feat`: wall-boundary feedback + snapping — a placed object that crosses the back/side
  walls glows red with a red footprint rectangle and a "crossing a wall" warning; Left/Back/
  Right buttons snap it flush against a wall (`frontend/src/components/StagingScene.tsx`).
- `feat`: straight-walls lock in the box editor — ceiling nodes track their floor node's X so
  vertical edges stay vertical; you only drag the ceiling node's height (toggleable)
  (`frontend/src/components/CalibrationCanvas.tsx`).
- `feat`: interactive box calibration UX — a default cuboid overlays the photo on load;
  drag its 8 nodes onto the room corners, click any edge and type its real length
  (one Width/Depth/Height needed). Replaced the shape/height-reference option menus
  (`frontend/src/components/CalibrationCanvas.tsx`, `frontend/src/App.css`).
- `feat`: "fit a box" calibration — 4 floor + 4 ceiling corners at the room height; the
  most robust option (8 correspondences, large vertical baseline locks the focal). Added a
  "Ceiling (box)" reference mode + live box wireframe (`backend/calibration.py`,
  `frontend/src/components/CalibrationCanvas.tsx`).
- `fix`: underground fold — the solver could place the camera below the floor (negative
  height). Always try both floor orientations and prefer the camera-above pose, for
  rectangles and quads alike (`backend/calibration.py` `_solve_scene`).
- `fix`: floor grid now sticks to the four corners via a bilinear map instead of the polygon
  bounding box, so lines no longer spill onto walls or appear to float
  (`frontend/src/components/StagingScene.tsx`).
- `feat`: recover the focal length (never trust the seed) so the vertical scale is correct;
  optional height reference (1 ft / corner, far wall) hardens it against click noise
  (`backend/calibration.py` `_refine_focal_full`, `_wall_top_correspondences`).
- `feat`: measured-quad floor — reconstruct a non-rectangular floor from 4 sides + a diagonal
  OR a known 90° corner (diagonal-free); resolves the mirror ambiguity by reprojection
  (`backend/calibration.py`).
- `feat`: feet-and-inches at the UI boundary (parse/format); meters stay internal
  (`frontend/src/lib/units.ts`).
- `feat`: R3F staging editor (M2) — camera from `K,R,t` via the OpenCV→three.js helper, photo
  backdrop, drag-on-floor + wall-snap metric boxes, swap/move/remove
  (`frontend/src/components/StagingScene.tsx`, `frontend/src/lib/camera.ts`).
- `feat`: metric calibration backend (M1) — recover camera pose + metric floor plane from
  floor-corner clicks via classical PnP (SQPNP); FastAPI `/calibrate`, `/health`, `/catalog`
  stub (`backend/frame.py`, `backend/calibration.py`, `backend/server.py`).
- `docs`: metric-calibration feature doc (`docs/features/07-07-metric-calibration.md`).
- `test`: 22 deterministic calibration tests — synthetic round-trip, focal recovery, fold
  protection, quad/right-angle/cuboid, noise robustness (`backend/tests/test_calibration.py`).

_The dropped Stable Diffusion / ControlNet / GroundingDINO generation stack
(`app.py`, `inference.py`, …) is untouched and unwired — this product is compositing, not
generation._
