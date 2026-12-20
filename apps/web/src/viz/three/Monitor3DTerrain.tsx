import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { CoverageGanttRow } from "../charts/CoverageGanttStrip";
import {
  applyOrbitToCamera,
  attachPointerOrbit,
  createOrbitState,
  createStudioLighting,
  disposeScene,
  supportsWebGL,
} from "./threeUtils";

interface Monitor3DTerrainProps {
  title: string;
  calendarDays: readonly string[];
  rows: readonly CoverageGanttRow[];
  onSelectCell?: (payload: { sourceId: string; label: string; day: string; count: number }) => void;
  height?: number;
}

interface CellHover {
  sourceId: string;
  label: string;
  day: string;
  posts: number;
  comments: number;
  x: number;
  y: number;
}

export function Monitor3DTerrain({
  title,
  calendarDays,
  rows,
  onSelectCell,
  height = 290,
}: Monitor3DTerrainProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const orbitRef = useRef(createOrbitState(0.55, 0.96, 15.8, false));
  const onSelectRef = useRef(onSelectCell);
  onSelectRef.current = onSelectCell;

  const [autoOrbit, setAutoOrbit] = useState(false);
  const [hover, setHover] = useState<CellHover | null>(null);
  const [webglOk] = useState(() => supportsWebGL());

  const compactRows = useMemo(() => rows.slice(0, 24), [rows]);
  const visibleDays = useMemo(() => calendarDays.slice(-24), [calendarDays]);

  useEffect(() => {
    orbitRef.current.autoOrbit = autoOrbit;
  }, [autoOrbit]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !webglOk || compactRows.length === 0 || visibleDays.length === 0) return;

    const width = Math.max(320, container.clientWidth);
    const h = Math.max(220, height);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf6f7fc);
    scene.fog = new THREE.Fog(0xf6f7fc, 22, 46);

    const camera = new THREE.PerspectiveCamera(38, width / h, 0.1, 100);
    const lookTarget = new THREE.Vector3(0, 0.9, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, h);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    createStudioLighting(scene);

    const cols = visibleDays.length;
    const rCount = compactRows.length;
    const spanX = 11.2;
    const spanZ = Math.min(8.8, Math.max(3.6, rCount * 0.42));
    const cellW = (spanX / Math.max(1, cols)) * 0.72;
    const cellD = (spanZ / Math.max(1, rCount)) * 0.72;

    // Architectural base plate
    const plateGeo = new THREE.BoxGeometry(spanX + 1.0, 0.14, spanZ + 1.0);
    const plateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.04,
    });
    const plate = new THREE.Mesh(plateGeo, plateMat);
    plate.position.y = -0.08;
    scene.add(plate);

    let maxCount = 1;
    const rowDayMap = compactRows.map((row) => {
      const m = new Map<string, { posts: number; comments: number }>();
      row.days.forEach((d) => {
        const key = d.day.slice(0, 10);
        const posts = (d.posts ?? 0) + (d.articles ?? 0);
        const comments = d.comments ?? 0;
        const total = posts + comments;
        if (total > maxCount) maxCount = total;
        m.set(key, { posts, comments });
      });
      return m;
    });

    const interactive: THREE.Mesh[] = [];
    const meta = new Map<
      THREE.Object3D,
      { sourceId: string; label: string; day: string; posts: number; comments: number }
    >();

    const lowColor = new THREE.Color(0x93c5fd);
    const midColor = new THREE.Color(0x5946ae);
    const highColor = new THREE.Color(0x0f766e);

    compactRows.forEach((row, rIdx) => {
      const z = -spanZ / 2 + ((rIdx + 0.5) / Math.max(1, rCount)) * spanZ;
      const dayLookup = rowDayMap[rIdx]!;

      visibleDays.forEach((day, cIdx) => {
        const x = -spanX / 2 + ((cIdx + 0.5) / Math.max(1, cols)) * spanX;
        const stat = dayLookup.get(day);
        const posts = stat?.posts ?? 0;
        const comments = stat?.comments ?? 0;
        const total = posts + comments;
        const ratio =
          total > 0 ? Math.log10(total + 1) / Math.log10(maxCount + 1) : 0;
        const barH = total > 0 ? 0.18 + Math.pow(ratio, 1.2) * 3.1 : 0.04;

        const color =
          total === 0
            ? new THREE.Color(0xe6eaf5)
            : ratio < 0.5
              ? lowColor.clone().lerp(midColor, ratio * 2)
              : midColor.clone().lerp(highColor, (ratio - 0.5) * 2);

        const geo = new THREE.BoxGeometry(cellW, barH, cellD);
        const mat = new THREE.MeshStandardMaterial({
          color,
          roughness: total > 0 ? 0.28 : 0.9,
          metalness: total > 0 ? 0.12 : 0,
          emissive: total > 0 ? color : new THREE.Color(0x000000),
          emissiveIntensity: total > 0 ? 0.08 + ratio * 0.22 : 0,
        });
        const bar = new THREE.Mesh(geo, mat);
        bar.position.set(x, barH / 2, z);
        scene.add(bar);
        interactive.push(bar);
        meta.set(bar, {
          sourceId: row.sourceId,
          label: row.label,
          day,
          posts,
          comments,
        });
      });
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
        info: hit ? meta.get(hit) : undefined,
        localX: e.clientX - rect.left,
        localY: e.clientY - rect.top,
      };
    };

    const onMove = (e: PointerEvent) => {
      if (orbit.dragging) {
        setHover(null);
        return;
      }
      const { info, localX, localY } = pick(e);
      if (info) {
        renderer.domElement.style.cursor = "pointer";
        setHover({ ...info, x: localX, y: localY });
      } else {
        renderer.domElement.style.cursor = "grab";
        setHover(null);
      }
    };

    const onLeave = () => setHover(null);
    const onClick = (e: PointerEvent) => {
      if (orbit.dragDistance > 6) return;
      const { info } = pick(e);
      if (info) {
        onSelectRef.current?.({
          sourceId: info.sourceId,
          label: info.label,
          day: info.day,
          count: info.posts + info.comments,
        });
      }
    };

    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    renderer.domElement.addEventListener("pointerup", onClick);

    const ro = new ResizeObserver(() => {
      const w = Math.max(320, container.clientWidth);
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
  }, [compactRows, visibleDays, height, webglOk]);

  if (!webglOk) return null;

  return (
    <div className="relative overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[#f6f7fc] shadow-[var(--shadow-xs)]">
      <div ref={mountRef} style={{ height }} className="w-full select-none" />
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2 rounded-full border border-[var(--color-border)] bg-white/88 px-3 py-1 text-[11px] text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)] backdrop-blur-md">
        <span className="font-semibold text-[var(--color-ink)]">{title}</span>
        <span className="text-[var(--color-ink-muted)]">
          X轴：日期 · Z轴：监测来源 · 高度：当日收录量
        </span>
      </div>
      <div className="absolute top-3 right-3 flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-white/88 p-1 shadow-[var(--shadow-xs)] backdrop-blur-md">
        <button
          type="button"
          title={autoOrbit ? "暂停旋转" : "自动旋转"}
          onClick={() => setAutoOrbit((v) => !v)}
          className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
        >
          {autoOrbit ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </button>
        <button
          type="button"
          title="重置视角"
          onClick={() => {
            orbitRef.current.targetTheta = 0.55;
            orbitRef.current.targetPhi = 0.96;
            orbitRef.current.targetRadius = 15.8;
          }}
          className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
        >
          <RotateCcw className="size-3.5" />
        </button>
      </div>
      {hover ? (
        <div
          style={{
            left: Math.min(
              Math.max(12, hover.x + 12),
              (mountRef.current?.clientWidth ?? 460) - 210,
            ),
            top: Math.max(44, hover.y - 62),
          }}
          className="pointer-events-none absolute z-20 w-[200px] rounded-[var(--radius-tile)] border border-[var(--color-border-strong)] bg-white/95 p-2.5 text-[11.5px] shadow-[var(--shadow-float)] backdrop-blur-md tabular-nums"
        >
          <div className="truncate font-semibold text-[var(--color-ink)]">
            {hover.label}
          </div>
          <div className="mt-0.5 font-mono text-[10.5px] text-[var(--color-ink-muted)]">
            {hover.day} UTC
          </div>
          <div className="mt-1 text-[var(--color-ink-secondary)]">
            {hover.posts + hover.comments > 0
              ? `主帖 ${hover.posts} · 评论 ${hover.comments}`
              : "当日暂无新增收录"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
