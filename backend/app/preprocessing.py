from __future__ import annotations

import math
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageOps


def _detect_staff_skew(gray: np.ndarray) -> float:
    """
    Estimate small page rotation angle (in degrees, within [-8, +8]) from horizontal staff lines
    using probabilistic Hough line detection.
    """
    h, w = gray.shape[:2]
    # Downscale for fast angle estimation
    scale = min(1.0, 1400.0 / max(h, w))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1.0 else gray

    edges = cv2.Canny(small, 50, 150, apertureSize=3)
    min_len = max(80, int(small.shape[1] * 0.18))
    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 720,  # 0.25 degree resolution
        threshold=80,
        minLineLength=min_len,
        maxLineGap=15,
    )
    if lines is None:
        return 0.0

    angles: list[float] = []
    weights: list[float] = []
    for x1, y1, x2, y2 in lines[:, 0]:
        dx = x2 - x1
        dy = y2 - y1
        if abs(dx) < 1:
            continue
        angle = math.degrees(math.atan2(dy, dx))
        if -8.0 <= angle <= 8.0:
            length = math.hypot(dx, dy)
            angles.append(angle)
            weights.append(length)

    if len(angles) < 5:
        return 0.0

    # Weighted median is robust against beamed notes and slurs
    order = np.argsort(angles)
    sorted_angles = np.array(angles)[order]
    sorted_weights = np.array(weights)[order]
    cum = np.cumsum(sorted_weights)
    median_idx = int(np.searchsorted(cum, cum[-1] * 0.5))
    median_angle = float(sorted_angles[min(median_idx, len(sorted_angles) - 1)])

    # Ignore negligible sub-0.35° jitter
    return median_angle if abs(median_angle) >= 0.35 else 0.0


def _rotate_white_bg(img: np.ndarray, angle_deg: float) -> np.ndarray:
    h, w = img.shape[:2]
    center = (w / 2.0, h / 2.0)
    mat = cv2.getRotationMatrix2D(center, angle_deg, 1.0)
    return cv2.warpAffine(
        img,
        mat,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255) if img.ndim == 3 else 255,
    )


def preprocess_sheet_image(src_path: Path, out_path: Path) -> dict[str, float | bool]:
    """
    Smart sheet-music image preprocessing:
    - Normalizes EXIF orientation
    - Detects uneven lighting / camera shadows and applies gentle background division
    - Detects and corrects page tilt (deskew) using staff lines
    - Preserves crisp staff lines on already-clean digital scans
    """
    with Image.open(src_path) as pil_img:
        pil_img = ImageOps.exif_transpose(pil_img)
        if pil_img.mode not in ("RGB", "L"):
            bg = Image.new("RGB", pil_img.size, (255, 255, 255))
            if pil_img.mode == "RGBA":
                bg.paste(pil_img, mask=pil_img.split()[3])
            else:
                bg.paste(pil_img.convert("RGB"))
            pil_img = bg
        rgb = np.array(pil_img.convert("RGB"))

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)

    # Detect whether lighting/background is uneven (typical for smartphone photos or yellowed scans)
    # Estimate smooth background via large Gaussian blur
    ksize = max(51, (min(gray.shape[:2]) // 18) | 1)
    bg_est = cv2.GaussianBlur(gray, (ksize, ksize), 0)
    bg_std = float(np.std(bg_est))
    bg_p90 = float(np.percentile(bg_est, 90))
    bg_p10 = float(np.percentile(bg_est, 10))
    uneven_lighting = (bg_p90 - bg_p10) > 22.0 or bg_std > 12.0 or bg_p90 < 232.0

    shadow_normalized = False
    if uneven_lighting:
        # Divide image by smooth background estimate to flatten shadows while preserving gray anti-aliasing
        normalized = cv2.divide(gray, np.maximum(bg_est, 1), scale=255)
        # Gentle contrast stretch so staff lines stay crisp and background is clean white
        p2, p98 = np.percentile(normalized, (1, 96))
        if p98 > p2 + 20:
            normalized = np.clip((normalized.astype(np.float32) - p2) * (255.0 / (p98 - p2)), 0, 255).astype(np.uint8)
        work = cv2.cvtColor(normalized, cv2.COLOR_GRAY2RGB)
        shadow_normalized = True
    else:
        work = rgb

    # Deskew using staff lines
    work_gray = cv2.cvtColor(work, cv2.COLOR_RGB2GRAY)
    skew_deg = _detect_staff_skew(work_gray)
    if abs(skew_deg) >= 0.35:
        work = _rotate_white_bg(work, skew_deg)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(work).save(out_path, format="PNG")

    return {
        "shadow_normalized": shadow_normalized,
        "skew_corrected_deg": round(skew_deg, 2),
        "uneven_lighting_detected": uneven_lighting,
    }
