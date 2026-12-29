"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { AlertTriangle, ExternalLink, FileText } from "lucide-react";

import { getCleanHeadingPath } from "@/lib/citationLabel";
import type { GalaxyStar } from "@/lib/types";

export interface ProjectedStarPoint {
  x: number;
  y: number;
  visible: boolean;
}

interface GalaxyCanvasProps {
  stars: GalaxyStar[];
  hasQuery: boolean;
  /** Chunk IDs that actually supported the answer (sorted or mapped by retrieval rank). */
  litRankByChunkId?: Record<string, number>;
  focusedStarId: string | null;
  hoveredStarId: string | null;
  resetSignal: number;
  reducedMotion: boolean;
  paused?: boolean;
  onHoverStar: (starId: string | null) => void;
  onSelectStar: (star: GalaxyStar) => void;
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

/** Deterministic PRNG so decorative background galaxy is reproducible without jitter. */
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function createSoftGlowTexture(
  innerColor: string,
  midColor: string,
  size = 128
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, innerColor);
  grad.addColorStop(0.28, midColor);
  grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

const DECORATIVE_STAR_COLORS = [
  new THREE.Color("#8fb5ff"),
  new THREE.Color("#cbd9ff"),
  new THREE.Color("#f5f3ff"),
  new THREE.Color("#ffe9cf"),
  new THREE.Color("#ffd09b"),
];

export function GalaxyCanvas({
  stars,
  hasQuery,
  litRankByChunkId = {},
  focusedStarId,
  hoveredStarId,
  resetSignal,
  reducedMotion,
  paused = false,
  onHoverStar,
  onSelectStar,
  onProjectedCoords,
}: GalaxyCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(() =>
    canUseWebGL() ? null : "WebGL 3D context is unavailable on this browser or device."
  );

  const hoveredRef = useRef<string | null>(hoveredStarId);
  const focusedRef = useRef<string | null>(focusedStarId);
  const hasQueryRef = useRef<boolean>(hasQuery);
  const litRankRef = useRef<Record<string, number>>(litRankByChunkId);
  const reducedRef = useRef<boolean>(reducedMotion);
  const pausedRef = useRef<boolean>(paused);
  const onHoverRef = useRef(onHoverStar);
  const onSelectRef = useRef(onSelectStar);
  const onProjectRef = useRef(onProjectedCoords);
  const scheduleRenderRef = useRef<(() => void) | null>(null);

  const targetPoint = useMemo(() => {
    if (!focusedStarId) return new THREE.Vector3(0, 0, 0);
    const match = stars.find((s) => s.star_id === focusedStarId);
    return match ? new THREE.Vector3(match.x, match.y, match.z) : new THREE.Vector3(0, 0, 0);
  }, [stars, focusedStarId]);

  const targetVecRef = useRef<THREE.Vector3>(targetPoint);

  const orbitGoalRef = useRef<{ theta: number; phi: number; radius: number }>({
    theta: 0.65,
    phi: 1.12,
    radius: 25,
  });

  useEffect(() => {
    hoveredRef.current = hoveredStarId;
    focusedRef.current = focusedStarId;
    hasQueryRef.current = hasQuery;
    litRankRef.current = litRankByChunkId;
    reducedRef.current = reducedMotion;
    pausedRef.current = paused;
    onHoverRef.current = onHoverStar;
    onSelectRef.current = onSelectStar;
    onProjectRef.current = onProjectedCoords;
    targetVecRef.current = targetPoint;
    if (!paused) {
      scheduleRenderRef.current?.();
    }
  }, [
    hoveredStarId,
    focusedStarId,
    hasQuery,
    litRankByChunkId,
    reducedMotion,
    paused,
    onHoverStar,
    onSelectStar,
    onProjectedCoords,
    targetPoint,
  ]);

  useEffect(() => {
    if (focusedStarId) {
      orbitGoalRef.current = {
        ...orbitGoalRef.current,
        radius: 12.5,
      };
      scheduleRenderRef.current?.();
    }
  }, [focusedStarId]);

  useEffect(() => {
    if (resetSignal > 0) {
      orbitGoalRef.current = { theta: 0.65, phi: 1.12, radius: 25 };
      scheduleRenderRef.current?.();
    }
  }, [resetSignal]);

  useEffect(() => {
    if (webglError) return;
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "default",
      });
    } catch {
      queueMicrotask(() =>
        setWebglError("Unable to initialize 3D WebGL renderer.")
      );
      return;
    }

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 300);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 240);

    // 1. Decorative deep-space background layer (NOT clickable, strictly dimmer than data stars)
    const decorGroup = new THREE.Group();
    scene.add(decorGroup);

    const textures: THREE.CanvasTexture[] = [];
    const disposables: Array<{ dispose: () => void }> = [];

    const coreTex = createSoftGlowTexture(
      "rgba(255, 240, 212, 0.9)",
      "rgba(126, 162, 224, 0.25)",
      256
    );
    if (coreTex) {
      textures.push(coreTex);
      const coreMat = new THREE.SpriteMaterial({
        map: coreTex,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      disposables.push(coreMat);
      const coreSprite = new THREE.Sprite(coreMat);
      coreSprite.scale.set(18, 13, 1);
      decorGroup.add(coreSprite);
    }

    const nebulaSpecs = [
      { pos: [-7.5, -1.2, -5.0], scale: [19, 13], inner: "rgba(96, 132, 215, 0.36)", opacity: 0.1 },
      { pos: [8.0, 1.4, -4.5], scale: [17, 12], inner: "rgba(155, 118, 198, 0.3)", opacity: 0.085 },
      { pos: [2.5, -2.0, 7.5], scale: [16, 11], inner: "rgba(74, 155, 175, 0.28)", opacity: 0.08 },
      { pos: [-4.0, 2.2, 6.0], scale: [14, 10], inner: "rgba(218, 168, 122, 0.24)", opacity: 0.065 },
    ];
    for (const spec of nebulaSpecs) {
      const nebTex = createSoftGlowTexture(spec.inner, "rgba(22, 34, 62, 0.08)", 192);
      if (nebTex) {
        textures.push(nebTex);
        const nebMat = new THREE.SpriteMaterial({
          map: nebTex,
          transparent: true,
          opacity: spec.opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        disposables.push(nebMat);
        const sprite = new THREE.Sprite(nebMat);
        sprite.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
        sprite.scale.set(spec.scale[0], spec.scale[1], 1);
        decorGroup.add(sprite);
      }
    }

    // Faint 2-arm logarithmic spiral of non-clickable decorative background stars
    const rng = mulberry32(42019);
    const decorCount = 1350;
    const decorPos = new Float32Array(decorCount * 3);
    const decorCol = new Float32Array(decorCount * 3);
    for (let i = 0; i < decorCount; i++) {
      const inSpiral = i < 1050;
      let px: number;
      let py: number;
      let pz: number;
      if (inSpiral) {
        const arm = i % 2;
        const r = 1.4 + Math.pow(rng(), 0.85) * 26.0;
        const spinAngle = r * 0.34 + arm * Math.PI;
        const scatter = (rng() - 0.5) * (0.65 + r * 0.12);
        px = Math.cos(spinAngle + scatter) * r;
        pz = Math.sin(spinAngle + scatter) * r;
        py = (rng() - 0.5) * (2.6 * Math.exp(-r / 18.0) + 0.55);
      } else {
        // Subtle distant outer field stars
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        const r = 24 + rng() * 34;
        px = r * Math.sin(phi) * Math.cos(theta);
        py = r * Math.cos(phi) * 0.65;
        pz = r * Math.sin(phi) * Math.sin(theta);
      }
      decorPos[i * 3] = px;
      decorPos[i * 3 + 1] = py;
      decorPos[i * 3 + 2] = pz;

      const c = DECORATIVE_STAR_COLORS[Math.floor(rng() * DECORATIVE_STAR_COLORS.length)];
      const dimScale = inSpiral ? 0.34 + rng() * 0.28 : 0.24 + rng() * 0.22;
      decorCol[i * 3] = c.r * dimScale;
      decorCol[i * 3 + 1] = c.g * dimScale;
      decorCol[i * 3 + 2] = c.b * dimScale;
    }

    const decorGeom = new THREE.BufferGeometry();
    decorGeom.setAttribute("position", new THREE.BufferAttribute(decorPos, 3));
    decorGeom.setAttribute("color", new THREE.BufferAttribute(decorCol, 3));
    disposables.push(decorGeom);

    const decorStarTex = createSoftGlowTexture(
      "rgba(255, 255, 255, 0.9)",
      "rgba(200, 220, 255, 0.25)",
      64
    );
    if (decorStarTex) textures.push(decorStarTex);

    const decorMat = new THREE.PointsMaterial({
      size: 0.24,
      map: decorStarTex ?? undefined,
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      sizeAttenuation: true,
      blending: THREE.AdditiveBlending,
    });
    disposables.push(decorMat);
    const decorPoints = new THREE.Points(decorGeom, decorMat);
    decorGroup.add(decorPoints);

    // 2. Data stars (1 star per chunk at exact PCA embedding coordinates — zero movement)
    const starCount = stars.length;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    const starSizes = new Float32Array(starCount);
    const starAlphas = new Float32Array(starCount);
    const starVectors: THREE.Vector3[] = [];

    for (let i = 0; i < starCount; i++) {
      const star = stars[i];
      starPositions[i * 3] = star.x;
      starPositions[i * 3 + 1] = star.y;
      starPositions[i * 3 + 2] = star.z;
      starVectors.push(new THREE.Vector3(star.x, star.y, star.z));

      const c = new THREE.Color(star.color || "#fff4ea");
      starColors[i * 3] = c.r;
      starColors[i * 3 + 1] = c.g;
      starColors[i * 3 + 2] = c.b;

      starSizes[i] = 1.0;
      starAlphas[i] = 0.88;
    }

    const dataGeom = new THREE.BufferGeometry();
    dataGeom.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const colorAttr = new THREE.BufferAttribute(starColors, 3);
    const sizeAttr = new THREE.BufferAttribute(starSizes, 1);
    const alphaAttr = new THREE.BufferAttribute(starAlphas, 1);
    dataGeom.setAttribute("aColor", colorAttr);
    dataGeom.setAttribute("aSize", sizeAttr);
    dataGeom.setAttribute("aAlpha", alphaAttr);
    disposables.push(dataGeom);

    const dataStarTex = createSoftGlowTexture(
      "rgba(255, 255, 255, 1.0)",
      "rgba(255, 255, 255, 0.36)",
      128
    );
    if (dataStarTex) textures.push(dataStarTex);

    const dataMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPixelRatio: { value: dpr },
        uMap: { value: dataStarTex },
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (340.0 / max(-mvPosition.z, 1.5)), 5.0, 68.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha;
          if (alpha < 0.01) discard;
          vec3 coreBoost = mix(vColor, vec3(1.0), tex.a * 0.45);
          gl_FragColor = vec4(coreBoost, alpha);
        }
      `,
    });
    disposables.push(dataMat);

    const dataPoints = new THREE.Points(dataGeom, dataMat);
    scene.add(dataPoints);

    // Focus/hover reticle ring around selected chunk star
    const ringGeom = new THREE.RingGeometry(0.46, 0.58, 36);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    disposables.push(ringGeom, ringMat);
    const haloRing = new THREE.Mesh(ringGeom, ringMat);
    scene.add(haloRing);

    const lookAtCurrent = new THREE.Vector3(0, 0, 0);
    const orbitCurrent = { ...orbitGoalRef.current };
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const tmpProj = new THREE.Vector3();

    let isDragging = false;
    let dragDistance = 0;
    let lastPointer = { x: 0, y: 0 };
    let pinchDistance: number | null = null;
    let rafId = 0;

    const canvasEl = renderer.domElement;
    canvasEl.style.touchAction = "none";

    const isHiddenOrPaused = () => pausedRef.current || document.hidden;

    const scheduleRender = () => {
      if (isHiddenOrPaused() || rafId !== 0) return;
      rafId = window.requestAnimationFrame(renderFrame);
    };
    scheduleRenderRef.current = scheduleRender;

    const pickDataStar = (clientX: number, clientY: number): GalaxyStar | null => {
      if (starVectors.length === 0) return null;
      const rect = canvasEl.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      let bestIdx = -1;
      let bestScore = Infinity;
      for (let i = 0; i < starVectors.length; i++) {
        const pos = starVectors[i];
        const distToCam = Math.max(1.5, camera.position.distanceTo(pos));
        const threshold = Math.max(0.38, distToCam * 0.028);
        const sqDist = raycaster.ray.distanceSqToPoint(pos);
        if (sqDist <= threshold * threshold && sqDist < bestScore) {
          bestScore = sqDist;
          bestIdx = i;
        }
      }
      return bestIdx >= 0 ? stars[bestIdx] : null;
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
      const hit = pickDataStar(e.clientX, e.clientY);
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
        const hit = pickDataStar(e.clientX, e.clientY);
        if (hit) {
          onSelectRef.current(hit);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (isHiddenOrPaused()) return;
      e.preventDefault();
      orbitGoalRef.current.radius = Math.max(
        5,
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
            5,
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
      const querying = hasQueryRef.current;
      const litMap = litRankRef.current;
      const hasAnyLit = Object.keys(litMap).length > 0;

      let haloIdx = -1;
      for (let i = 0; i < starCount; i++) {
        const star = stars[i];
        const rank = litMap[star.chunk_id];
        const isLit = typeof rank === "number";
        const isHovered = star.star_id === activeHover;
        const isFocused = star.star_id === activeFocus;

        let targetSize = 1.15;
        let targetAlpha = 0.86;
        if (querying) {
          if (!hasAnyLit) {
            // Nothing matched -> highlight nothing, calm dimmed galaxy
            targetSize = 0.92;
            targetAlpha = 0.45;
          } else if (isLit) {
            // Exact chunks used for the answer, scaled by retrieval rank (#1 brightest)
            targetSize = Math.max(1.35, 2.35 - (rank - 1) * 0.15);
            targetAlpha = 1.0;
          } else {
            targetSize = 0.62;
            targetAlpha = 0.16;
          }
        }
        if (isFocused) {
          targetSize = Math.max(targetSize, 2.25);
          targetAlpha = 1.0;
          haloIdx = i;
        }
        if (isHovered) {
          targetSize = Math.max(targetSize, 2.45);
          targetAlpha = 1.0;
          haloIdx = i;
        }

        starSizes[i] = targetSize;
        starAlphas[i] = targetAlpha;
      }
      sizeAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;

      if (haloIdx >= 0) {
        haloRing.position.copy(starVectors[haloIdx]);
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

      if (onProjectRef.current) {
        const rect = canvasEl.getBoundingClientRect();
        const coords: Record<string, ProjectedStarPoint> = {};
        for (let i = 0; i < starVectors.length; i++) {
          tmpProj.copy(starVectors[i]).project(camera);
          const inFront = tmpProj.z >= -1 && tmpProj.z <= 1;
          coords[stars[i].star_id] = {
            x: rect.left + ((tmpProj.x + 1) * 0.5) * rect.width,
            y: rect.top + ((-tmpProj.y + 1) * 0.5) * rect.height,
            visible: inFront,
          };
        }
        onProjectRef.current(coords);
      }

      if (stillMoving) {
        scheduleRender();
      }
    }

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
      for (const tex of textures) tex.dispose();
      for (const item of disposables) item.dispose();
      renderer.dispose();
    };
  }, [stars, webglError]);

  if (webglError) {
    return (
      <div
        role="status"
        data-testid="galaxy-webgl-fallback"
        className="flex h-full flex-col overflow-y-auto p-6"
        style={{ color: "var(--text-primary)" }}
      >
        <div className="mx-auto mb-4 w-full max-w-2xl rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-left">
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-500"
              aria-hidden="true"
            />
            <div>
              <h3 className="text-sm font-semibold">
                3D WebGL view unavailable — showing text index
              </h3>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {webglError} Every chunk star remains browsable and clickable below.
              </p>
            </div>
          </div>
        </div>

        <ul className="mx-auto w-full max-w-2xl space-y-2">
          {stars.map((star) => {
            const rank = litRankByChunkId[star.chunk_id];
            const isLit = typeof rank === "number";
            const cleanHeading = getCleanHeadingPath(
              star.heading_path,
              star.page_number
            );
            return (
              <li
                key={star.star_id}
                className="rounded-2xl border p-3.5 text-xs transition"
                style={{
                  backgroundColor: "var(--bg-surface-solid)",
                  borderColor: isLit ? "var(--accent)" : "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    <FileText
                      className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span className="truncate">{star.filename}</span>
                    <span style={{ color: "var(--text-tertiary)" }}>
                      ·{" "}
                      {typeof star.page_number === "number"
                        ? `Page ${star.page_number}`
                        : "page unavailable"}
                      {cleanHeading ? ` · ${cleanHeading}` : ""}
                    </span>
                  </span>
                  {isLit && (
                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      Match #{rank}
                    </span>
                  )}
                </div>
                <p
                  className="mt-1.5 line-clamp-3 leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {star.text}
                </p>
                <button
                  type="button"
                  onClick={() => onSelectStar(star)}
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  <span>Open source</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="galaxy-webgl-container"
      className="h-full w-full select-none"
      style={{
        background:
          "radial-gradient(ellipse at 50% 45%, #0c1428 0%, #050811 58%, #020308 100%)",
      }}
      aria-label="3D Idea Galaxy visualization"
    />
  );
}
