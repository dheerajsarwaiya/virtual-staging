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
    wall_dirs: List[List[float]]  # two unit snap axes in world space (from real edges)
    floor_polygon: List[List[float]]  # the 4 floor corners as [x,z] on Y=0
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
            "floor_polygon": self.floor_polygon,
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


def _circle_intersect(c0, r0, c1, r1):
    """Intersection points of two circles in the 2D (x,z) plane.

    Raises ValueError when the circles don't meet — i.e. the measured lengths can't
    form a triangle (a mistyped tape reading). Returns the two solutions as (x,z).
    """
    c0 = np.asarray(c0, float)
    c1 = np.asarray(c1, float)
    d = float(np.linalg.norm(c1 - c0))
    if d < 1e-9:
        raise ValueError("degenerate measurements (two corners coincide)")
    if d > r0 + r1 + 1e-6 or d < abs(r0 - r1) - 1e-6:
        raise ValueError(
            f"measured lengths are inconsistent (a triangle with sides "
            f"{r0:.3f}, {r1:.3f}, {d:.3f} m cannot close)"
        )
    a = (r0 * r0 - r1 * r1 + d * d) / (2 * d)
    h2 = max(0.0, r0 * r0 - a * a)
    h = np.sqrt(h2)
    u = (c1 - c0) / d               # unit vector c0->c1
    perp = np.array([-u[1], u[0]])  # perpendicular in the plane
    mid = c0 + a * u
    return (mid + h * perp, mid - h * perp)


def _quad_object_points(sides, diagonal) -> np.ndarray:
    """Reconstruct a floor quadrilateral (Y=0) from 4 side lengths + 1 diagonal.

    ``sides`` = [s01, s12, s23, s30] in click order (corner1->2, 2->3, 3->4, 4->1);
    ``diagonal`` = distance corner1<->corner3 (P0<->P2). Five lengths fully pin a
    quad's metric shape (4 sides alone leave it free to flex — hence the diagonal).

    Places P0 at the origin and P1 along +X, then trilaterates P2 and P3 so the
    polygon traces the same winding as the rectangle path (P1, P3 on opposite sides
    of the P0-P2 diagonal => a simple, non-self-intersecting quad).
    """
    s01, s12, s23, s30 = (float(s) for s in sides)
    d02 = float(diagonal)
    if min(s01, s12, s23, s30, d02) <= 0:
        raise ValueError("all lengths must be positive")

    P0 = np.array([0.0, 0.0])
    P1 = np.array([s01, 0.0])
    # P2: on circle(P0, diagonal) and circle(P1, s12); pick the +Z solution.
    for cand in _circle_intersect(P0, d02, P1, s12):
        if cand[1] > 0:
            P2 = cand
            break
    else:
        raise ValueError("could not place corner 3 above the baseline; check lengths")
    # P3: on circle(P0, s30) and circle(P2, s23); pick the side of the P0-P2 diagonal
    # opposite P1 so the quad stays simple.
    cross_p1 = P2[0] * P1[1] - P2[1] * P1[0]  # sign of P1 vs line P0->P2
    P3 = None
    for cand in _circle_intersect(P0, s30, P2, s23):
        cross_c = P2[0] * cand[1] - P2[1] * cand[0]
        if cross_c * cross_p1 < 0:  # opposite side of the diagonal
            P3 = cand
            break
    if P3 is None:
        raise ValueError("could not close the quadrilateral; check side/diagonal lengths")

    pts2d = np.array([P0, P1, P2, P3])
    objp = np.column_stack([pts2d[:, 0], np.zeros(4), pts2d[:, 1]]).astype(np.float64)
    return objp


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


def _normalize_wall_tops(wall_tops: dict) -> Tuple[float, list]:
    """Normalize a wall-top spec to (height_m, [(corner_index, x, y), ...]).

    Accepts either:
      - {"height_m": h, "tops": [[corner_index, x, y], ...]}  (partial — e.g. just the
        two top corners of the FAR wall, which pins the camera tilt cheaply), or
      - {"height_m": h, "corners_px": [(x,y) x4]}             (full ceiling: all 4 corners).
    """
    h = float(wall_tops["height_m"])
    if "tops" in wall_tops:
        tops = [(int(i), float(x), float(y)) for (i, x, y) in wall_tops["tops"]]
    else:
        tops = [(i, float(x), float(y)) for i, (x, y) in enumerate(wall_tops["corners_px"])]
    if not tops:
        raise ValueError("wall_tops needs at least one top corner")
    return h, tops


