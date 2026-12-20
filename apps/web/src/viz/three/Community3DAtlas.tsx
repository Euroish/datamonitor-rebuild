import { Pause, Play, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  buildCommunityAtlasScene,
  type CommunityAtlasNode,
} from "./communityAtlasScene";
import {
  applyOrbitToCamera,
  attachPointerOrbit,
  createOrbitState,
  disposeScene,
  supportsWebGL,
} from "./threeUtils";

export type { CommunityAtlasNode };

interface Community3DAtlasProps {
  nodes: readonly CommunityAtlasNode[];
  focusedSubreddit: string;
  onFocusCommunity: (subreddit: string) => void;
  height?: number;
}

export function Community3DAtlas({
  nodes,
  focusedSubreddit,
  onFocusCommunity,
  height = 330,
}: Community3DAtlasProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const orbitRef = useRef(createOrbitState(0.62, 0.98, 16.2, true));
  const onFocusRef = useRef(onFocusCommunity);
  onFocusRef.current = onFocusCommunity;

  const [autoOrbit, setAutoOrbit] = useState(() => orbitRef.current.autoOrbit);
  const [hover, setHover] = useState<{ node: CommunityAtlasNode; x: number; y: number } | null>(null);
  const [webglOk] = useState(() => supportsWebGL());

  const topNodes = useMemo(
    () => [...nodes].sort((a, b) => b.totalVolume - a.totalVolume).slice(0, 30),
    [nodes],
  );

  useEffect(() => {
    orbitRef.current.autoOrbit = autoOrbit;
  }, [autoOrbit]);

  useEffect(() => {
    const el = mountRef.current;
    if (!el || !webglOk || topNodes.length === 0) return;

    const width = Math.max(320, el.clientWidth);
    const h = Math.max(240, height);
    const { scene, interactive, meta, pulseRings } = buildCommunityAtlasScene(
      topNodes,
      focusedSubreddit,
    );

    const camera = new THREE.PerspectiveCamera(40, width / h, 0.1, 100);
    const look = new THREE.Vector3(0, 1.35, 0);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    el.innerHTML = "";
    el.appendChild(renderer.domElement);

    const orbit = orbitRef.current;
    const detach = attachPointerOrbit(renderer.domElement, orbit);
    const ray = new THREE.Raycaster();
    const pt = new THREE.Vector2();
    let hov: THREE.Mesh | null = null;

    const pick = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pt.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pt, camera);
      const hit = ray.intersectObjects(interactive, false)[0]?.object as THREE.Mesh | undefined;
      return { hit, lx: e.clientX - rect.left, ly: e.clientY - rect.top };
    };

    const onMove = (e: PointerEvent) => {
      if (orbit.dragging) { setHover(null); return; }
      const { hit, lx, ly } = pick(e);
      if (hit && meta.has(hit)) {
        hov = hit;
        renderer.domElement.style.cursor = "pointer";
        setHover({ node: meta.get(hit)!, x: lx, y: ly });
      } else {
        hov = null;
        renderer.domElement.style.cursor = "grab";
        setHover(null);
      }
    };
    const onLeave = () => { hov = null; setHover(null); };
    const onUp = (e: PointerEvent) => {
      if (orbit.dragDistance > 6) return;
      const t = pick(e).hit;
      if (t && meta.has(t)) onFocusRef.current(meta.get(t)!.subreddit);
    };

    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    renderer.domElement.addEventListener("pointerup", onUp);

    const ro = new ResizeObserver(() => {
      const w = Math.max(320, el.clientWidth);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(el);

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      applyOrbitToCamera(camera, orbit, look, dt);
      pulseRings.forEach(({ mesh, phase }) => {
        const s = 1 + Math.sin(now * 0.002 + phase) * 0.09;
        mesh.scale.set(s, s, 1);
      });
      if (hov) hov.rotation.y += dt * 1.1;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      detach();
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      renderer.domElement.removeEventListener("pointerup", onUp);
      disposeScene(scene, renderer);
    };
  }, [topNodes, focusedSubreddit, height, webglOk]);

  if (!webglOk) {
    return (
      <div style={{ height }} className="flex flex-wrap items-end justify-center gap-2 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-5">
        {topNodes.slice(0, 14).map((n) => (
          <button key={n.subreddit} type="button" onClick={() => onFocusCommunity(n.subreddit)} className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${n.subreddit.toLowerCase() === focusedSubreddit.toLowerCase() ? "border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]" : "border-[var(--color-border)] bg-[var(--color-canvas)]"}`}>
            <div className="font-semibold">r/{n.subreddit}</div>
            <div className="text-[11px] text-[var(--color-ink-muted)] tabular-nums">{n.totalVolume.toLocaleString("zh-CN")} 条</div>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[#f6f7fc] shadow-[var(--shadow-xs)]">
      <div ref={mountRef} style={{ height }} className="w-full select-none" />
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2 rounded-full border border-[var(--color-border)] bg-white/90 px-3 py-1 text-[11px] text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)] backdrop-blur-md">
        <span className="font-semibold text-[var(--color-ink)]">3D 社区声量星图</span>
        <span className="text-[var(--color-ink-muted)]">柱高 = 主帖 + 评论总量</span>
        <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-[#0f766e]" />大幅升温</span>
        <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-[#2557d6]" />稳步增长</span>
        <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-[#5946ae]" />当前选中</span>
      </div>
      <div className="absolute top-3 right-3 flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-white/90 p-1 shadow-[var(--shadow-xs)] backdrop-blur-md">
        <button type="button" title={autoOrbit ? "暂停旋转" : "自动旋转"} onClick={() => setAutoOrbit((v) => !v)} className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]">{autoOrbit ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</button>
        <button type="button" title="拉近" onClick={() => { orbitRef.current.targetRadius = Math.max(9.5, orbitRef.current.targetRadius - 2.2); }} className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"><ZoomIn className="size-3.5" /></button>
        <button type="button" title="拉远" onClick={() => { orbitRef.current.targetRadius = Math.min(24, orbitRef.current.targetRadius + 2.2); }} className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"><ZoomOut className="size-3.5" /></button>
        <button type="button" title="重置视角" onClick={() => { orbitRef.current.targetTheta = 0.62; orbitRef.current.targetPhi = 0.98; orbitRef.current.targetRadius = 16.2; }} className="cursor-pointer rounded-full p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"><RotateCcw className="size-3.5" /></button>
      </div>
      <div className="pointer-events-none absolute bottom-2.5 left-3 rounded-full bg-white/85 px-2.5 py-0.5 text-[11px] text-[var(--color-ink-muted)] backdrop-blur-sm">
        拖拽自由旋转 · 点击 3D 社区柱体切换焦点与原文
      </div>
      {hover ? (
        <div style={{ left: Math.min(Math.max(12, hover.x + 14), (mountRef.current?.clientWidth ?? 480) - 240), top: Math.max(48, hover.y - 68) }} className="pointer-events-none absolute z-20 w-[228px] rounded-[var(--radius-tile)] border border-[var(--color-border-strong)] bg-white/95 p-2.5 text-[12px] shadow-[var(--shadow-float)] backdrop-blur-md tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <strong className="truncate text-[13px] font-semibold text-[var(--color-ink)]">r/{hover.node.subreddit}</strong>
            {hover.node.deltaPct != null ? <span className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold ${hover.node.deltaPct >= 0 ? "bg-[var(--color-positive-soft)] text-[var(--color-positive)]" : "bg-[var(--color-danger-soft)] text-[var(--color-danger)]"}`}>{hover.node.deltaPct >= 0 ? "+" : ""}{hover.node.deltaPct.toFixed(0)}%</span> : null}
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[var(--color-ink-secondary)]">
            <span>主帖 {hover.node.postCount.toLocaleString("zh-CN")}</span>
            <span>·</span>
            <span>评论 {hover.node.commentCount.toLocaleString("zh-CN")}</span>
          </div>
          {hover.node.headline ? <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--color-ink-muted)]">{hover.node.headline}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
