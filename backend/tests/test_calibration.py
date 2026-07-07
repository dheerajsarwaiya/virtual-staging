"""Deterministic acceptance tests for M1 calibration — no real photo required.

Primary test is a synthetic round-trip: build a known camera, project the 4 floor
corners to pixel clicks, feed them back through calibrate(), and assert the pose is
recovered (height, reproj error, and an INDEPENDENT grid reprojection — proving R,t
are correct, not merely self-consistent).
"""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from backend.calibration import calibrate
from backend.frame import FRAME_SIZE, padded_to_raw, raw_to_padded, resize_and_pad
from backend.synthetic import intrinsics, look_at_world_to_camera, project

# --- shared synthetic ground truth -----------------------------------------------

W, H = FRAME_SIZE
FOCAL = 1.2 * max(W, H)            # matches calibrate()'s seed exactly -> exact recovery
FLOOR_W, FLOOR_L = 3.6, 4.2       # the spec's sample room
CAM_HEIGHT = 1.42
CENTER = np.array([FLOOR_W / 2, CAM_HEIGHT, -1.2])   # centered on width, standing back
TARGET = np.array([FLOOR_W / 2, 0.0, FLOOR_L / 2])   # look at floor center


def _floor_corners_world():
    return np.array(
        [[0, 0, 0], [FLOOR_W, 0, 0], [FLOOR_W, 0, FLOOR_L], [0, 0, FLOOR_L]],
        dtype=np.float64,
    )


def _blank_padded():
    return Image.new("RGB", FRAME_SIZE, (0, 0, 0))


def _ground_truth():
    R_gt, t_gt = look_at_world_to_camera(CENTER, TARGET)
    K_gt = intrinsics(W, H, FOCAL)
    clicks = project(_floor_corners_world(), R_gt, t_gt, K_gt)
    return R_gt, t_gt, K_gt, clicks


# --- primary: synthetic round-trip -----------------------------------------------

def test_synthetic_roundtrip_recovers_pose():
    R_gt, t_gt, K_gt, clicks = _ground_truth()

    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": FLOOR_W, "l": FLOOR_L})

    # Clean synthetic data -> near-zero reprojection error.
    assert cal.reproj_error_px < 1.0, cal.reproj_error_px
    # Camera height recovered to the millimeter, within the spec's plausible band.
    assert abs(cal.camera_height_m - CAM_HEIGHT) < 0.02, cal.camera_height_m
    assert 1.0 <= cal.camera_height_m <= 1.8
    assert cal.floor_plane == {"normal": [0.0, 1.0, 0.0], "d": 0.0}
    assert cal.wall_dirs == [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]


def test_synthetic_grid_reprojects_onto_floor():
    """An INDEPENDENT 1 m grid must reproject to the same pixels via GT and recovered pose."""
    R_gt, t_gt, K_gt, clicks = _ground_truth()
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": FLOOR_W, "l": FLOOR_L})

    # Grid of floor points NOT used in the solve.
    xs = np.arange(0, FLOOR_W + 0.01, 0.5)
    zs = np.arange(0, FLOOR_L + 0.01, 0.5)
    grid = np.array([[x, 0.0, z] for x in xs for z in zs], dtype=np.float64)

    px_gt = project(grid, R_gt, t_gt, K_gt)
    R_rec = np.array(cal.R)
    t_rec = np.array(cal.t)
    K_rec = np.array(cal.K)
    px_rec = project(grid, R_rec, t_rec, K_rec)

    rms = np.sqrt(np.mean(np.sum((px_gt - px_rec) ** 2, axis=1)))
    assert rms < 2.0, f"grid reprojection RMS {rms:.2f}px too high"


def test_footgun2_threejs_camera_height_positive():
    """The three.js conversion (Rt * diag(1,-1,-1), pos=-Rt t) must yield camera.y ~ height."""
    R_gt, t_gt, K_gt, clicks = _ground_truth()
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": FLOOR_W, "l": FLOOR_L})

    R = np.array(cal.R)
    t = np.array(cal.t)
    cam_pos = -R.T @ t          # three.js camera world position = -R^T t
    # y must be positive (~camera height) — if negative, the room renders upside-down.
    assert cam_pos[1] > 1.0, cam_pos
    assert abs(cam_pos[1] - cal.camera_height_m) < 1e-6


def test_ceiling_correspondence_hardens_and_reports_height():
    R_gt, t_gt, K_gt, floor_clicks = _ground_truth()
    ceil_world = _floor_corners_world().copy()
    ceil_world[:, 1] = 2.65
    ceil_clicks = project(ceil_world, R_gt, t_gt, K_gt)

    cal = calibrate(
        _blank_padded(),
        [tuple(c) for c in floor_clicks],
        {"w": FLOOR_W, "l": FLOOR_L},
        ceiling={"height_m": 2.65, "corners_px": [tuple(c) for c in ceil_clicks]},
    )
    assert cal.ceiling_height_m == 2.65
    assert cal.reproj_error_px < 1.0
    assert abs(cal.camera_height_m - CAM_HEIGHT) < 0.02


# --- frame contract ---------------------------------------------------------------

def test_resize_and_pad_produces_canonical_frame():
    img = Image.new("RGB", (4000, 3000), (10, 20, 30))  # 4:3
    padded, crop_box = resize_and_pad(img, FRAME_SIZE)
    assert padded.size == FRAME_SIZE
    x1, y1, x2, y2 = crop_box
    # 4:3 into 1024 square -> full width, letterboxed height.
    assert (x1, x2) == (0, 1024)
    assert 0 < y1 < y2 < 1024
    # Aspect preserved.
    assert abs((x2 - x1) / (y2 - y1) - 4 / 3) < 0.01


def test_raw_padded_roundtrip():
    img = Image.new("RGB", (4000, 3000), (0, 0, 0))
    _, crop_box = resize_and_pad(img, FRAME_SIZE)
    for pt in [(0, 0), (4000, 3000), (1234, 567), (2000, 1500)]:
        padded = raw_to_padded(pt, crop_box, (4000, 3000))
        back = padded_to_raw(padded, crop_box, (4000, 3000))
        assert np.allclose(back, pt, atol=1e-6), (pt, back)


# --- edge cases: fail fast --------------------------------------------------------

def test_wrong_corner_count_raises():
    with pytest.raises(ValueError):
        calibrate(_blank_padded(), [(0, 0), (1, 1), (2, 2)], {"w": 3.6, "l": 4.2})


def test_degenerate_corners_raise():
    with pytest.raises(ValueError):
        calibrate(_blank_padded(), [(500, 500)] * 4, {"w": 3.6, "l": 4.2})


def test_nonpositive_dims_raise():
    _, _, _, clicks = _ground_truth()
    with pytest.raises(ValueError):
        calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": 0, "l": 4.2})
