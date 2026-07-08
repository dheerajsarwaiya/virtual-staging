"""Deterministic acceptance tests for M1 calibration — no real photo required.

Primary test is a synthetic round-trip: build a known camera, project the 4 floor
corners to pixel clicks, feed them back through calibrate(), and assert the pose is
recovered (height, reproj error, and an INDEPENDENT grid reprojection — proving R,t
are correct, not merely self-consistent).
"""

from __future__ import annotations

import cv2
import numpy as np
import pytest
from PIL import Image

from backend.calibration import _quad_object_points, calibrate
from backend.frame import FRAME_SIZE, padded_to_raw, raw_to_padded, resize_and_pad
from backend.synthetic import intrinsics, look_at_world_to_camera, project


def _sides_and_diagonal(world_quad):
    """4 side lengths [s01,s12,s23,s30] + diagonal (corner1<->corner3) from world corners."""
    p = [np.asarray(c, float) for c in world_quad]
    sides = [np.linalg.norm(p[(i + 1) % 4] - p[i]) for i in range(4)]
    diagonal = float(np.linalg.norm(p[2] - p[0]))
    return sides, diagonal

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


# --- measured-quad floor (angled / non-rectangular) -------------------------------

# A camera standing near a corner, strongly yawed — the "photo taken at an angle" case.
YAW_CENTER = np.array([0.3, 1.5, -0.4])
YAW_TARGET = np.array([2.7, 0.0, 2.9])


def _yaw_gt(world_quad):
    R_gt, t_gt = look_at_world_to_camera(YAW_CENTER, YAW_TARGET)
    K_gt = intrinsics(W, H, FOCAL)
    clicks = project(np.asarray(world_quad, float), R_gt, t_gt, K_gt)
    return R_gt, t_gt, K_gt, clicks


def test_quad_reconstruction_shape():
    """_quad_object_points rebuilds the metric shape from sides + diagonal."""
    trap = [[0, 0, 0], [3.6, 0, 0], [3.0, 0, 4.2], [0.6, 0, 4.2]]
    sides, diag = _sides_and_diagonal(trap)
    objp = _quad_object_points(sides, diag)
    expected = np.array(trap, float)
    assert np.allclose(objp, expected, atol=1e-6), objp


def test_rectangle_via_quad_matches_dims_path():
    """A rectangle expressed as sides+diagonal calibrates like the {w,l} path (reproj~0)."""
    rect = [[0, 0, 0], [3.6, 0, 0], [3.6, 0, 4.2], [0, 0, 4.2]]
    sides, diag = _sides_and_diagonal(rect)
    _, _, _, clicks = _yaw_gt(rect)
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks],
                    floor_quad_m={"sides": sides, "diagonal": diag})
    assert cal.reproj_error_px < 1.0, cal.reproj_error_px
    assert np.allclose(cal.floor_polygon, [[0, 0], [3.6, 0], [3.6, 4.2], [0, 4.2]], atol=1e-3)
    assert np.allclose(cal.wall_dirs, [[1, 0, 0], [0, 0, 1]], atol=1e-6)


def test_trapezoid_quad_recovers_where_rectangle_fails():
    """The non-rectangular floor that reproj'd at ~99px under {w,l} now fits at ~0px."""
    trap = [[0, 0, 0], [3.6, 0, 0], [3.0, 0, 4.2], [0.6, 0, 4.2]]
    sides, diag = _sides_and_diagonal(trap)
    _, _, _, clicks = _yaw_gt(trap)

    bad = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": 3.6, "l": 4.2})
    good = calibrate(_blank_padded(), [tuple(c) for c in clicks],
                     floor_quad_m={"sides": sides, "diagonal": diag})
    assert bad.reproj_error_px > 20        # rectangle model can't fit the trapezoid
    assert good.reproj_error_px < 1.0      # measured quad fits it
    assert np.allclose(good.floor_polygon, [[0, 0], [3.6, 0], [3.0, 4.2], [0.6, 4.2]], atol=1e-3)


def test_inconsistent_lengths_raise():
    with pytest.raises(ValueError):
        _quad_object_points([1.0, 1.0, 1.0, 1.0], diagonal=10.0)  # diagonal can't close


