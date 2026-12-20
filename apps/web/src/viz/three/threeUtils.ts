import * as THREE from "three";

let cachedWebglSupport: boolean | null = null;

export function supportsWebGL(): boolean {
  if (typeof window === "undefined") return false;
  if (cachedWebglSupport !== null) return cachedWebglSupport;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    cachedWebglSupport = Boolean(gl);
  } catch {
    cachedWebglSupport = false;
  }
  return cachedWebglSupport;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

interface OrbitState {
  theta: number;
  phi: number;
  radius: number;
  targetTheta: number;
  targetPhi: number;
  targetRadius: number;
  autoOrbit: boolean;
  dragging: boolean;
  lastX: number;
  lastY: number;
  dragDistance: number;
}

export function createOrbitState(
  theta = 0.68,
  phi = 0.92,
  radius = 16,
  autoOrbit = true,
): OrbitState {
  return {
    theta,
    phi,
    radius,
    targetTheta: theta,
    targetPhi: phi,
    targetRadius: radius,
    autoOrbit: autoOrbit && !prefersReducedMotion(),
    dragging: false,
    lastX: 0,
    lastY: 0,
    dragDistance: 0,
  };
}

export function applyOrbitToCamera(
  camera: THREE.PerspectiveCamera,
  orbit: OrbitState,
  lookTarget: THREE.Vector3,
  dt: number,
) {
  if (orbit.autoOrbit && !orbit.dragging) {
    orbit.targetTheta += dt * 0.14;
  }
  const damp = Math.min(1, dt * 8.5);
  orbit.theta += (orbit.targetTheta - orbit.theta) * damp;
  orbit.phi += (orbit.targetPhi - orbit.phi) * damp;
  orbit.radius += (orbit.targetRadius - orbit.radius) * damp;

  const sinPhi = Math.sin(orbit.phi);
  camera.position.set(
    lookTarget.x + orbit.radius * sinPhi * Math.sin(orbit.theta),
    lookTarget.y + orbit.radius * Math.cos(orbit.phi),
    lookTarget.z + orbit.radius * sinPhi * Math.cos(orbit.theta),
  );
  camera.lookAt(lookTarget);
}

export function attachPointerOrbit(
  domElement: HTMLElement,
  orbit: OrbitState,
  bounds: { minPhi?: number; maxPhi?: number } = {},
) {
  const minPhi = bounds.minPhi ?? 0.34;
  const maxPhi = bounds.maxPhi ?? 1.38;

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    orbit.dragging = true;
    orbit.dragDistance = 0;
    orbit.lastX = e.clientX;
    orbit.lastY = e.clientY;
    domElement.setPointerCapture(e.pointerId);
  };

  const onMove = (e: PointerEvent) => {
    if (!orbit.dragging) return;
    const dx = e.clientX - orbit.lastX;
    const dy = e.clientY - orbit.lastY;
    orbit.lastX = e.clientX;
    orbit.lastY = e.clientY;
    orbit.dragDistance += Math.hypot(dx, dy);
    orbit.targetTheta -= dx * 0.0075;
    orbit.targetPhi = Math.max(
      minPhi,
      Math.min(maxPhi, orbit.targetPhi - dy * 0.0062),
    );
  };

  const onUp = (e: PointerEvent) => {
    if (!orbit.dragging) return;
    orbit.dragging = false;
    if (domElement.hasPointerCapture(e.pointerId)) {
      domElement.releasePointerCapture(e.pointerId);
    }
  };

  domElement.addEventListener("pointerdown", onDown);
  domElement.addEventListener("pointermove", onMove);
  domElement.addEventListener("pointerup", onUp);
  domElement.addEventListener("pointercancel", onUp);

  return () => {
    domElement.removeEventListener("pointerdown", onDown);
    domElement.removeEventListener("pointermove", onMove);
    domElement.removeEventListener("pointerup", onUp);
    domElement.removeEventListener("pointercancel", onUp);
  };
}

export function createStudioLighting(scene: THREE.Scene) {
  const hemi = new THREE.HemisphereLight(0xf8f9ff, 0xdbe2f2, 1.15);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffffff, 1.25);
  key.position.set(10, 18, 12);
  scene.add(key);

  const rim = new THREE.DirectionalLight(0x7c6cf0, 0.55);
  rim.position.set(-14, 10, -10);
  scene.add(rim);

  const fill = new THREE.DirectionalLight(0x14b8a6, 0.35);
  fill.position.set(12, 4, -12);
  scene.add(fill);
}

export function disposeScene(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat) {
      mat.dispose();
    }
  });
  renderer.dispose();
}
