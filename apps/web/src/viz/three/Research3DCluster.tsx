import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  applyOrbitToCamera,
  attachPointerOrbit,
  createOrbitState,
  createStudioLighting,
  disposeScene,
  supportsWebGL,
} from "./threeUtils";

export interface ResearchClusterNode {
  key: string;
  label: string;
  value: number;
  group?: "platform" | "kind" | "community";
}

interface Research3DClusterProps {
  centerLabel: string;
  totalCount: number;
  nodes: readonly ResearchClusterNode[];
  onSelectNode?: (node: ResearchClusterNode) => void;
  height?: number;
}

const GROUP_COLORS: Record<string, number> = {
  platform: 0x2557d6,
  kind: 0x5946ae,
  community: 0x0f766e,
};

export function Research3DCluster({
  centerLabel,
  totalCount,
  nodes,
  onSelectNode,
  height = 250,
}: Research3DClusterProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const orbitRef = useRef(createOrbitState(0.5, 1.05, 12.2, true));
  const onSelectRef = useRef(onSelectNode);
  onSelectRef.current = onSelectNode;

  const [autoOrbit, setAutoOrbit] = useState(() => orbitRef.current.autoOrbit);
  const [hover, setHover] = useState<{
    node: ResearchClusterNode;
    x: number;
    y: number;
  } | null>(null);
  const [webglOk] = useState(() => supportsWebGL());

  const cleanNodes = useMemo(
    () =>
      [...nodes]
        .filter((n) => n.value > 0)
        .sort((a, b) => b.value - a.value)
        .slice(0, 16),
    [nodes],
  );

  useEffect(() => {
    orbitRef.current.autoOrbit = autoOrbit;
  }, [autoOrbit]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !webglOk || cleanNodes.length === 0) return;

    const width = Math.max(300, container.clientWidth);
    const h = Math.max(200, height);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf6f7fc);
    scene.fog = new THREE.Fog(0xf6f7fc, 16, 36);

    const camera = new THREE.PerspectiveCamera(40, width / h, 0.1, 80);
    const lookTarget = new THREE.Vector3(0, 0.1, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, h);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    createStudioLighting(scene);

    // Central topic core crystal
    const coreGeo = new THREE.IcosahedronGeometry(0.95, 1);
    const coreMat = new THREE.MeshPhysicalMaterial({
      color: 0x5946ae,
      roughness: 0.18,
      metalness: 0.15,
      clearcoat: 0.9,
      emissive: new THREE.Color(0x5946ae),
      emissiveIntensity: 0.25,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    scene.add(core);

    const ringGeo = new THREE.TorusGeometry(3.8, 0.015, 8, 80);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xc5cde6,
      transparent: true,
      opacity: 0.7,
    });
    const orbitRing = new THREE.Mesh(ringGeo, ringMat);
    orbitRing.rotation.x = Math.PI / 2;
    scene.add(orbitRing);

    const maxVal = Math.max(1, ...cleanNodes.map((n) => n.value));
    const interactive: THREE.Mesh[] = [];
    const meta = new Map<THREE.Object3D, ResearchClusterNode>();
    const floaters: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];

    cleanNodes.forEach((node, idx) => {
      const share = node.value / maxVal;
      const angle = (idx / cleanNodes.length) * Math.PI * 2;
      const ringRadius = node.group === "community" ? 4.4 : 3.2;
      const x = Math.cos(angle) * ringRadius;
      const z = Math.sin(angle) * ringRadius;
      const y = ((idx % 3) - 1) * 0.95;

      const color = GROUP_COLORS[node.group ?? "community"] ?? 0x0f766e;
      const size = 0.28 + Math.pow(share, 0.6) * 0.52;
      const geo = new THREE.DodecahedronGeometry(size, 0);
      const mat = new THREE.MeshPhysicalMaterial({
        color,
        roughness: 0.22,
        metalness: 0.1,
        clearcoat: 0.8,
        emissive: new THREE.Color(color),
        emissiveIntensity: 0.15,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      scene.add(mesh);
      interactive.push(mesh);
      meta.set(mesh, node);
      floaters.push({ mesh, baseY: y, phase: idx * 0.85 });

      // Luminous filament linking node to center core
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(x * 0.5, y * 0.5 + 0.45, z * 0.5),
        new THREE.Vector3(x, y, z),
      );
      const lineGeo = new THREE.BufferGeometry().setFromPoints(
        curve.getPoints(18),
      );
      const lineMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.34,
      });
      scene.add(new THREE.Line(lineGeo, lineMat));
    });

    const orbit = orbitRef.current;
    const detachOrbit = attachPointerOrbit(renderer.domElement, orbit);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const pick = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(interactive, false)[0]?.object;
      return {
        node: hit ? meta.get(hit) : undefined,
        localX: e.clientX - rect.left,
        localY: e.clientY - rect.top,
      };
    };

    const onMove = (e: PointerEvent) => {
      if (orbit.dragging) {
        setHover(null);
        return;
      }
      const { node, localX, localY } = pick(e);
      if (node) {
        renderer.domElement.style.cursor = "pointer";
        setHover({ node, x: localX, y: localY });
      } else {
        renderer.domElement.style.cursor = "grab";
        setHover(null);
      }
    };

    const onLeave = () => setHover(null);
    const onClick = (e: PointerEvent) => {
      if (orbit.dragDistance > 6) return;
      const { node } = pick(e);
      if (node) onSelectRef.current?.(node);
    };

    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    renderer.domElement.addEventListener("pointerup", onClick);

    const ro = new ResizeObserver(() => {
      const w = Math.max(300, container.clientWidth);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    let rafId = 0;
    let last = performance.now();
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      applyOrbitToCamera(camera, orbit, lookTarget, dt);

      core.rotation.y += dt * 0.35;
      core.rotation.x += dt * 0.14;
      const t = now * 0.0018;
      floaters.forEach(({ mesh, baseY, phase }) => {
        mesh.position.y = baseY + Math.sin(t + phase) * 0.14;
        mesh.rotation.y += dt * 0.45;
      });
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      detachOrbit();
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      renderer.domElement.removeEventListener("pointerup", onClick);
      disposeScene(scene, renderer);
    };
  }, [cleanNodes, height, webglOk]);

  if (!webglOk || cleanNodes.length === 0) return null;

  return (
    <div className="relative overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[#f6f7fc] shadow-[var(--shadow-xs)]">
      <div ref={mountRef} style={{ height }} className="w-full select-none" />
      <div className="pointer-events-none absolute top-2.5 left-3 flex flex-wrap items-center gap-2 rounded-full border border-[var(--color-border)] bg-white/88 px-3 py-1 text-[11px] text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)] backdrop-blur-md">
        <span className="font-semibold text-[var(--color-ink)]">
          3D 讨论结构星云 · {centerLabel}
        </span>
        <span className="tabular-nums text-[var(--color-ink-muted)]">
          共 {totalCount.toLocaleString("zh-CN")} 条样本
        </span>
      </div>
      <div className="absolute top-2.5 right-3 flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-white/88 p-1 shadow-[var(--shadow-xs)] backdrop-blur-md">
        <button
          type="button"
          title={autoOrbit ? "暂停旋转" : "自动旋转"}
          onClick={() => setAutoOrbit((v) => !v)}
          className="cursor-pointer rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
        >
          {autoOrbit ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </button>
        <button
          type="button"
          title="重置视角"
          onClick={() => {
            orbitRef.current.targetTheta = 0.5;
            orbitRef.current.targetPhi = 1.05;
            orbitRef.current.targetRadius = 12.2;
          }}
          className="cursor-pointer rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
        >
          <RotateCcw className="size-3.5" />
        </button>
      </div>
      {hover ? (
        <div
          style={{
            left: Math.min(
              Math.max(12, hover.x + 12),
              (mountRef.current?.clientWidth ?? 420) - 180,
            ),
            top: Math.max(42, hover.y - 54),
          }}
          className="pointer-events-none absolute z-20 rounded-[var(--radius-tile)] border border-[var(--color-border-strong)] bg-white/95 px-2.5 py-2 text-[11.5px] shadow-[var(--shadow-float)] backdrop-blur-md tabular-nums"
        >
          <div className="font-semibold text-[var(--color-ink)]">
            {hover.node.label}
          </div>
          <div className="text-[var(--color-ink-secondary)]">
            {hover.node.value.toLocaleString("zh-CN")} 条（
            {totalCount > 0
              ? ((hover.node.value / totalCount) * 100).toFixed(1)
              : "0"}
            %）
          </div>
        </div>
      ) : null}
    </div>
  );
}