def test_right_angle_corner_reconstructs_shape():
    """4 sides + a known 90° corner reconstruct the quad without any diagonal."""
    # A quad with a right angle at corner 0 (edges P0->P1 and P0->P3 perpendicular).
    quad = [[0, 0, 0], [3.0, 0, 0], [2.6, 0, 4.0], [0, 0, 4.0]]
    sides, _ = _sides_and_diagonal(quad)
    objp = _quad_object_points(sides, right_angle_corner=0)
    assert np.allclose(objp, np.array(quad, float), atol=1e-6), objp
    # The two edges at corner 0 are perpendicular.
    e_a = objp[1] - objp[0]
    e_b = objp[3] - objp[0]
    assert abs(float(e_a @ e_b)) < 1e-9


def test_right_angle_corner_calibrates_and_diagonal_free():
    """End-to-end: a non-rectangular floor with one square corner calibrates from
    4 sides + the right angle alone (no diagonal), even under a yawed camera."""
    quad = [[0, 0, 0], [3.0, 0, 0], [2.6, 0, 4.0], [0, 0, 4.0]]  # right angle at corner 0
    sides, _ = _sides_and_diagonal(quad)
    _, _, _, clicks = _yaw_gt(quad)
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks],
                    floor_quad_m={"sides": sides, "right_angle_corner": 0})
    assert cal.reproj_error_px < 1.0, cal.reproj_error_px
    assert np.allclose(cal.floor_polygon, [[0, 0], [3.0, 0], [2.6, 4.0], [0, 4.0]], atol=1e-3)


def test_rectangle_fold_never_goes_below_floor():
    """A rectangle whose clicks correspond to the 'other fold' must still resolve to a
    camera ABOVE the floor (never a negative height) — the reported bug."""
    rect = _floor_corners_world()
    mirror = np.array([[x, 0.0, -z] for (x, _, z) in rect], float)  # reflected across near edge
    R_gt, t_gt = look_at_world_to_camera(np.array([FLOOR_W / 2, 1.5, 1.0]),
                                         np.array([FLOOR_W / 2, 0.0, -FLOOR_L / 2]))
    K_gt = intrinsics(W, H, FOCAL)
    clicks = project(mirror, R_gt, t_gt, K_gt)
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": FLOOR_W, "l": FLOOR_L})
    assert cal.camera_height_m > 0, cal.camera_height_m
    assert abs(cal.camera_height_m - 1.5) < 0.05
    assert cal.reproj_error_px < 1.0


def test_mirror_ambiguity_resolved_by_clicks():
    """Reversed click winding must still calibrate — the mirror is resolved by the image."""
    quad = [[0, 0, 0], [3.6, 0, 0], [3.0, 0, 4.2], [0.6, 0, 4.2]]  # asymmetric trapezoid
    sides, diag = _sides_and_diagonal(quad)
    # Reflect the world across the near edge -> the mirrored room a user might click.
    mirror = [[x, 0, -z] for (x, _, z) in quad]
    R_gt, t_gt = look_at_world_to_camera(np.array([1.8, 1.5, 1.0]), np.array([1.8, 0, -2.0]))
    K_gt = intrinsics(W, H, FOCAL)
    clicks = project(np.array(mirror, float), R_gt, t_gt, K_gt)
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks],
                    floor_quad_m={"sides": sides, "diagonal": diag})
    assert cal.reproj_error_px < 1.0, cal.reproj_error_px


def test_far_wall_tops_harden_tilt():
    """Two far-wall top corners (partial wall_tops) keep the solve accurate."""
    rect = [[0, 0, 0], [3.6, 0, 0], [3.6, 0, 4.2], [0, 0, 4.2]]
    R_gt, t_gt, K_gt, clicks = _yaw_gt(rect)
    h = 2.6
    # Tops above the two FAR corners (indices 2 and 3), lifted to Y=+h.
    far = np.array([[3.6, h, 4.2], [0, h, 4.2]], float)
    far_px = project(far, R_gt, t_gt, K_gt)
    cal = calibrate(_blank_padded(), [tuple(c) for c in clicks], {"w": 3.6, "l": 4.2},
                    wall_tops={"height_m": h, "tops": [[2, *far_px[0]], [3, *far_px[1]]]})
    assert cal.reproj_error_px < 1.0
    assert cal.ceiling_height_m == 2.6
    assert abs(cal.camera_height_m - 1.5) < 0.02


