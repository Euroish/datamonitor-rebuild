import * as THREE from "three";
import { createStudioLighting } from "./threeUtils";

export interface CommunityAtlasNode {
  subreddit: string;
  postCount: number;
  commentCount: number;
  totalVolume: number;
  deltaPct: number | null;
  uniqueAuthors?: number | null;
  headline?: string | null;
}

const colorFor = (delta: number | null, sel: boolean) =>
  sel
    ? 0x5946ae
    : delta != null && delta >= 50
      ? 0x0f766e
      : delta != null && delta >= 0
        ? 0x2557d6
        : delta != null && delta < -15
          ? 0xc26d1c
          : 0x6050b8;

export function buildCommunityAtlasScene(
  nodes: readonly CommunityAtlasNode[],
  focusedSubreddit: string,
) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf6f7fc);
  scene.fog = new THREE.Fog(0xf6f7fc, 20, 44);
  createStudioLighting(scene);

  const stage = new THREE.Group();
  scene.add(stage);

  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(9.6, 64),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      transparent: true,
      opacity: 0.88,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.02;
  stage.add(floor);

  [2.6, 5.2, 7.8].forEach((r, idx) => {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(r - 0.024, r + 0.024, 72),
      new THREE.MeshBasicMaterial({
        color: idx === 0 ? 0x8b7cf6 : 0xcbd2e6,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    stage.add(ring);
  });

  const grid = new THREE.GridHelper(17, 16, 0xd4daf0, 0xe6eaf6);
  grid.position.y = 0.001;
  stage.add(grid);

  const maxLog = Math.max(
    1,
    ...nodes.map((n) => Math.log10(Math.max(10, n.totalVolume + 1))),
  );
  const interactive: THREE.Mesh[] = [];
  const meta = new Map<THREE.Object3D, CommunityAtlasNode>();
  const pulseRings: { mesh: THREE.Mesh; phase: number }[] = [];

  nodes.forEach((node, idx) => {
    const ratio = Math.log10(Math.max(10, node.totalVolume + 1)) / maxLog;
    const pillarH = 0.55 + Math.pow(ratio, 1.35) * 4.4;
    const spread = idx === 0 ? 0 : 1.55 + Math.sqrt(idx) * 1.24;
    const x = Math.cos(idx * 2.39996323) * spread;
    const z = Math.sin(idx * 2.39996323) * spread;
    const sel = node.subreddit.toLowerCase() === focusedSubreddit.toLowerCase();
    const col = colorFor(node.deltaPct, sel);

    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.52, 0.12, 6),
      new THREE.MeshStandardMaterial({
        color: sel ? 0x5946ae : 0xe4e8f5,
        roughness: 0.45,
      }),
    );
    plinth.position.set(x, 0.06, z);
    stage.add(plinth);

    const r = sel ? 0.36 : 0.27 + ratio * 0.09;
    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.88, r, pillarH, 6),
      new THREE.MeshPhysicalMaterial({
        color: col,
        roughness: 0.22,
        metalness: 0.08,
        clearcoat: 0.78,
        emissive: new THREE.Color(col),
        emissiveIntensity: sel ? 0.32 : 0.08,
      }),
    );
    pillar.position.set(x, 0.12 + pillarH / 2, z);
    stage.add(pillar);
    interactive.push(pillar);
    meta.set(pillar, node);

    const crown = new THREE.Mesh(
      new THREE.OctahedronGeometry(sel ? 0.22 : 0.14, 0),
      new THREE.MeshStandardMaterial({
        color: sel ? 0xf59e0b : col,
        emissive: new THREE.Color(sel ? 0xf59e0b : col),
        emissiveIntensity: sel ? 0.55 : 0.24,
        roughness: 0.18,
        metalness: 0.35,
      }),
    );
    crown.position.set(x, 0.12 + pillarH + 0.32, z);
    stage.add(crown);
    interactive.push(crown);
    meta.set(crown, node);

    if (sel || (node.deltaPct != null && node.deltaPct >= 100)) {
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(sel ? 0.62 : 0.44, 0.025, 10, 36),
        new THREE.MeshBasicMaterial({
          color: sel ? 0x5946ae : 0x0f766e,
          transparent: true,
          opacity: sel ? 0.78 : 0.48,
        }),
      );
      halo.rotation.x = Math.PI / 2;
      halo.position.set(x, 0.16, z);
      stage.add(halo);
      pulseRings.push({ mesh: halo, phase: idx * 0.7 });
    }
  });

  return { scene, interactive, meta, pulseRings };
}
