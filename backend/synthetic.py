"""Synthetic pinhole camera — ground truth for deterministic calibration tests.

Builds an OpenCV world->camera pose via a look-at construction (a proper rotation,
det=+1) and projects world points to padded-frame pixels. Used by tests and the
footgun-2 sanity check so we never depend on a real photo to prove the geometry.
"""

from __future__ import annotations

from typing import Tuple

import cv2
import numpy as np


def look_at_world_to_camera(
    center: np.ndarray, target: np.ndarray, up_hint: np.ndarray = np.array([0.0, 1.0, 0.0])
) -> Tuple[np.ndarray, np.ndarray]:
    """Return (R, tvec) world->camera (OpenCV: +X right, +Y down, +Z forward).

    Camera +Z points from ``center`` toward ``target``. The result is a proper
    rotation; image handedness (which world axis maps to image-right) falls out of
    the geometry, exactly as with a real camera.
    """
    fwd = target - center
    fwd = fwd / np.linalg.norm(fwd)              # camera +Z
    right = np.cross(fwd, up_hint)
    right = right / np.linalg.norm(right)         # camera +X
    down = np.cross(fwd, right)                   # camera +Y (down); [right,down,fwd] is RH
    R_cw = np.column_stack([right, down, fwd])    # camera->world (columns are world dirs)
    R = R_cw.T                                    # world->camera
    tvec = -R @ center
    return R, tvec.reshape(3)


def intrinsics(width: int, height: int, focal: float) -> np.ndarray:
    return np.array([[focal, 0, width / 2.0], [0, focal, height / 2.0], [0, 0, 1]], dtype=np.float64)


def project(points_world: np.ndarray, R: np.ndarray, tvec: np.ndarray, K: np.ndarray) -> np.ndarray:
    """Project Nx3 world points to Nx2 padded-frame pixels."""
    rvec, _ = cv2.Rodrigues(R)
    proj, _ = cv2.projectPoints(points_world.astype(np.float64), rvec, tvec.reshape(3, 1), K, None)
    return proj.reshape(-1, 2)