# --- focal / vertical scale from a height reference -------------------------------

GT_FOCAL = 820.0  # a REAL camera focal, deliberately unequal to the seed (1.2*1024=1228.8)


def _height_ref_gt():
    K_gt = intrinsics(W, H, GT_FOCAL)
    R_gt, t_gt = look_at_world_to_camera(np.array([FLOOR_W / 2, 1.55, -1.0]),
                                         np.array([FLOOR_W / 2, 0.0, FLOOR_L / 2]))
    floor = _floor_corners_world()
    above = floor.copy(); above[:, 1] = 0.3048  # ~1 ft up
    return R_gt, t_gt, K_gt, project(floor, R_gt, t_gt, K_gt), project(above, R_gt, t_gt, K_gt)


def test_focal_recovered_not_taken_from_seed():
    """Focal must be RECOVERED (a wrong seed = wrong FoV = wrong heights). Even floor-only
    recovers it in the clean case; the seed 1.2*max is never trusted as-is."""
    _, _, _, floor_clicks, _ = _height_ref_gt()
    cal = calibrate(_blank_padded(), [tuple(c) for c in floor_clicks], {"w": FLOOR_W, "l": FLOOR_L})
    assert cal.reproj_error_px < 1.0
    assert abs(cal.K[0][0] - GT_FOCAL) / GT_FOCAL < 0.05   # recovered ~820, not the 1228.8 seed
    assert abs(cal.camera_height_m - 1.55) < 0.03
    assert cal.warning and "height reference" in cal.warning  # soft tip when none given


def test_1ft_reference_recovers_focal_and_clears_tip():
    _, _, _, floor_clicks, above_clicks = _height_ref_gt()
    tops = [[i, float(above_clicks[i][0]), float(above_clicks[i][1])] for i in range(4)]
    cal = calibrate(_blank_padded(), [tuple(c) for c in floor_clicks], {"w": FLOOR_W, "l": FLOOR_L},
                    wall_tops={"height_m": 0.3048, "tops": tops})
    assert cal.reproj_error_px < 1.0
    assert abs(cal.K[0][0] - GT_FOCAL) / GT_FOCAL < 0.05
    assert abs(cal.camera_height_m - 1.55) < 0.03
    assert cal.warning is None


def test_cuboid_ceiling_recovers_focal_and_is_most_robust():
    """Fit a box: 4 floor + 4 ceiling corners at the room height. The large vertical
    baseline locks the focal/vertical scale — the most robust option, beating the small
    1 ft reference under click noise."""
    gt_focal = 900.0  # != seed
    K_gt = intrinsics(W, H, gt_focal)
    R_gt, t_gt = look_at_world_to_camera(np.array([FLOOR_W / 2, 1.5, -1.2]),
                                         np.array([FLOOR_W / 2, 0.0, FLOOR_L / 2]))
    floor = _floor_corners_world()
    room_h = 2.5
    ceil = floor.copy(); ceil[:, 1] = room_h
    fc = project(floor, R_gt, t_gt, K_gt)
    cc = project(ceil, R_gt, t_gt, K_gt)
    tops = [[i, float(cc[i][0]), float(cc[i][1])] for i in range(4)]
    cal = calibrate(_blank_padded(), [tuple(c) for c in fc], {"w": FLOOR_W, "l": FLOOR_L},
                    wall_tops={"height_m": room_h, "tops": tops})
    assert cal.reproj_error_px < 1.0
    assert abs(cal.K[0][0] - gt_focal) / gt_focal < 0.05
    assert abs(cal.camera_height_m - 1.5) < 0.03
    assert cal.ceiling_height_m == room_h

    # Under click noise, the tall ceiling baseline beats a 1 ft reference.
    above = floor.copy(); above[:, 1] = 0.3048
    ac = project(above, R_gt, t_gt, K_gt)
    rng = np.random.default_rng(7)
    e_ceil, e_1ft = [], []
    for _ in range(30):
        fcn = fc + rng.normal(0, 2.0, fc.shape)
        ccn = cc + rng.normal(0, 2.0, cc.shape)
        acn = ac + rng.normal(0, 2.0, ac.shape)
        ce = calibrate(_blank_padded(), [tuple(c) for c in fcn], {"w": FLOOR_W, "l": FLOOR_L},
                       wall_tops={"height_m": room_h, "tops": [[i, *ccn[i]] for i in range(4)]})
        ft = calibrate(_blank_padded(), [tuple(c) for c in fcn], {"w": FLOOR_W, "l": FLOOR_L},
                       wall_tops={"height_m": 0.3048, "tops": [[i, *acn[i]] for i in range(4)]})
        e_ceil.append(abs(ce.camera_height_m - 1.5))
        e_1ft.append(abs(ft.camera_height_m - 1.5))
    assert np.mean(e_ceil) < np.mean(e_1ft)  # bigger baseline => more robust


