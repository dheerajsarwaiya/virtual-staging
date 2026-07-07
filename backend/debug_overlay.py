"""Visual acceptance helper for M1 — reproject a 1 m floor grid onto the photo.

Runs calibrate() on a real photo + 4 floor clicks + dims, then back-projects a 1 m
grid on the floor (Y=0) through K,R,t and draws it. The spec's M1 acceptance is that
this grid lies FLUSH on the floor, parallel to the walls.

Also prints camera_height_m, reproj_error_px, and the three.js camera position the
client helper would produce (footgun-2 sanity: camera.y must be positive ~height).

Usage:
  python -m backend.debug_overlay --image room.jpg --corners "x1,y1 x2,y2 x3,y3 x4,y4" \\
      --width 3.6 --length 4.2 [--out overlay.png]

Corners are in RAW image pixels, tracing the floor rectangle (adjacent, not diagonal).
"""

from __future__ import annotations

import argparse

import cv2
import numpy as np
from PIL import Image

from .calibration import calibrate, read_exif_focal_px
from .frame import FRAME_SIZE, raw_to_padded, resize_and_pad


def _parse_corners(s: str) -> list[tuple[float, float]]:
    pts = []
    for tok in s.replace(";", " ").split():
        x, y = tok.split(",")
        pts.append((float(x), float(y)))
    if len(pts) != 4:
        raise SystemExit(f"expected 4 corners, got {len(pts)}")
    return pts


def _project(points_world: np.ndarray, R: np.ndarray, t: np.ndarray, K: np.ndarray) -> np.ndarray:
    rvec, _ = cv2.Rodrigues(R)
    proj, _ = cv2.projectPoints(points_world.astype(np.float64), rvec, t.reshape(3, 1), K, None)
    return proj.reshape(-1, 2)


def draw_grid_overlay(padded: Image.Image, cal, floor_dims=None, step_m: float = 1.0,
                      span_m: float = 8.0) -> np.ndarray:
    """Return a BGR image of the padded photo with a reprojected floor grid drawn on it."""
    img = cv2.cvtColor(np.array(padded), cv2.COLOR_RGB2BGR)
    K = np.array(cal.K)
    R = np.array(cal.R)
    t = np.array(cal.t)

    ticks = np.arange(0.0, span_m + 1e-6, step_m)
    # Lines parallel to Z (constant X) and parallel to X (constant Z).
    for x in ticks:
        pts = _project(np.array([[x, 0, z] for z in ticks]), R, t, K)
        cv2.polylines(img, [pts.astype(np.int32)], False, (0, 255, 0), 1, cv2.LINE_AA)
    for z in ticks:
        pts = _project(np.array([[x, 0, z] for x in ticks]), R, t, K)
        cv2.polylines(img, [pts.astype(np.int32)], False, (0, 255, 0), 1, cv2.LINE_AA)

    # Highlight the calibrated floor rectangle edges in red.
    if floor_dims is not None:
        w, l = floor_dims
        rect = _project(np.array([[0, 0, 0], [w, 0, 0], [w, 0, l], [0, 0, l]]), R, t, K)
        cv2.polylines(img, [rect.astype(np.int32)], True, (0, 0, 255), 2, cv2.LINE_AA)
    return img


def main() -> None:
    ap = argparse.ArgumentParser(description="Reproject a 1 m floor grid to verify calibration (M1).")
    ap.add_argument("--image", required=True)
    ap.add_argument("--corners", required=True, help='RAW px, "x1,y1 x2,y2 x3,y3 x4,y4"')
    ap.add_argument("--width", type=float, required=True, help="floor width in meters (X edge)")
    ap.add_argument("--length", type=float, required=True, help="floor length in meters (Z edge)")
    ap.add_argument("--out", default="overlay.png")
    args = ap.parse_args()

    pil = Image.open(args.image).convert("RGB")
    orig_size = pil.size
    padded, crop_box = resize_and_pad(pil, FRAME_SIZE)

    corners_raw = _parse_corners(args.corners)
    corners_padded = [raw_to_padded(pt, crop_box, orig_size) for pt in corners_raw]

    cal = calibrate(
        padded, corners_padded, {"w": args.width, "l": args.length},
        exif_focal=read_exif_focal_px(pil), crop_box=crop_box,
    )

    print(f"reproj_error_px : {cal.reproj_error_px}")
    print(f"camera_height_m : {cal.camera_height_m:.3f}")
    if cal.warning:
        print(f"WARNING         : {cal.warning}")

    # Footgun-2 sanity: three.js camera position = -R^T t; y must be ~ +height.
    R = np.array(cal.R)
    t = np.array(cal.t)
    cam_pos = -R.T @ t
    print(f"three.js cam.pos: [{cam_pos[0]:.2f}, {cam_pos[1]:.2f}, {cam_pos[2]:.2f}]  "
          f"(y should be positive ~{cal.camera_height_m:.2f})")

    overlay = draw_grid_overlay(padded, cal, floor_dims=(args.width, args.length))
    cv2.imwrite(args.out, overlay)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
