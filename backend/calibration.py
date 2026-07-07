"""Metric calibration — recover camera pose + metric floor plane from 4 floor clicks.

Pure classical geometry: ``cv2.solvePnP`` (planar IPPE). No ML, no GPU, no diffusion.

Contract (see spec's SceneCalibration schema): the returned ``R, t`` are the OpenCV
**world->camera** pose (+X right, +Y DOWN, +Z forward). The flip to three.js
(+Y up, looking down -Z) happens client-side via ``applyCalibratedCamera`` — do NOT
pre-flip here, or the client would double-flip (footgun #2). Every pixel coordinate is
in the padded-1024 frame (footgun #1); see ``frame.py``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

import cv2
import numpy as np
from PIL import Image

Point = Tuple[float, float]

# Reprojection error above this (padded-frame px) means the clicks/dims are likely
# inconsistent — surface a warning to the caller.
REPROJ_WARN_PX = 5.0


@dataclass
class SceneCalibration:
    """Calibration <-> placement contract. ``to_dict`` matches the spec schema exactly."""

    frame: dict                  # {width, height, crop_box:[x1,y1,x2,y2]}
    K: List[List[float]]         # 3x3 padded-frame intrinsics
    R: List[List[float]]         # 3x3 world->camera rotation (OpenCV convention)
    t: List[float]               # [tx,ty,tz] meters (world->camera translation)
    camera_height_m: float
    floor_plane: dict            # {normal:[0,1,0], d:0}
    meters_per_unit: float
    wall_dirs: List[List[float]]  # two unit snap axes in world space
    ceiling_height_m: Optional[float]
    reproj_error_px: float
    warning: Optional[str] = None

    def to_dict(self) -> dict:
        d = {
            "frame": self.frame,
            "K": self.K,
            "R": self.R,
            "t": self.t,
            "camera_height_m": self.camera_height_m,
            "floor_plane": self.floor_plane,
            "meters_per_unit": self.meters_per_unit,
            "wall_dirs": self.wall_dirs,
            "ceiling_height_m": self.ceiling_height_m,
            "reproj_error_px": self.reproj_error_px,
        }
        if self.warning:
            d["warning"] = self.warning
        return d


def _seed_intrinsics(width: int, height: int, exif_focal: Optional[float]) -> np.ndarray:
    """K seed: exif focal (already in padded-frame px) if available, else 1.2*max(W,H)."""
    focal = exif_focal if exif_focal else 1.2 * max(width, height)
    cx, cy = width / 2.0, height / 2.0
    return np.array([[focal, 0, cx], [0, focal, cy], [0, 0, 1]], dtype=np.float64)


def _floor_object_points(width_m: float, length_m: float) -> np.ndarray:
    """World floor rectangle (Y up, Y=0), in click order tracing the rectangle.

    corner0->(0,0,0), corner1->(W,0,0), corner2->(W,0,L), corner3->(0,0,L).
    Click order must trace the perimeter — adjacent clicks are adjacent corners,
    NOT diagonal.
    """
    return np.array(
        [
            [0.0, 0.0, 0.0],
            [width_m, 0.0, 0.0],
            [width_m, 0.0, length_m],
            [0.0, 0.0, length_m],
        ],
        dtype=np.float64,
    )


def _reproj_rms(objp: np.ndarray, imgp: np.ndarray, rvec, tvec, K) -> float:
    proj, _ = cv2.projectPoints(objp, rvec, tvec, K, None)
    proj = proj.reshape(-1, 2)
    return float(np.sqrt(np.mean(np.sum((proj - imgp.reshape(-1, 2)) ** 2, axis=1))))


def _camera_position_world(R: np.ndarray, tvec: np.ndarray) -> np.ndarray:
    """C = -R^T t  (camera center in world coords)."""
    return (-R.T @ tvec).reshape(3)


def _all_points_in_front(objp: np.ndarray, R: np.ndarray, tvec: np.ndarray) -> bool:
    """True if every world point has positive camera-space Z (in front of the lens)."""
    cam = (R @ objp.T + tvec.reshape(3, 1)).T  # world->camera
    return bool(np.all(cam[:, 2] > 0))


def _solve_planar(objp: np.ndarray, imgp: np.ndarray, K: np.ndarray):
    """Planar solve on the Y=0 floor, returning the physically valid pose.

    NOTE (deviation from the spec's literal SOLVEPNP_IPPE): IPPE proved numerically
    unstable for the oblique/wide-angle floor views this app targets — on clean
    synthetic ground truth it reprojected with thousands of px of error while SQPNP and
    ITERATIVE both recovered the exact pose (rms=0). SQPNP is a global, planar-capable
    PnP, so we use it directly on the Y-up floor points. We still enumerate every
    returned solution and pick the physically valid one (camera ABOVE the floor, all
    points in front, lowest reprojection error) to reject any mirrored/flipped fold —
    the classic upside-down-room bug.
    """
    n, rvecs, tvecs, errs = cv2.solvePnPGeneric(
        objp, imgp, K, None, flags=cv2.SOLVEPNP_SQPNP
    )
    candidates = []
    for i in range(n):
        rvec, tvec = rvecs[i], tvecs[i]
        R, _ = cv2.Rodrigues(rvec)
        C = _camera_position_world(R, tvec)
        in_front = _all_points_in_front(objp, R, tvec)
        rms = _reproj_rms(objp, imgp, rvec, tvec, K)
        candidates.append((rvec, tvec, R, C, in_front, rms))

    # Prefer camera-above-floor AND all-points-in-front; break ties by reproj error.
    def rank(c):
        _, _, _, C, in_front, rms = c
        valid = (C[1] > 0) and in_front
        return (0 if valid else 1, rms)

    candidates.sort(key=rank)
    return candidates[0][:3]  # (rvec, tvec, R)


def _refine_focal(objp, imgp, width, height, exif_focal):
    """Coarse 1D search over focal length to minimize reprojection error.

    Only worth running when the seed focal is clearly off (high reproj error). Keeps
    us scipy-free — re-solves the planar problem across a range of focals and keeps
    the best. Returns (K, rvec, tvec, R, rms).
    """
    base = exif_focal if exif_focal else 1.2 * max(width, height)
    cx, cy = width / 2.0, height / 2.0
    best = None
    # Sweep 0.5x .. 2.0x the seed focal.
    for scale in np.linspace(0.5, 2.0, 61):
        focal = base * scale
        K = np.array([[focal, 0, cx], [0, focal, cy], [0, 0, 1]], dtype=np.float64)
        rvec, tvec, R = _solve_planar(objp, imgp, K)
        rms = _reproj_rms(objp, imgp, rvec, tvec, K)
        if best is None or rms < best[-1]:
            best = (K, rvec, tvec, R, rms)
    return best


def _refine_with_ceiling(objp_floor, imgp_floor, ceiling, width_m, length_m,
                         K, rvec_init, tvec_init):
    """Add vertical (ceiling) correspondences and re-solve for a stabler pose.

    ceiling = {"height_m": h, "corners_px": [(x,y), ...]} where corner i sits directly
    above floor corner i at world Y = +h. Uses ITERATIVE with the IPPE pose as guess.
    """
    h = float(ceiling["height_m"])
    ceil_px = np.asarray(ceiling["corners_px"], dtype=np.float64)
    floor_pts = _floor_object_points(width_m, length_m)
    ceil_pts = floor_pts.copy()
    ceil_pts[:, 1] = h  # lift to ceiling height (Y up)

    objp = np.vstack([floor_pts, ceil_pts])
    imgp = np.vstack([imgp_floor.reshape(-1, 2), ceil_px])
    ok, rvec, tvec = cv2.solvePnP(
        objp, imgp, K, None, rvec_init.copy(), tvec_init.copy(),
        useExtrinsicGuess=True, flags=cv2.SOLVEPNP_ITERATIVE,
    )
    if not ok:
        return rvec_init, tvec_init, objp, imgp
    return rvec, tvec, objp, imgp


def calibrate(
    image: Image.Image,
    floor_corners_px: Sequence[Point],
    floor_dims_m: dict,
    ceiling: Optional[dict] = None,
    exif_focal: Optional[float] = None,
    crop_box: Optional[Tuple[int, int, int, int]] = None,
) -> SceneCalibration:
    """Recover camera pose + metric floor plane from 4 floor-corner clicks.

    Args:
        image: the PADDED-frame image (typically 1024x1024). Only its size is used.
        floor_corners_px: 4 clicks IN THE PADDED FRAME, tracing the floor rectangle.
        floor_dims_m: {"w": width_m, "l": length_m} — the real rectangle dimensions.
        ceiling: optional {"height_m": h, "corners_px": [...]} to harden the solve.
        exif_focal: optional focal length already expressed in padded-frame pixels.
        crop_box: the resize_and_pad crop box, embedded in the output frame field.

    Returns SceneCalibration with R,t in OpenCV world->camera convention.
    """
    corners = np.asarray(floor_corners_px, dtype=np.float64)
    if corners.shape != (4, 2):
        raise ValueError(f"floor_corners_px must be exactly 4 (x,y) points, got {corners.shape}")

    width_m = float(floor_dims_m["w"])
    length_m = float(floor_dims_m["l"])
    if width_m <= 0 or length_m <= 0:
        raise ValueError(f"floor dims must be positive, got w={width_m}, l={length_m}")

    # Reject degenerate quads (collinear / zero-area clicks) — fail fast.
    area = cv2.contourArea(corners.astype(np.float32))
    if area < 1.0:
        raise ValueError("floor corners are degenerate (near-zero area); check click order")

    W, H = image.size
    if crop_box is None:
        crop_box = (0, 0, W, H)

    objp = _floor_object_points(width_m, length_m)
    imgp = corners.reshape(-1, 1, 2)

    K = _seed_intrinsics(W, H, exif_focal)
    rvec, tvec, R = _solve_planar(objp, imgp, K)
    rms = _reproj_rms(objp, imgp, rvec, tvec, K)

    # If the seed focal is clearly wrong, refine it (keeps M1 simple: only when needed).
    if rms > REPROJ_WARN_PX:
        K, rvec, tvec, R, rms = _refine_focal(objp, imgp, W, H, exif_focal)

    # Optional ceiling correspondences harden the pose (adds a vertical constraint).
    ceiling_height_m: Optional[float] = None
    if ceiling is not None:
        ceiling_height_m = float(ceiling["height_m"])
        rvec, tvec, objp_full, imgp_full = _refine_with_ceiling(
            objp, imgp, ceiling, width_m, length_m, K, rvec, tvec
        )
        R, _ = cv2.Rodrigues(rvec)
        rms = _reproj_rms(objp_full, imgp_full, rvec, tvec, K)

    tvec = tvec.reshape(3)
    C = _camera_position_world(R, tvec)
    camera_height_m = float(C[1])  # = -(R^T t)[1], world Y up, floor at Y=0

    # Rectangle edges are axis-aligned by construction -> world snap axes.
    wall_dirs = [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]

    warning = None
    if rms > REPROJ_WARN_PX:
        warning = f"high reprojection error ({rms:.1f}px > {REPROJ_WARN_PX}px); check corner order/dims"

    return SceneCalibration(
        frame={"width": W, "height": H, "crop_box": list(crop_box)},
        K=K.tolist(),
        R=R.tolist(),
        t=[float(v) for v in tvec],
        camera_height_m=camera_height_m,
        floor_plane={"normal": [0.0, 1.0, 0.0], "d": 0.0},
        meters_per_unit=1.0,
        wall_dirs=wall_dirs,
        ceiling_height_m=ceiling_height_m,
        reproj_error_px=round(rms, 3),
        warning=warning,
    )


def read_exif_focal_px(image: Image.Image) -> Optional[float]:
    """Best-effort focal length in padded-frame pixels from EXIF; None if unavailable.

    EXIF stores focal length in mm plus (sometimes) the 35mm-equivalent. Converting to
    pixels needs the sensor width, which is rarely present. We use the 35mm-equivalent
    focal when available: fx_px ~= (f35 / 36mm) * frame_width. Returns None otherwise,
    letting calibrate() fall back to the 1.2*max(W,H) heuristic.
    """
    try:
        exif = image.getexif()
    except Exception:
        return None
    if not exif:
        return None
    # 0xA405 = FocalLengthIn35mmFilm
    f35 = exif.get(0xA405)
    if f35:
        frame_w = max(image.size)
        return float(f35) / 36.0 * frame_w
    return None