def test_inconsistent_ceiling_falls_back_to_exact_floor_fit():
    """The reported bug: bad ceiling/height clicks must NOT wreck the floor. The floor
    (4 coplanar points) still fits exactly and reprojects onto the clicked corners; the
    height inconsistency is flagged, not silently baked into a small/shifted floor."""
    K_gt = intrinsics(W, H, 900.0)
    R_gt, t_gt = look_at_world_to_camera(np.array([FLOOR_W / 2, 1.45, -1.2]),
                                         np.array([FLOOR_W / 2, 0.0, FLOOR_L / 2]))
    floor = _floor_corners_world()
    fc = project(floor, R_gt, t_gt, K_gt)
    ceil = floor.copy(); ceil[:, 1] = 2.5
    cc = project(ceil, R_gt, t_gt, K_gt) + np.array([120.0, -90.0])  # grossly mis-placed ceiling

    cal = calibrate(_blank_padded(), [tuple(c) for c in fc], {"w": FLOOR_W, "l": FLOOR_L},
                    wall_tops={"height_m": 2.5, "tops": [[i, *cc[i]] for i in range(4)]})

    # Floor fit is good despite the bad ceiling, and it reprojects onto the clicked floor.
    assert cal.reproj_error_px < 5.0, cal.reproj_error_px
    assert cal.warning and "inconsistent" in cal.warning
    K, R, t = np.array(cal.K), np.array(cal.R), np.array(cal.t)
    rvec, _ = cv2.Rodrigues(R)
    world_floor = np.array([[p[0], 0.0, p[1]] for p in cal.floor_polygon])
    proj, _ = cv2.projectPoints(world_floor, rvec, t.reshape(3, 1), K, None)
    err = np.linalg.norm(proj.reshape(-1, 2) - fc, axis=1).max()
    assert err < 5.0, f"floor outline drifted {err:.1f}px from the clicked corners"


def test_1ft_reference_improves_height_under_click_noise():
    """The real value of the 1 ft reference: off-plane points stabilize focal recovery
    against imprecise clicks, so heights are more accurate."""
    _, _, _, fc, ac = _height_ref_gt()
    rng = np.random.default_rng(42)
    e_only, e_ref = [], []
    for _ in range(40):
        fcn = fc + rng.normal(0, 2.0, fc.shape)  # ~2px click noise
        acn = ac + rng.normal(0, 2.0, ac.shape)
        only = calibrate(_blank_padded(), [tuple(c) for c in fcn], {"w": FLOOR_W, "l": FLOOR_L})
        tops = [[i, float(acn[i][0]), float(acn[i][1])] for i in range(4)]
        ref = calibrate(_blank_padded(), [tuple(c) for c in fcn], {"w": FLOOR_W, "l": FLOOR_L},
                        wall_tops={"height_m": 0.3048, "tops": tops})
        e_only.append(abs(only.camera_height_m - 1.55))
        e_ref.append(abs(ref.camera_height_m - 1.55))
    assert np.mean(e_ref) < np.mean(e_only)  # the reference measurably helps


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
