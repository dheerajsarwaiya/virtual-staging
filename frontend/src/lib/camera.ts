// OpenCV solvePnP (R,t) -> three.js camera. THE #1 footgun.
//
// solvePnP returns world->camera in OpenCV convention (+X right, +Y DOWN, +Z FORWARD).
// three.js cameras are +X right, +Y UP, looking down -Z. Convert by (a) transposing to
// camera->world, then (b) flipping the Y and Z axes. Camera world position = -R^T t.
// Get this wrong and the room renders mirrored/upside-down/behind the camera.
//
// Ported verbatim from the handover spec's applyCalibratedCamera helper.

import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import type { Mat3 } from './calibration';

export function applyCalibratedCamera(
  camera: PerspectiveCamera,
  K: Mat3,
  R: Mat3,
  t: [number, number, number],
  W: number,
  H: number,
): void {
  // 1) Intrinsics -> vertical FoV. Assumes principal point ~ image center (we seed
  //    cx,cy there and never refine them off-center, so fov alone is exact here).
  const fy = K[1][1];
  camera.fov = (2 * Math.atan(H / (2 * fy)) * 180) / Math.PI;
  camera.aspect = W / H;
  camera.updateProjectionMatrix();

  // 2) R^T = camera->world (row-major R transposed = column reads).
  const Rt = [
    [R[0][0], R[1][0], R[2][0]],
    [R[0][1], R[1][1], R[2][1]],
    [R[0][2], R[1][2], R[2][2]],
  ];
  // 3) Flip Y and Z (OpenCV->three.js): negate columns 1 and 2 of R^T. Position = -R^T t.
  const m = new Matrix4().set(
    Rt[0][0], -Rt[0][1], -Rt[0][2], 0,
    Rt[1][0], -Rt[1][1], -Rt[1][2], 0,
    Rt[2][0], -Rt[2][1], -Rt[2][2], 0,
    0, 0, 0, 1,
  );
  const pos = new Vector3(
    -(Rt[0][0] * t[0] + Rt[0][1] * t[1] + Rt[0][2] * t[2]),
    -(Rt[1][0] * t[0] + Rt[1][1] * t[1] + Rt[1][2] * t[2]),
    -(Rt[2][0] * t[0] + Rt[2][1] * t[1] + Rt[2][2] * t[2]),
  );
  m.setPosition(pos);
  m.decompose(camera.position, camera.quaternion, camera.scale);
  // Sanity (see spec): camera.position.y must be ~ camera_height_m (positive ~1.4);
  // the world floor (Y=0) then renders below the horizon.
}
