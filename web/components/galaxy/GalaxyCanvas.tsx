"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { AlertTriangle, MessageSquare } from "lucide-react";

import type { GalaxyStar } from "@/lib/types";

export interface ProjectedStarPoint {
  x: number;
  y: number;
  visible: boolean;
}

interface GalaxyCanvasProps {
  stars: GalaxyStar[];
  hasQuery: boolean;
  focusedStarId: string | null;
  hoveredStarId: string | null;
  resetSignal: number;
  reducedMotion: boolean;
  onHoverStar: (starId: string | null) => void;
  onSelectStar: (star: GalaxyStar) => void;
  onFallbackToChat: () => void;
  onProjectedCoords?: (coords: Record<string, ProjectedStarPoint>) => void;
}

function canUseWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const testCanvas = document.createElement("canvas");
    return Boolean(
      testCanvas.getContext("webgl2") ||
        testCanvas.getContext("webgl") ||
        testCanvas.getContext("experimental-webgl")
    );
  } catch {
    return false;
  }
}

export function GalaxyCanvas({
  stars,
  hasQuery,
  focusedStarId,
  hoveredStarId,
  resetSignal,
  reducedMotion,
  onHoverStar,
  onSelectStar,
  onFallbackToChat,
  onProjectedCoords,
}: GalaxyCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(() =>
    canUseWebGL() ? null : "WebGL 3D context is unavailable on this browser or device."
  );

  // Refs to avoid rebuilding the WebGL context on hover/selection changes.
  const hoveredRef = useRef<string | null>(hoveredStarId);
  const focusedRef = useRef<string | null>(focusedStarId);
  const hasQueryRef = useRef<boolean>(hasQuery);
  const reducedRef = useRef<boolean>(reducedMotion);
  const onHoverRef = useRef(onHoverStar);
  const onSelectRef = useRef(onSelectStar);
  const onProjectRef = useRef(onProjectedCoords);

  const targetPoint = useMemo(() => {
    if (!focusedStarId) return new THREE.Vector3(0, 0, 0);
    const match = stars.find((s) => s.star_id === focusedStarId);
    return match ? new THREE.Vector3(match.x, match.y, match.z) : new THREE.Vector3(0, 0, 0);
  }, [stars, focusedStarId]);

  const targetVecRef = useRef<THREE.Vector3>(targetPoint);

  useEffect(() => {
    hoveredRef.current = hoveredStarId;
    focusedRef.current = focusedStarId;
    hasQueryRef.current = hasQuery;
    reducedRef.current = reducedMotion;
    onHoverRef.current = onHoverStar;
    onSelectRef.current = onSelectStar;
    onProjectRef.current = onProjectedCoords;
    targetVecRef.current = targetPoint;
  }, [
    hoveredStarId,
    focusedStarId,
    hasQuery,
    reducedMotion,
    onHoverStar,
    onSelectStar,
    onProjectedCoords,
    targetPoint,
  ]);

  const orbitGoalRef = useRef<{ theta: number; phi: number; radius: number }>({
    theta: 0.6,
    phi: 1.15,
    radius: 26,
  });

  useEffect(() => {
    if (focusedStarId) {
      orbitGoalRef.current = {
        ...orbitGoalRef.current,
        radius: 13.5,
      };
    }
  }, [focusedStarId]);

  useEffect(() => {
    if (resetSignal > 0) {
      orbitGoalRef.current = { theta: 0.6, phi: 1.15, radius: 26 };
    }
  }, [resetSignal]);

  useEffect(() => {
    if (webglError) return;
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      queueMicrotask(() =>
        setWebglError("Unable to initialize 3D WebGL renderer.")
      );
      return;
    }

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 300);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 200);

    const starGroup = new THREE.Group();
    scene.add(starGroup);

    // Subtle background depth dust
    const dustGeom = new THREE.BufferGeometry();
    const dustPositions = new Float32Array(220 * 3);
    for (let i = 0; i < 220; i++) {
      dustPositions[i * 3] = Math.sin(i * 12.9898) * 38;
      dustPositions[i * 3 + 1] = Math.cos(i * 78.233) * 32;
      dustPositions[i * 3 + 2] = Math.sin(i * 41.17) * 38;
    }
    dustGeom.setAttribute("position", new THREE.BufferAttribute(dustPositions, 3));
    const dustMat = new THREE.PointsMaterial({
      size: 0.12,
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.3,
    });
    const dustPoints = new THREE.Points(dustGeom, dustMat);
    scene.add(dustPoints);

    const sphereGeom = new THREE.SphereGeometry(0.28, 16, 16);
    const meshes: THREE.Mesh[] = [];
    const starByUuid = new Map<string, GalaxyStar>();
    const meshMaterials: THREE.MeshBasicMaterial[] = [];

    for (const star of stars) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(star.color),
        transparent: true,
        opacity: 0.92,
      });
      const mesh = new THREE.Mesh(sphereGeom, mat);
      mesh.position.set(star.x, star.y, star.z);
      mesh.userData = { starId: star.star_id };
      starGroup.add(mesh);
      meshes.push(mesh);
      meshMaterials.push(mat);
      starByUuid.set(mesh.uuid, star);
    }

    // Highlight halo ring around active/hovered star
    const ringGeom = new THREE.RingGeometry(0.55, 0.72, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
    });
    const haloRing = new THREE.Mesh(ringGeom, ringMat);
    scene.add(haloRing);

    const lookAtCurrent = new THREE.Vector3(0, 0, 0);
    const orbitCurrent = { ...orbitGoalRef.current };
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    let isDragging = false;
    let dragDistance = 0;
    let lastPointer = { x: 0, y: 0 };
    let pinchDistance: number | null = null;
    let lastProjEmit = 0;

    const canvasEl = renderer.domElement;
    canvasEl.style.touchAction = "none";

    const updatePointerFromClient = (clientX: number, clientY: number) => {
      const rect = canvasEl.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
    };

    const pickStar = (clientX: number, clientY: number): GalaxyStar | null => {
      updatePointerFromClient(clientX, clientY);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(meshes, false);
      if (!hits.length) return null;
      return starByUuid.get(hits[0].object.uuid) ?? null;
    };

    const onPointerDown = (e: PointerEvent) => {
      isDragging = true;
      dragDistance = 0;
      lastPointer = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isDragging) {
        const dx = e.clientX - lastPointer.x;
        const dy = e.clientY - lastPointer.y;
        dragDistance += Math.hypot(dx, dy);
        lastPointer = { x: e.clientX, y: e.clientY };
        orbitGoalRef.current.theta -= dx * 0.007;
        orbitGoalRef.current.phi = Math.max(
          0.18,
          Math.min(Math.PI - 0.18, orbitGoalRef.current.phi - dy * 0.007)
        );
        return;
      }
      const hit = pickStar(e.clientX, e.clientY);
      canvasEl.style.cursor = hit ? "pointer" : "grab";
      const nextId = hit ? hit.star_id : null;
      if (nextId !== hoveredRef.current) {
        onHoverRef.current(nextId);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const wasClick = isDragging && dragDistance < 6;
      isDragging = false;
      if (wasClick) {
        const hit = pickStar(e.clientX, e.clientY);
        if (hit) {
          onSelectRef.current(hit);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitGoalRef.current.radius = Math.max(
        6,
        Math.min(55, orbitGoalRef.current.radius + e.deltaY * 0.025)
      );
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (pinchDistance !== null) {
          const delta = pinchDistance - dist;
          orbitGoalRef.current.radius = Math.max(
            6,
            Math.min(55, orbitGoalRef.current.radius + delta * 0.05)
          );
        }
        pinchDistance = dist;
      }
    };

    const onTouchEnd = () => {
      pinchDistance = null;
    };

    canvasEl.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    canvasEl.addEventListener("wheel", onWheel, { passive: false });
    canvasEl.addEventListener("touchmove", onTouchMove, { passive: true });
    canvasEl.addEventListener("touchend", onTouchEnd);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(container.clientWidth, 240);
      const h = Math.max(container.clientHeight, 240);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const clockStart = performance.now();
    const tmpProj = new THREE.Vector3();

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const lerpAlpha = reducedRef.current ? 1 : 0.12;
      const elapsed = (now - clockStart) * 0.001;

      if (!reducedRef.current && !isDragging && !focusedRef.current) {
        orbitGoalRef.current.theta += 0.0009;
      }

      orbitCurrent.theta += (orbitGoalRef.current.theta - orbitCurrent.theta) * lerpAlpha;
      orbitCurrent.phi += (orbitGoalRef.current.phi - orbitCurrent.phi) * lerpAlpha;
      orbitCurrent.radius += (orbitGoalRef.current.radius - orbitCurrent.radius) * lerpAlpha;
      lookAtCurrent.lerp(targetVecRef.current, lerpAlpha);

      camera.position.set(
        lookAtCurrent.x +
          orbitCurrent.radius * Math.sin(orbitCurrent.phi) * Math.cos(orbitCurrent.theta),
        lookAtCurrent.y + orbitCurrent.radius * Math.cos(orbitCurrent.phi),
        lookAtCurrent.z +
          orbitCurrent.radius * Math.sin(orbitCurrent.phi) * Math.sin(orbitCurrent.theta)
      );
      camera.lookAt(lookAtCurrent);

      const activeHover = hoveredRef.current;
      const activeFocus = focusedRef.current;
      const querying = hasQueryRef.current;
      let haloTarget: THREE.Mesh | null = null;

      for (let i = 0; i < meshes.length; i++) {
        const star = stars[i];
        const mesh = meshes[i];
        const mat = meshMaterials[i];
        const isHovered = star.star_id === activeHover;
        const isFocused = star.star_id === activeFocus;
        const pulse =
          !reducedRef.current && (isHovered || isFocused)
            ? 1 + 0.16 * Math.sin(elapsed * 6)
            : 1;

        let targetScale = 1;
        let targetOpacity = 0.88;
        if (querying) {
          targetScale = star.matched ? 1.55 : 0.72;
          targetOpacity = star.matched ? 1.0 : 0.16;
        }
        if (isFocused) {
          targetScale = Math.max(targetScale, 1.85);
          targetOpacity = 1.0;
          haloTarget = mesh;
        }
        if (isHovered) {
          targetScale = Math.max(targetScale, 2.05) * pulse;
          targetOpacity = 1.0;
          haloTarget = mesh;
        }

        mesh.scale.setScalar(targetScale);
        mat.opacity = targetOpacity;
      }

      if (haloTarget) {
        haloRing.position.copy(haloTarget.position);
        haloRing.lookAt(camera.position);
        ringMat.opacity = 0.85;
      } else {
        ringMat.opacity = 0;
      }

      renderer.render(scene, camera);

      if (onProjectRef.current && now - lastProjEmit > 45) {
        lastProjEmit = now;
        const rect = canvasEl.getBoundingClientRect();
        const coords: Record<string, ProjectedStarPoint> = {};
        for (let i = 0; i < meshes.length; i++) {
          const star = stars[i];
          tmpProj.copy(meshes[i].position).project(camera);
          const inFront = tmpProj.z >= -1 && tmpProj.z <= 1;
          coords[star.star_id] = {
            x: rect.left + ((tmpProj.x + 1) * 0.5) * rect.width,
            y: rect.top + ((-tmpProj.y + 1) * 0.5) * rect.height,
            visible: inFront,
          };
        }
        onProjectRef.current(coords);
      }
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("wheel", onWheel);
      canvasEl.removeEventListener("touchmove", onTouchMove);
      canvasEl.removeEventListener("touchend", onTouchEnd);
      sphereGeom.dispose();
      ringGeom.dispose();
      ringMat.dispose();
      dustGeom.dispose();
      dustMat.dispose();
      for (const m of meshMaterials) m.dispose();
      renderer.dispose();
    };
  }, [stars, webglError]);

  if (webglError) {
    return (
      <div
        role="status"
        data-testid="galaxy-webgl-fallback"
        className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center"
      >
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 max-w-md">
          <AlertTriangle
            className="mx-auto mb-2.5 h-6 w-6 text-amber-500"
            aria-hidden="true"
          />
          <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            3D WebGL view unavailable
          </h3>
          <p className="mt-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            {webglError} You can still browse results in the list or return to
            normal chat.
          </p>
          <button
            type="button"
            onClick={onFallbackToChat}
            className="accent-gradient mt-4 inline-flex min-h-[38px] items-center gap-2 rounded-xl px-4 text-xs font-semibold text-white transition hover:brightness-105"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to normal chat</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="galaxy-webgl-container"
      className="h-full w-full select-none"
      aria-label="3D Idea Galaxy visualization"
    />
  );
}
