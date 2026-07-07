"""Padded-1024 frame contract — the single source of truth for pixel coordinates.

Footgun #1 (see spec): every pixel coordinate on the wire lives in the padded
1024x1024 frame produced by ``resize_and_pad``. ``K`` is expressed in that frame,
corner clicks are mapped raw->padded before calibration, and the R3F virtual camera
uses the same ``fov_from_fy`` formula. Never mix raw-image and padded pixels.

``resize_and_pad`` is re-implemented from the dropped ``app.py:42`` (copied, not
moved, so the old SD stack stays untouched).
"""

from __future__ import annotations

import math
from typing import Tuple

from PIL import Image

# The canonical wire frame. If this ever changes, K and every client coordinate
# change with it — keep it in one place.
FRAME_SIZE: Tuple[int, int] = (1024, 1024)

# (x1, y1, x2, y2): the box inside the padded frame that holds the resized image.
CropBox = Tuple[int, int, int, int]
Point = Tuple[float, float]


def resize_and_pad(
    image: Image.Image,
    target_size: Tuple[int, int] = FRAME_SIZE,
    background_color: Tuple[int, int, int] = (0, 0, 0),
) -> Tuple[Image.Image, CropBox]:
    """Aspect-preserving resize of ``image`` centered on a ``target_size`` canvas.

    Returns the padded image and the ``crop_box`` (x1, y1, x2, y2) locating the
    resized image within the padding. Identical geometry to the original
    ``app.py`` helper so downstream coordinate math is unchanged.
    """
    original_width, original_height = image.size
    target_width, target_height = target_size

    ratio_w = target_width / original_width
    ratio_h = target_height / original_height
    if ratio_w < ratio_h:
        new_width, new_height = target_width, round(original_height * ratio_w)
    else:
        new_height, new_width = target_height, round(original_width * ratio_h)

    resized = image.resize((new_width, new_height), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", target_size, background_color)
    paste_x = (target_width - new_width) // 2
    paste_y = (target_height - new_height) // 2
    canvas.paste(resized, (paste_x, paste_y))
    crop_box: CropBox = (paste_x, paste_y, paste_x + new_width, paste_y + new_height)
    return canvas, crop_box


def raw_to_padded(pt_xy: Point, crop_box: CropBox, orig_size: Tuple[int, int]) -> Point:
    """Map a click in the ORIGINAL image to the padded frame.

    ``resize_and_pad`` scales the original by ``new_w/orig_w`` (uniform — aspect
    preserved) then offsets by the paste origin. This inverts that for a point.
    """
    x1, y1, x2, y2 = crop_box
    orig_w, orig_h = orig_size
    scale_x = (x2 - x1) / orig_w
    scale_y = (y2 - y1) / orig_h
    return (x1 + pt_xy[0] * scale_x, y1 + pt_xy[1] * scale_y)


def padded_to_raw(pt_xy: Point, crop_box: CropBox, orig_size: Tuple[int, int]) -> Point:
    """Inverse of :func:`raw_to_padded` — padded-frame point back to the original image."""
    x1, y1, x2, y2 = crop_box
    orig_w, orig_h = orig_size
    scale_x = (x2 - x1) / orig_w
    scale_y = (y2 - y1) / orig_h
    return ((pt_xy[0] - x1) / scale_x, (pt_xy[1] - y1) / scale_y)


def fov_from_fy(fy: float, height: int) -> float:
    """Vertical field of view (degrees) from focal length and frame height.

    The R3F ``PerspectiveCamera`` uses exactly this: ``fov = 2*atan(H/(2*fy))``.
    Kept here so backend intrinsics and the frontend camera cannot drift apart.
    """
    return math.degrees(2.0 * math.atan(height / (2.0 * fy)))