def _refine_with_wall_tops(objp_floor, imgp_floor, wall_tops, K, rvec_init, tvec_init):
    """Add vertical (wall-top) correspondences and re-solve for a stabler pose.

    Each top point sits directly above floor corner ``i`` at world Y = +h, giving the
    solve a vertical constraint that tightens the camera's pitch/tilt. Works for any
    floor shape and any subset of corners (2 far-wall tops are enough to help a lot).
    Uses ITERATIVE with the prior pose as guess.
    """
    h, tops = _normalize_wall_tops(wall_tops)
    floor_pts = np.asarray(objp_floor, dtype=np.float64)
    extra_obj, extra_px = [], []
    for idx, x, y in tops:
        p = floor_pts[idx].copy()
        p[1] = h  # lift that floor corner straight up to the wall top
        extra_obj.append(p)
        extra_px.append([x, y])

    objp = np.vstack([floor_pts, np.asarray(extra_obj)])
    imgp = np.vstack([imgp_floor.reshape(-1, 2), np.asarray(extra_px)])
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
    floor_dims_m: Optional[dict] = None,
    ceiling: Optional[dict] = None,
    exif_focal: Optional[float] = None,
    crop_box: Optional[Tuple[int, int, int, int]] = None,
    floor_quad_m: Optional[dict] = None,
    wall_tops: Optional[dict] = None,
) -> SceneCalibration:
    """Recover camera pose + metric floor plane from 4 floor-corner clicks.

    The floor's real metric shape comes from ONE of:
      - floor_dims_m = {"w", "l"}          -> an axis-aligned rectangle (the common case),
      - floor_quad_m = {"sides":[s01,s12,s23,s30], "diagonal": d13}
                                            -> a general quadrilateral (angled/non-right
                                               floors), reconstructed from measured lengths.
    The camera can be at any angle — solvePnP recovers full 6-DOF pose; what must be
    true is that the clicked corners match the given world shape.

    Args:
        image: the PADDED-frame image (typically 1024x1024). Only its size is used.
        floor_corners_px: 4 clicks IN THE PADDED FRAME, tracing the floor perimeter.
        floor_dims_m / floor_quad_m: the real floor shape (supply exactly one).
        ceiling: optional {"height_m": h, "corners_px": [...]} to harden the solve.
        exif_focal: optional focal length already expressed in padded-frame pixels.
        crop_box: the resize_and_pad crop box, embedded in the output frame field.

    Returns SceneCalibration with R,t in OpenCV world->camera convention.
    """
    corners = np.asarray(floor_corners_px, dtype=np.float64)
    if corners.shape != (4, 2):
        raise ValueError(f"floor_corners_px must be exactly 4 (x,y) points, got {corners.shape}")

    if floor_quad_m is not None:
        objp = _quad_object_points(floor_quad_m["sides"], floor_quad_m["diagonal"])
    elif floor_dims_m is not None:
        width_m = float(floor_dims_m["w"])
        length_m = float(floor_dims_m["l"])
        if width_m <= 0 or length_m <= 0:
            raise ValueError(f"floor dims must be positive, got w={width_m}, l={length_m}")
        objp = _floor_object_points(width_m, length_m)
    else:
        raise ValueError("supply either floor_dims_m (rectangle) or floor_quad_m (measured quad)")

    # Reject degenerate quads (collinear / zero-area clicks) — fail fast.
    area = cv2.contourArea(corners.astype(np.float32))
    if area < 1.0:
        raise ValueError("floor corners are degenerate (near-zero area); check click order")

    W, H = image.size
    if crop_box is None:
        crop_box = (0, 0, W, H)

    imgp = corners.reshape(-1, 1, 2)

    K = _seed_intrinsics(W, H, exif_focal)
    rvec, tvec, R = _solve_planar(objp, imgp, K)
    rms = _reproj_rms(objp, imgp, rvec, tvec, K)

    # If the seed focal is clearly wrong, refine it (keeps M1 simple: only when needed).
    if rms > REPROJ_WARN_PX:
        K, rvec, tvec, R, rms = _refine_focal(objp, imgp, W, H, exif_focal)

    # Optional vertical (wall-top) correspondences harden the pose — especially the
    # camera tilt. `ceiling` (full 4-corner) and `wall_tops` (partial, e.g. the far
    # wall's 2 top corners) both feed the same mechanism.
    ceiling_height_m: Optional[float] = None
    vertical = wall_tops if wall_tops is not None else ceiling
    if vertical is not None:
        ceiling_height_m = float(vertical["height_m"])
        rvec, tvec, objp_full, imgp_full = _refine_with_wall_tops(
            objp, imgp, vertical, K, rvec, tvec
        )
        R, _ = cv2.Rodrigues(rvec)
        rms = _reproj_rms(objp_full, imgp_full, rvec, tvec, K)

    tvec = tvec.reshape(3)
    C = _camera_position_world(R, tvec)
    camera_height_m = float(C[1])  # = -(R^T t)[1], world Y up, floor at Y=0

    # Snap axes = the two floor edges meeting at corner 0 (P0->P1 and P0->P3).
    # For a rectangle these come out [1,0,0] and [0,0,1]; for a quad they follow the
    # real walls. floor_polygon carries the reconstructed corners for the client.
    e1 = objp[1] - objp[0]
    e2 = objp[3] - objp[0]
    wall_dirs = [(e1 / np.linalg.norm(e1)).tolist(), (e2 / np.linalg.norm(e2)).tolist()]
    floor_polygon = [[float(p[0]), float(p[2])] for p in objp]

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
        floor_polygon=floor_polygon,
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
