"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { AlertTriangle, MessageSquare } from "lucide-react";

import type { GalaxyGroup, GalaxyStar } from "@/lib/types";

export interface ProjectedStarPoint {
  x: number;
  y: number;
  visible: boolean;
}

interface GalaxyCanvasProps {
  stars: GalaxyStar[];
  galaxies?: GalaxyGroup[];
  hasQuery: boolean;
  focusedStarId: string | null;
  focusedDocId?: string | null;
  hoveredStarId: string | null;
  resetSignal: number;
  reducedMotion: boolean;
  paused?: boolean;
  onHoverStar: (starId: string | null) => void;
  onSelectStar: (star: GalaxyStar) => void;
  onFallbackToChat: () => void;
  onProjectedCoords?: (coords: Record<string, ProjectedStarPoint>) => void;
  onProjectedGalaxies?: (coords: Record<string, ProjectedStarPoint>) => void;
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
  galaxies = [],
  hasQuery,
  focusedStarId,
  focusedDocId = null,
  hoveredStarId,
  resetSignal,
  reducedMotion,
  paused = false,
  onHoverStar,
  onSelectStar,
  onFallbackToChat,
  onProjectedCoords,
  onProjectedGalaxies,
}: GalaxyCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(() =>
    canUseWebGL() ? null : "WebGL 3D context is unavailable on this browser or device."
  );

  const hoveredRef = useRef<string | null>(hoveredStarId);
  const focusedRef = useRef<string | null>(focusedStarId);
  const focusedDocRef = useRef<string | null>(focusedDocId);
  const hasQueryRef = useRef<boolean>(hasQuery);
  const reducedRef = useRef<boolean>(reducedMotion);
  const pausedRef = useRef<boolean>(paused);
  const onHoverRef = useRef(onHoverStar);
  const onSelectRef = useRef(onSelectStar);
  const onProjectRef = useRef(onProjectedCoords);
  const onProjectGalaxiesRef = useRef(onProjectedGalaxies);
  const scheduleRenderRef = useRef<(() => void) | null>(null);

  const overviewRadius = useMemo(() => {
    if (galaxies.length <= 1) return 26;
    return Math.min(48, 22 + galaxies.length * 4);
  }, [galaxies.length]);

  const targetPoint = useMemo(() => {
    if (focusedStarId) {
      const match = stars.find((s) => s.star_id === focusedStarId);
      if (match) return new THREE.Vector3(match.x, match.y, match.z);
    }
    if (focusedDocId) {
      const galaxy = galaxies.find((g) => g.doc_id === focusedDocId);
      if (galaxy) {
        return new THREE.Vector3(galaxy.center_x, galaxy.center_y, galaxy.center_z);
      }
    }
    return new THREE.Vector3(0, 0, 0);
  }, [stars, galaxies, focusedStarId, focusedDocId]);

  const targetVecRef = useRef<THREE.Vector3>(targetPoint);

  const orbitGoalRef = useRef<{ theta: number; phi: number; radius: number }>({
    theta: 0.6,
    phi: 1.15,
    radius: overviewRadius,
  });

  useEffect(() => {
    hoveredRef.current = hoveredStarId;
    focusedRef.current = focusedStarId;
    focusedDocRef.current = focusedDocId;
    hasQueryRef.current = hasQuery;
    reducedRef.current = reducedMotion;
    pausedRef.current = paused;
    onHoverRef.current = onHoverStar;
    onSelectRef.current = onSelectStar;
    onProjectRef.current = onProjectedCoords;
    onProjectGalaxiesRef.current = onProjectedGalaxies;
    targetVecRef.current = targetPoint;
    if (!paused) {
      scheduleRenderRef.current?.();
    }
  }, [
    hoveredStarId,
    focusedStarId,
    focusedDocId,
    hasQuery,
    reducedMotion,
    paused,
    onHoverStar,
    onSelectStar,
    onProjectedCoords,
    onProjectedGalaxies,
    targetPoint,
  ]);

  useEffect(() => {
    if (focusedStarId) {
      orbitGoalRef.current = {
        ...orbitGoalRef.current,
        radius: 13.5,
      };
      scheduleRenderRef.current?.();
    } else if (focusedDocId) {
      const galaxy = galaxies.find((g) => g.doc_id === focusedDocId);
      if (galaxy) {
        orbitGoalRef.current = {
          ...orbitGoalRef.current,
          radius: Math.max(12, galaxy.radius * 2.35),
        };
        scheduleRenderRef.current?.();
      }
    }
  }, [focusedStarId, focusedDocId, galaxies]);

  useEffect(() => {
    if (resetSignal > 0) {
      orbitGoalRef.current = { theta: 0.6, phi: 1.15, radius: overviewRadius };
      scheduleRenderRef.current?.();
    }
  }, [resetSignal, overviewRadius]);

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
    // Cap pixel ratio at 1.5 for smooth compositing on Retina/high-DPI screens
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 200);
    const starGroup = new THREE.Group();
    scene.add(starGroup);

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

    // Build intra-document constellation filaments so each document reads as its own star cluster.
    const starsByDoc = new Map<string, GalaxyStar[]>();
    for (const star of stars) {
      const bucket = starsByDoc.get(star.doc_id);
      if (bucket) {
        bucket.push(star);
      } else {
        starsByDoc.set(star.doc_id, [star]);
      }
    }
    const filamentGeoms: THREE.BufferGeometry[] = [];
    const filamentMats: Array<{ docId: string; mat: THREE.LineBasicMaterial; hasMatched: boolean }> = [];
    starsByDoc.forEach((docStars, docId) => {
      if (docStars.length < 2) return;
      const positions: number[] = [];
      for (let i = 0; i < docStars.length; i++) {
        const a = docStars[i];
        let bestIdx = i === 0 ? 1 : 0;
        let bestDist = Infinity;
        for (let j = 0; j < docStars.length; j++) {
          if (i === j) continue;
          const b = docStars[j];
          const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        const b = docStars[bestIdx];
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
      const lGeom = new THREE.BufferGeometry();
      lGeom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const lMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(docStars[0].color),
        transparent: true,
        opacity: 0.16,
      });
      const lines = new THREE.LineSegments(lGeom, lMat);
      starGroup.add(lines);
      filamentGeoms.push(lGeom);
      filamentMats.push({
        docId,
        mat: lMat,
        hasMatched: docStars.some((s) => s.matched),
      });
    });

    // Subtle orbital boundary ring per document galaxy
    const orbitRingGeoms: THREE.RingGeometry[] = [];
    const orbitRingEntries: Array<{
      docId: string;
      center: THREE.Vector3;
      mat: THREE.MeshBasicMaterial;
      hasMatched: boolean;
    }> = [];
    for (let gi = 0; gi < galaxies.length; gi++) {
      const g = galaxies[gi];
      const rOuter = Math.max(2.5, g.radius * 1.04);
      const rInner = Math.max(2.2, rOuter - 0.12);
      const oGeom = new THREE.RingGeometry(rInner, rOuter, 48);
      const docStars = starsByDoc.get(g.doc_id) ?? [];
      const oMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(g.color),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: galaxies.length > 1 ? 0.2 : 0.1,
      });
      const oMesh = new THREE.Mesh(oGeom, oMat);
      oMesh.position.set(g.center_x, g.center_y, g.center_z);
      oMesh.rotation.x = Math.PI / 2 - 0.28;
      oMesh.rotation.z = gi * 0.45;
      starGroup.add(oMesh);
      orbitRingGeoms.push(oGeom);
      orbitRingEntries.push({
        docId: g.doc_id,
        center: new THREE.Vector3(g.center_x, g.center_y, g.center_z),
        mat: oMat,
        hasMatched: docStars.some((s) => s.matched),
      });
    }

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
    let rafId = 0;
    const tmpProj = new THREE.Vector3();

    const canvasEl = renderer.domElement;
    canvasEl.style.touchAction = "none";

    const isHiddenOrPaused = () => pausedRef.current || document.hidden;

    const scheduleRender = () => {
      if (isHiddenOrPaused() || rafId !== 0) return;
      rafId = window.requestAnimationFrame(renderFrame);
    };
    scheduleRenderRef.current = scheduleRender;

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
      if (isHiddenOrPaused()) return;
      isDragging = true;
      dragDistance = 0;
      lastPointer = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isHiddenOrPaused()) return;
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
        scheduleRender();
        return;
      }
      const hit = pickStar(e.clientX, e.clientY);
      canvasEl.style.cursor = hit ? "pointer" : "grab";
      const nextId = hit ? hit.star_id : null;
      if (nextId !== hoveredRef.current) {
        onHoverRef.current(nextId);
        scheduleRender();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const wasClick = isDragging && dragDistance < 6;
      isDragging = false;
      if (wasClick && !isHiddenOrPaused()) {
        const hit = pickStar(e.clientX, e.clientY);
        if (hit) {
          onSelectRef.current(hit);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (isHiddenOrPaused()) return;
      e.preventDefault();
      orbitGoalRef.current.radius = Math.max(
        6,
        Math.min(55, orbitGoalRef.current.radius + e.deltaY * 0.025)
      );
      scheduleRender();
    };

    const onTouchMove = (e: TouchEvent) => {
      if (isHiddenOrPaused()) return;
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
          scheduleRender();
        }
        pinchDistance = dist;
      }
    };

    const onTouchEnd = () => {
      pinchDistance = null;
    };

    const onVisibilityChange = () => {
      if (document.hidden && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!isHiddenOrPaused()) {
        scheduleRender();
      }
    };

    canvasEl.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    canvasEl.addEventListener("wheel", onWheel, { passive: false });
    canvasEl.addEventListener("touchmove", onTouchMove, { passive: true });
    canvasEl.addEventListener("touchend", onTouchEnd);
    document.addEventListener("visibilitychange", onVisibilityChange);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(container.clientWidth, 240);
      const h = Math.max(container.clientHeight, 240);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      scheduleRender();
    });
    resizeObserver.observe(container);

    function renderFrame() {
      rafId = 0;
      if (isHiddenOrPaused()) return;

      const lerpAlpha = reducedRef.current ? 1 : 0.16;
      const dTheta = orbitGoalRef.current.theta - orbitCurrent.theta;
      const dPhi = orbitGoalRef.current.phi - orbitCurrent.phi;
      const dRad = orbitGoalRef.current.radius - orbitCurrent.radius;
      const distTarget = lookAtCurrent.distanceTo(targetVecRef.current);

      orbitCurrent.theta += dTheta * lerpAlpha;
      orbitCurrent.phi += dPhi * lerpAlpha;
      orbitCurrent.radius += dRad * lerpAlpha;
      if (distTarget > 0.002 && lerpAlpha < 1) {
        lookAtCurrent.lerp(targetVecRef.current, lerpAlpha);
      } else {
        lookAtCurrent.copy(targetVecRef.current);
      }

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
      const activeDocFocus = focusedDocRef.current;
      const querying = hasQueryRef.current;
      let haloTarget: THREE.Mesh | null = null;

      for (let i = 0; i < meshes.length; i++) {
        const star = stars[i];
        const mesh = meshes[i];
        const mat = meshMaterials[i];
        const isHovered = star.star_id === activeHover;
        const isFocused = star.star_id === activeFocus;
        const inFocusedDoc = activeDocFocus ? star.doc_id === activeDocFocus : true;

        let targetScale = 1;
        let targetOpacity = inFocusedDoc ? 0.9 : 0.28;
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
          targetScale = Math.max(targetScale, 2.05);
          targetOpacity = 1.0;
          haloTarget = mesh;
        }

        mesh.scale.setScalar(targetScale);
        mat.opacity = targetOpacity;
      }

      for (const f of filamentMats) {
        const isDocFocused = activeDocFocus ? f.docId === activeDocFocus : false;
        f.mat.opacity = querying
          ? f.hasMatched
            ? 0.28
            : 0.05
          : activeDocFocus
            ? isDocFocused
              ? 0.24
              : 0.05
            : 0.16;
      }

      for (const ring of orbitRingEntries) {
        const isDocFocused = activeDocFocus ? ring.docId === activeDocFocus : false;
        ring.mat.opacity = querying
          ? ring.hasMatched
            ? 0.34
            : 0.06
          : isDocFocused
            ? 0.45
            : activeDocFocus
              ? 0.08
              : galaxies.length > 1
                ? 0.2
                : 0.1;
      }

      if (haloTarget) {
        haloRing.position.copy(haloTarget.position);
        haloRing.lookAt(camera.position);
        ringMat.opacity = 0.85;
      } else {
        ringMat.opacity = 0;
      }

      renderer.render(scene, camera);

      const stillMoving =
        !reducedRef.current &&
        (Math.abs(dTheta) > 0.0015 ||
          Math.abs(dPhi) > 0.0015 ||
          Math.abs(dRad) > 0.015 ||
          distTarget > 0.015);

      if (onProjectRef.current || onProjectGalaxiesRef.current) {
        const rect = canvasEl.getBoundingClientRect();
        if (onProjectRef.current) {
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
        if (onProjectGalaxiesRef.current && orbitRingEntries.length > 0) {
          const gCoords: Record<string, ProjectedStarPoint> = {};
          for (const entry of orbitRingEntries) {
            tmpProj.copy(entry.center).project(camera);
            const inFront = tmpProj.z >= -1 && tmpProj.z <= 1;
            gCoords[entry.docId] = {
              x: ((tmpProj.x + 1) * 0.5) * rect.width,
              y: ((-tmpProj.y + 1) * 0.5) * rect.height,
              visible: inFront,
            };
          }
          onProjectGalaxiesRef.current(gCoords);
        }
      }

      if (stillMoving) {
        scheduleRender();
      }
    }

    // Initial render
    scheduleRender();

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      scheduleRenderRef.current = null;
      resizeObserver.disconnect();
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("wheel", onWheel);
      canvasEl.removeEventListener("touchmove", onTouchMove);
      canvasEl.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      sphereGeom.dispose();
      ringGeom.dispose();
      ringMat.dispose();
      dustGeom.dispose();
      dustMat.dispose();
      for (const fg of filamentGeoms) fg.dispose();
      for (const fm of filamentMats) fm.mat.dispose();
      for (const og of orbitRingGeoms) og.dispose();
      for (const oe of orbitRingEntries) oe.mat.dispose();
      for (const m of meshMaterials) m.dispose();
      renderer.dispose();
    };
  }, [stars, galaxies, webglError]);

  if (webglError) {
    return (
      <div
        role="status"
        data-testid="galaxy-webgl-fallback"
        className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center"
      >
        <div className="max-w-md rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5">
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
