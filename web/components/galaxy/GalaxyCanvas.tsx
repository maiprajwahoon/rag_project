"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { AlertTriangle, ExternalLink, FileText } from "lucide-react";

import { getCleanHeadingPath } from "@/lib/citationLabel";
import {
  computePlanetOrbit,
  computeSolarSystemAnchors,
  pickPlanetTexture,
  SUN_TEXTURE_URL,
} from "@/lib/planetTextures";
import type { GalaxyGroup, GalaxyStar } from "@/lib/types";

export interface ProjectedLabelPoint {
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  visible: boolean;
  kind: "sun" | "match";
}

export interface ReplayHighlightState {
  /** Candidate planets glowing in cool cyan during early replay steps. */
  candidateChunkIds: string[];
  /** Rejected candidate planets fading down once filtered out. */
  mutedChunkIds: string[];
  /** Final kept/cited planets glowing brightly in warm gold. */
  litChunkIds: string[];
  /** Planet to focus during the current replay stage, if any. */
  focusChunkId: string | null;
  /** Optional zoom distance override during replay (wide on candidates, closer on final sources). */
  cameraRadius?: number;
}

interface GalaxyCanvasProps {
  stars: GalaxyStar[];
  galaxies?: GalaxyGroup[];
  hasQuery: boolean;
  /** Chunk IDs that supported the answer, keyed by retrieval rank (1 = best match). */
  litRankByChunkId?: Record<string, number>;
  focusedStarId: string | null;
  focusedDocId?: string | null;
  hoveredStarId: string | null;
  resetSignal: number;
  reducedMotion: boolean;
  paused?: boolean;
  replayState?: ReplayHighlightState | null;
  onHoverStar: (starId: string | null) => void;
  onSelectStar: (star: GalaxyStar) => void;
  onSelectSun?: (docId: string) => void;
  onClearSelection?: () => void;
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

/** Deterministic PRNG so the 3D spiral galaxy layout never flickers on remount. */
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function createRadialGlowTexture(
  stops: Array<[number, string]>,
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
  for (const [offset, color] of stops) {
    grad.addColorStop(offset, color);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const EMPTY_GALAXIES: GalaxyGroup[] = [];
const EMPTY_LIT_RANK: Record<string, number> = {};

export function GalaxyCanvas({
  stars,
  galaxies = EMPTY_GALAXIES,
  hasQuery,
  litRankByChunkId = EMPTY_LIT_RANK,
  focusedStarId,
  focusedDocId = null,
  hoveredStarId,
  resetSignal,
  reducedMotion,
  paused = false,
  replayState = null,
  onHoverStar,
  onSelectStar,
  onSelectSun,
  onClearSelection,
}: GalaxyCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(() =>
    canUseWebGL() ? null : "WebGL 3D context is unavailable on this browser or device."
  );
  const [projectedLabels, setProjectedLabels] = useState<ProjectedLabelPoint[]>([]);

  const hoveredRef = useRef<string | null>(hoveredStarId);
  const focusedStarRef = useRef<string | null>(focusedStarId);
  const focusedDocRef = useRef<string | null>(focusedDocId);
  const hasQueryRef = useRef<boolean>(hasQuery);
  const litRankRef = useRef<Record<string, number>>(litRankByChunkId);
  const reducedRef = useRef<boolean>(reducedMotion);
  const pausedRef = useRef<boolean>(paused);
  const replayRef = useRef<ReplayHighlightState | null>(replayState);
  const onHoverRef = useRef(onHoverStar);
  const onSelectRef = useRef(onSelectStar);
  const onSelectSunRef = useRef(onSelectSun);
  const onClearSelectionRef = useRef(onClearSelection);
  const resumeLoopRef = useRef<(() => void) | null>(null);

  const orbitGoalRef = useRef<{ theta: number; phi: number; radius: number }>({
    theta: 0.55,
    phi: 1.05,
    radius: 36,
  });

  // Group documents into solar system descriptors cleanly from `galaxies` or `stars` fallback
  const docGroups = useMemo(() => {
    if (galaxies.length > 0) {
      return galaxies.map((g) => ({
        doc_id: g.doc_id,
        filename: g.filename,
        chunk_count: g.chunk_count,
      }));
    }
    const byDoc = new Map<string, { filename: string; count: number }>();
    for (const s of stars) {
      const prev = byDoc.get(s.doc_id);
      if (prev) {
        prev.count += 1;
      } else {
        byDoc.set(s.doc_id, { filename: s.filename, count: 1 });
      }
    }
    return Array.from(byDoc.entries()).map(([doc_id, info]) => ({
      doc_id,
      filename: info.filename,
      chunk_count: info.count,
    }));
  }, [galaxies, stars]);

  const solarAnchors = useMemo(
    () => computeSolarSystemAnchors(docGroups),
    [docGroups]
  );

  useEffect(() => {
    hoveredRef.current = hoveredStarId;
    focusedStarRef.current = focusedStarId;
    focusedDocRef.current = focusedDocId;
    hasQueryRef.current = hasQuery;
    litRankRef.current = litRankByChunkId;
    reducedRef.current = reducedMotion;
    pausedRef.current = paused;
    replayRef.current = replayState;
    onHoverRef.current = onHoverStar;
    onSelectRef.current = onSelectStar;
    onSelectSunRef.current = onSelectSun;
    onClearSelectionRef.current = onClearSelection;
  }, [
    hoveredStarId,
    focusedStarId,
    focusedDocId,
    hasQuery,
    litRankByChunkId,
    reducedMotion,
    paused,
    replayState,
    onHoverStar,
    onSelectStar,
    onSelectSun,
    onClearSelection,
  ]);

  useEffect(() => {
    if (!paused && typeof document !== "undefined" && !document.hidden) {
      resumeLoopRef.current?.();
    }
  }, [paused]);

  // Camera zoom presets on target change, replay stage, or reset
  useEffect(() => {
    if (replayState) {
      orbitGoalRef.current.radius = replayState.cameraRadius ?? (replayState.focusChunkId ? 7.2 : 24);
      orbitGoalRef.current.phi = replayState.focusChunkId ? 1.15 : 1.02;
      return;
    }
    if (focusedStarId) {
      orbitGoalRef.current.radius = 5.4;
      orbitGoalRef.current.phi = 1.18;
    } else if (focusedDocId) {
      orbitGoalRef.current.radius = 12.5;
      orbitGoalRef.current.phi = 1.04;
    }
  }, [focusedStarId, focusedDocId, replayState]);

  useEffect(() => {
    if (resetSignal > 0) {
      orbitGoalRef.current = { theta: 0.55, phi: 1.05, radius: 36 };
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
        powerPreference: "high-performance",
      });
    } catch {
      queueMicrotask(() =>
        setWebglError("Unable to initialize 3D WebGL renderer.")
      );
      return;
    }

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 320);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96;
    renderer.setClearColor(0x0b0c0e, 1);

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0c0e);
    scene.fog = new THREE.FogExp2(0x0b0c0e, 0.0045);

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 260);

    // Subtle bloom only on bright sun/highlights
    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    composer.addPass(renderPass);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.14,
      0.18,
      0.88
    );
    composer.addPass(bloomPass);
    const outputPass = new OutputPass();
    composer.addPass(outputPass);

    // Quiet fill light so unlit sides of planets stay legible without haze
    const ambientLight = new THREE.AmbientLight(0x8b8f98, 0.65);
    scene.add(ambientLight);
    const galacticCoreLight = new THREE.PointLight(0xedeef0, 5, 55, 1.4);
    galacticCoreLight.position.set(0, 0, 0);
    scene.add(galacticCoreLight);

    const disposables: Array<{ dispose: () => void }> = [];
    const textures: THREE.Texture[] = [];

    // 1. Quiet dark night-sky starfield (color comes only from planets/suns)
    const galaxyGroup = new THREE.Group();
    scene.add(galaxyGroup);

    const rng = mulberry32(84729);
    const starParticleCount = 1200;
    const gPos = new Float32Array(starParticleCount * 3);
    const gCol = new Float32Array(starParticleCount * 3);

    const coreStar = new THREE.Color("#edeef0");
    const armInner = new THREE.Color("#b4b8c0");
    const armMid = new THREE.Color("#8b8f98");
    const armOuter = new THREE.Color("#565a62");
    const tmpCol = new THREE.Color();

    const armCount = 4;
    for (let i = 0; i < starParticleCount; i++) {
      let x: number;
      let y: number;
      let z: number;

      if (i < 220) {
        const u = Math.pow(rng(), 1.6) * 5.8;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = u * Math.sin(phi) * Math.cos(theta);
        z = u * Math.sin(phi) * Math.sin(theta);
        y = u * Math.cos(phi) * 0.48;
        const fade = 1 - u / 7.5;
        tmpCol.copy(coreStar).multiplyScalar(0.35 + 0.3 * fade);
      } else if (i < 1020) {
        const armIdx = i % armCount;
        const t = Math.pow(rng(), 0.78);
        const radius = 2.8 + t * 34.0;
        const branchAngle = (armIdx / armCount) * Math.PI * 2;
        const spin = Math.log(radius * 0.45 + 1.0) * 2.55;
        const armSpread = (rng() - 0.5) * (0.28 + t * 0.42);
        const angle = branchAngle + spin + armSpread;

        const radJitter = (rng() - 0.5) * (1.1 + t * 2.2);
        x = Math.cos(angle) * (radius + radJitter);
        z = Math.sin(angle) * (radius + radJitter);
        const diskHeight = (1.6 * Math.exp(-radius / 11.0) + 0.34) * (rng() - 0.5) * 2.0;
        y = diskHeight + Math.sin(angle * 2.0) * (t * 0.55);

        const mixT = Math.min(1, radius / 32);
        if (mixT < 0.25) {
          tmpCol.copy(coreStar).lerp(armInner, mixT * 4);
        } else if (mixT < 0.65) {
          tmpCol.copy(armInner).lerp(armMid, (mixT - 0.25) / 0.4);
        } else {
          tmpCol.copy(armMid).lerp(armOuter, (mixT - 0.65) / 0.35);
        }
        tmpCol.multiplyScalar(0.28 + rng() * 0.36);
      } else {
        const r = 28 + rng() * 46;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = r * Math.sin(phi) * Math.cos(theta);
        y = r * Math.cos(phi) * 0.6;
        z = r * Math.sin(phi) * Math.sin(theta);
        tmpCol.copy(armOuter).multiplyScalar(0.24 + rng() * 0.22);
      }

      gPos[i * 3] = x;
      gPos[i * 3 + 1] = y;
      gPos[i * 3 + 2] = z;
      gCol[i * 3] = tmpCol.r;
      gCol[i * 3 + 1] = tmpCol.g;
      gCol[i * 3 + 2] = tmpCol.b;
    }

    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute("position", new THREE.BufferAttribute(gPos, 3));
    starGeom.setAttribute("color", new THREE.BufferAttribute(gCol, 3));
    disposables.push(starGeom);

    const starSpriteTex = createRadialGlowTexture(
      [
        [0, "rgba(237,238,240,0.9)"],
        [0.32, "rgba(237,238,240,0.28)"],
        [1, "rgba(0,0,0,0)"],
      ],
      64
    );
    if (starSpriteTex) textures.push(starSpriteTex);

    const starMat = new THREE.PointsMaterial({
      size: 0.24,
      map: starSpriteTex ?? undefined,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    disposables.push(starMat);
    galaxyGroup.add(new THREE.Points(starGeom, starMat));

    // 2. DOCUMENT SOLAR SYSTEMS (Glowing Sun per Document + Orbiting Textured Planets per Chunk)
    const loader = new THREE.TextureLoader();
    const texCache = new Map<string, THREE.Texture>();
    const loadTex = (url: string): THREE.Texture => {
      const existing = texCache.get(url);
      if (existing) return existing;
      const tex = loader.load(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      texCache.set(url, tex);
      textures.push(tex);
      return tex;
    };

    const sharedSphereGeom = new THREE.SphereGeometry(1, 28, 20);
    disposables.push(sharedSphereGeom);

    const sunMap = solarAnchors.length > 0 ? loadTex(SUN_TEXTURE_URL) : null;
    const sunHaloTex = createRadialGlowTexture(
      [
        [0, "rgba(255,245,210,1)"],
        [0.25, "rgba(255,175,70,0.68)"],
        [0.65, "rgba(255,115,35,0.14)"],
        [1, "rgba(0,0,0,0)"],
      ],
      128
    );
    if (sunHaloTex) textures.push(sunHaloTex);

    const planetHaloTex = createRadialGlowTexture(
      [
        [0, "rgba(255,255,255,0.95)"],
        [0.35, "rgba(255,210,115,0.5)"],
        [1, "rgba(0,0,0,0)"],
      ],
      96
    );
    if (planetHaloTex) textures.push(planetHaloTex);

    interface SunRuntime {
      docId: string;
      filename: string;
      chunkCount: number;
      mesh: THREE.Mesh;
      group: THREE.Group;
      radius: number;
    }

    interface PlanetRuntime {
      star: GalaxyStar;
      pivot: THREE.Group;
      mesh: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      haloSprite: THREE.Sprite;
      haloMat: THREE.SpriteMaterial;
      orbitSpeed: number;
      spinSpeed: number;
      radius: number;
    }

    const sunRuntimes: SunRuntime[] = [];
    const sunByDocId = new Map<string, SunRuntime>();
    const planetRuntimes: PlanetRuntime[] = [];
    const planetByStarId = new Map<string, PlanetRuntime>();
    const interactiveMeshes: THREE.Object3D[] = [];

    // Group chunks strictly per document so every document owns its orbiting chunks
    const starsByDoc = new Map<string, GalaxyStar[]>();
    for (const s of stars) {
      const list = starsByDoc.get(s.doc_id);
      if (list) list.push(s);
      else starsByDoc.set(s.doc_id, [s]);
    }

    for (const anchor of solarAnchors) {
      const sysGroup = new THREE.Group();
      sysGroup.position.set(anchor.x, anchor.y, anchor.z);
      scene.add(sysGroup);

      const sunMat = new THREE.MeshStandardMaterial({
        map: sunMap ?? undefined,
        emissiveMap: sunMap ?? undefined,
        emissive: new THREE.Color("#f5d090"),
        emissiveIntensity: 0.48,
        roughness: 0.55,
        metalness: 0.0,
      });
      disposables.push(sunMat);

      const sunMesh = new THREE.Mesh(sharedSphereGeom, sunMat);
      sunMesh.scale.setScalar(anchor.sunRadius);
      sunMesh.userData = { kind: "sun", docId: anchor.docId };
      sysGroup.add(sunMesh);
      interactiveMeshes.push(sunMesh);

      if (sunHaloTex) {
        const sunCoronaMat = new THREE.SpriteMaterial({
          map: sunHaloTex,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        disposables.push(sunCoronaMat);
        const corona = new THREE.Sprite(sunCoronaMat);
        corona.scale.setScalar(anchor.sunRadius * 2.4);
        sysGroup.add(corona);
      }

      const sunLight = new THREE.PointLight(0xf2dfd0, 18, 26, 1.4);
      sysGroup.add(sunLight);

      const docStars = (starsByDoc.get(anchor.docId) ?? []).slice(0, 80);
      const sunEntry: SunRuntime = {
        docId: anchor.docId,
        filename: anchor.filename,
        chunkCount: docStars.length,
        mesh: sunMesh,
        group: sysGroup,
        radius: anchor.sunRadius,
      };
      sunRuntimes.push(sunEntry);
      sunByDocId.set(anchor.docId, sunEntry);

      docStars.forEach((chunkStar, idxInDoc) => {
        const orbit = computePlanetOrbit(idxInDoc, docStars.length, anchor.sunRadius);
        const texSpec = pickPlanetTexture(idxInDoc, chunkStar.chunk_id);
        const planetTex = loadTex(texSpec.url);

        // Orbit ellipse ring tilted smoothly around the document's Sun
        const orbitTiltGroup = new THREE.Group();
        orbitTiltGroup.rotation.x = orbit.inclination;
        orbitTiltGroup.rotation.z = ((idxInDoc % 3) - 1) * 0.04;
        sysGroup.add(orbitTiltGroup);

        const ringSegments = 56;
        const ringPts: THREE.Vector3[] = [];
        for (let seg = 0; seg < ringSegments; seg++) {
          const theta = (seg / ringSegments) * Math.PI * 2;
          ringPts.push(
            new THREE.Vector3(
              Math.cos(theta) * orbit.orbitRadius,
              0,
              Math.sin(theta) * orbit.orbitRadius
            )
          );
        }
        const orbitGeom = new THREE.BufferGeometry().setFromPoints(ringPts);
        const orbitLineMat = new THREE.LineBasicMaterial({
          color: 0x94a3b8,
          transparent: true,
          opacity: 0.16,
        });
        disposables.push(orbitGeom, orbitLineMat);
        orbitTiltGroup.add(new THREE.LineLoop(orbitGeom, orbitLineMat));

        // Pivot rotates cleanly for Keplerian orbital motion
        const pivot = new THREE.Group();
        pivot.rotation.y = orbit.initialAngle;
        orbitTiltGroup.add(pivot);

        const planetMat = new THREE.MeshStandardMaterial({
          map: planetTex,
          roughness: 0.72,
          metalness: 0.06,
          emissive: new THREE.Color("#000000"),
          emissiveIntensity: 0.0,
        });
        disposables.push(planetMat);

        const planetMesh = new THREE.Mesh(sharedSphereGeom, planetMat);
        planetMesh.position.set(orbit.orbitRadius, 0, 0);
        planetMesh.scale.setScalar(orbit.planetRadius);
        planetMesh.userData = { kind: "planet", star: chunkStar };
        pivot.add(planetMesh);
        interactiveMeshes.push(planetMesh);

        if (texSpec.hasRing && texSpec.ringInner && texSpec.ringOuter) {
          const pRingGeom = new THREE.RingGeometry(
            texSpec.ringInner,
            texSpec.ringOuter,
            36
          );
          const pRingMat = new THREE.MeshBasicMaterial({
            color: texSpec.ringColor || "#dfd0b4",
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.55,
          });
          disposables.push(pRingGeom, pRingMat);
          const pRing = new THREE.Mesh(pRingGeom, pRingMat);
          pRing.rotation.x = Math.PI * 0.42;
          planetMesh.add(pRing);
        }

        const haloMat = new THREE.SpriteMaterial({
          map: planetHaloTex ?? undefined,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        disposables.push(haloMat);
        const haloSprite = new THREE.Sprite(haloMat);
        haloSprite.scale.setScalar(3.6);
        planetMesh.add(haloSprite);

        const pEntry: PlanetRuntime = {
          star: chunkStar,
          pivot,
          mesh: planetMesh,
          mat: planetMat,
          haloSprite,
          haloMat,
          orbitSpeed: orbit.orbitSpeed,
          spinSpeed: orbit.spinSpeed,
          radius: orbit.planetRadius,
        };
        planetRuntimes.push(pEntry);
        planetByStarId.set(chunkStar.star_id, pEntry);
      });
    }

    // Selection reticle ring around hovered/focused planet
    const reticleGeom = new THREE.RingGeometry(1.42, 1.58, 36);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    disposables.push(reticleGeom, reticleMat);
    const reticleMesh = new THREE.Mesh(reticleGeom, reticleMat);
    scene.add(reticleMesh);

    const lookAtCurrent = new THREE.Vector3(0, 0, 0);
    const lookAtTarget = new THREE.Vector3(0, 0, 0);
    const tmpWorldPos = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();
    const orbitCurrent = { ...orbitGoalRef.current };
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    let isDragging = false;
    let dragDistance = 0;
    let lastPointer = { x: 0, y: 0 };
    let pinchDistance: number | null = null;
    let rafId = 0;
    let lastFrameTime = performance.now();
    let labelFrameCounter = 0;

    const canvasEl = renderer.domElement;
    canvasEl.style.touchAction = "none";

    const isHiddenOrPaused = () => pausedRef.current || document.hidden;

    const pickInteractiveObject = (
      clientX: number,
      clientY: number
    ): { kind: "planet"; star: GalaxyStar } | { kind: "sun"; docId: string } | null => {
      if (interactiveMeshes.length === 0) return null;
      const rect = canvasEl.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(interactiveMeshes, false);
      if (hits.length === 0) return null;
      const data = hits[0].object.userData as {
        kind?: string;
        star?: GalaxyStar;
        docId?: string;
      };
      if (data.kind === "planet" && data.star) {
        return { kind: "planet", star: data.star };
      }
      if (data.kind === "sun" && data.docId) {
        return { kind: "sun", docId: data.docId };
      }
      return null;
    };

    let hoverRafPending = false;
    let pendingHoverPos = { x: 0, y: 0 };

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
        orbitGoalRef.current.theta -= dx * 0.0065;
        orbitGoalRef.current.phi = Math.max(
          0.16,
          Math.min(Math.PI - 0.16, orbitGoalRef.current.phi - dy * 0.0065)
        );
        return;
      }
      pendingHoverPos = { x: e.clientX, y: e.clientY };
      if (!hoverRafPending) {
        hoverRafPending = true;
        window.requestAnimationFrame(() => {
          hoverRafPending = false;
          if (isHiddenOrPaused() || isDragging) return;
          const hit = pickInteractiveObject(pendingHoverPos.x, pendingHoverPos.y);
          canvasEl.style.cursor = hit ? "pointer" : "grab";
          const nextHoverId = hit?.kind === "planet" ? hit.star.star_id : null;
          if (nextHoverId !== hoveredRef.current) {
            onHoverRef.current(nextHoverId);
          }
        });
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isDragging) return;
      isDragging = false;
      if (dragDistance < 6 && !isHiddenOrPaused()) {
        const hit = pickInteractiveObject(e.clientX, e.clientY);
        if (hit?.kind === "planet") {
          onSelectRef.current(hit.star);
        } else if (hit?.kind === "sun") {
          onSelectSunRef.current?.(hit.docId);
        } else {
          onClearSelectionRef.current?.();
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (isHiddenOrPaused()) return;
      orbitGoalRef.current.radius = Math.max(
        2.8,
        Math.min(72, orbitGoalRef.current.radius + e.deltaY * 0.025)
      );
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
            2.8,
            Math.min(72, orbitGoalRef.current.radius + delta * 0.06)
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
      composer.setSize(w, h);
      bloomPass.setSize(w, h);
    });
    resizeObserver.observe(container);

    const syncLookAtAndVisuals = (dt: number) => {
      if (!reducedRef.current) {
        // Gentle, slow orbital and galactic motion
        galaxyGroup.rotation.y += dt * 0.007;
        for (const s of sunRuntimes) {
          s.mesh.rotation.y += dt * 0.045;
        }
        for (const p of planetRuntimes) {
          p.pivot.rotation.y += dt * p.orbitSpeed * 0.35;
          p.mesh.rotation.y += dt * p.spinSpeed * 0.35;
        }
      }

      // Highlight ONLY chunks used in the answer, OR animate replay step overrides
      const litMap = litRankRef.current;
      const litCount = Object.keys(litMap).length;
      const queryActive = hasQueryRef.current;
      const hovId = hoveredRef.current;
      const activeReplay = replayRef.current;
      const focStarId = activeReplay?.focusChunkId ?? focusedStarRef.current;

      const replayCandSet = activeReplay ? new Set(activeReplay.candidateChunkIds) : null;
      const replayLitSet = activeReplay ? new Set(activeReplay.litChunkIds) : null;
      const replayMutedSet = activeReplay ? new Set(activeReplay.mutedChunkIds) : null;

      for (const p of planetRuntimes) {
        const rank = litMap[p.star.chunk_id];
        const isLit = typeof rank === "number";
        const isFocus = p.star.star_id === focStarId;
        const isHover = p.star.star_id === hovId;

        if (activeReplay && replayCandSet && replayLitSet && replayMutedSet) {
          if (replayLitSet.has(p.star.chunk_id)) {
            p.mat.emissive.setHex(0xffffff);
            p.mat.emissiveIntensity = 0.08;
            p.haloMat.color.setHex(0xedeef0);
            p.haloMat.opacity = 0.34;
            p.mesh.scale.setScalar(p.radius * 1.24);
          } else if (replayCandSet.has(p.star.chunk_id)) {
            p.mat.emissive.setHex(0x8b8f98);
            p.mat.emissiveIntensity = 0.1;
            p.haloMat.color.setHex(0xedeef0);
            p.haloMat.opacity = 0.22;
            p.mesh.scale.setScalar(p.radius * 1.12);
          } else if (replayMutedSet.has(p.star.chunk_id)) {
            p.mat.emissive.setHex(0x000000);
            p.mat.emissiveIntensity = 0.0;
            p.haloMat.opacity = 0.0;
            p.mesh.scale.setScalar(p.radius * 0.72);
          } else {
            p.mat.emissive.setHex(0x000000);
            p.mat.emissiveIntensity = 0.0;
            p.haloMat.opacity = 0.0;
            p.mesh.scale.setScalar(p.radius * 0.82);
          }
          continue;
        }

        if (queryActive && litCount > 0) {
          if (isLit) {
            p.mat.emissive.setHex(0xedeef0);
            p.mat.emissiveIntensity = rank === 1 ? 0.07 : 0.04;
            p.haloMat.color.setHex(0xedeef0);
            p.haloMat.opacity = rank === 1 ? 0.32 : 0.18;
            p.mesh.scale.setScalar(p.radius * (rank === 1 ? 1.22 : 1.1));
          } else {
            p.mat.emissive.setHex(0x000000);
            p.mat.emissiveIntensity = 0.0;
            p.haloMat.opacity = isHover || isFocus ? 0.2 : 0.0;
            p.mesh.scale.setScalar(p.radius * (isHover || isFocus ? 1.08 : 0.84));
          }
        } else {
          p.mat.emissive.setHex(isFocus || isHover ? 0xedeef0 : 0x0b0c0e);
          p.mat.emissiveIntensity = isFocus || isHover ? 0.08 : 0.02;
          p.haloMat.color.setHex(0xedeef0);
          p.haloMat.opacity = isFocus || isHover ? 0.22 : 0.0;
          p.mesh.scale.setScalar(p.radius * (isFocus || isHover ? 1.12 : 1.0));
        }
      }

      // Resolve camera lookAt target (flies smoothly to focused orbiting planet, or solar system sun, or galactic core)
      const activePlanet = focStarId ? planetByStarId.get(focStarId) : undefined;
      const activeSun = focusedDocRef.current
        ? sunByDocId.get(focusedDocRef.current)
        : undefined;

      if (activePlanet) {
        activePlanet.mesh.getWorldPosition(lookAtTarget);
      } else if (activeSun) {
        lookAtTarget.copy(activeSun.group.position);
      } else {
        lookAtTarget.set(0, 0, 0);
      }

      const reticleTarget =
        (hovId ? planetByStarId.get(hovId) : undefined) ?? activePlanet;
      if (reticleTarget) {
        reticleTarget.mesh.getWorldPosition(tmpWorldPos);
        reticleMesh.position.copy(tmpWorldPos);
        reticleMesh.scale.setScalar(reticleTarget.radius * 1.35);
        reticleMesh.lookAt(camera.position);
        reticleMat.opacity = 0.85;
      } else {
        reticleMat.opacity = 0;
      }
    };

    const updateProjectedLabels = () => {
      if (labelFrameCounter % 2 !== 0) return;
      const w = canvasEl.clientWidth || 1;
      const h = canvasEl.clientHeight || 1;
      const next: ProjectedLabelPoint[] = [];
      const litMap = litRankRef.current;

      const clampX = (px: number, pad: number) =>
        Math.max(pad, Math.min(w - pad, px));
      const clampY = (py: number) => Math.max(40, Math.min(h - 14, py));

      for (const s of sunRuntimes) {
        tmpProj.copy(s.group.position);
        tmpProj.y += s.radius + 0.8;
        tmpProj.project(camera);
        if (
          tmpProj.z > 0 &&
          tmpProj.z < 1 &&
          Math.abs(tmpProj.x) <= 1.0 &&
          Math.abs(tmpProj.y) <= 1.0
        ) {
          next.push({
            id: `sun-${s.docId}`,
            label: s.filename,
            sublabel: `${s.chunkCount} planet${s.chunkCount === 1 ? "" : "s"}`,
            x: clampX((tmpProj.x * 0.5 + 0.5) * w, Math.min(104, w * 0.32)),
            y: clampY((-tmpProj.y * 0.5 + 0.5) * h),
            visible: true,
            kind: "sun",
          });
        }
      }

      for (const p of planetRuntimes) {
        const rank = litMap[p.star.chunk_id];
        if (typeof rank !== "number") continue;
        p.mesh.getWorldPosition(tmpWorldPos);
        tmpWorldPos.y += p.radius + 0.55;
        tmpWorldPos.project(camera);
        if (tmpWorldPos.z > 0 && tmpWorldPos.z < 1) {
          next.push({
            id: `match-${p.star.star_id}`,
            label: `#${rank}`,
            x: clampX((tmpWorldPos.x * 0.5 + 0.5) * w, 32),
            y: clampY((-tmpWorldPos.y * 0.5 + 0.5) * h),
            visible: true,
            kind: "match",
          });
        }
      }

      setProjectedLabels(next);
    };

    const tick = (now: number) => {
      if (isHiddenOrPaused()) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;
      labelFrameCounter += 1;

      syncLookAtAndVisuals(dt);

      // Smooth camera glide rather than a sudden jump
      const glideAlpha = reducedRef.current ? 1 : 1 - Math.exp(-dt * 2.2);
      orbitCurrent.theta += (orbitGoalRef.current.theta - orbitCurrent.theta) * glideAlpha;
      orbitCurrent.phi += (orbitGoalRef.current.phi - orbitCurrent.phi) * glideAlpha;
      orbitCurrent.radius += (orbitGoalRef.current.radius - orbitCurrent.radius) * glideAlpha;
      lookAtCurrent.lerp(lookAtTarget, glideAlpha);

      const sinPhi = Math.sin(orbitCurrent.phi);
      camera.position.set(
        lookAtCurrent.x + orbitCurrent.radius * sinPhi * Math.sin(orbitCurrent.theta),
        lookAtCurrent.y + orbitCurrent.radius * Math.cos(orbitCurrent.phi),
        lookAtCurrent.z + orbitCurrent.radius * sinPhi * Math.cos(orbitCurrent.theta)
      );
      camera.lookAt(lookAtCurrent);

      composer.render();
      updateProjectedLabels();

      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (isHiddenOrPaused() || rafId !== 0) return;
      lastFrameTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (document.hidden && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!isHiddenOrPaused()) {
        startLoop();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Render initial frame immediately (or start continuous loop)
    resumeLoopRef.current = startLoop;
    syncLookAtAndVisuals(0);
    composer.render();
    updateProjectedLabels();
    startLoop();

    return () => {
      resumeLoopRef.current = null;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      resizeObserver.disconnect();
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("wheel", onWheel);
      canvasEl.removeEventListener("touchmove", onTouchMove);
      canvasEl.removeEventListener("touchend", onTouchEnd);
      for (const tex of textures) tex.dispose();
      for (const d of disposables) d.dispose();
      composer.dispose();
      renderer.dispose();
    };
  }, [stars, solarAnchors, webglError]);

  if (webglError) {
    return (
      <div
        data-testid="galaxy-webgl-fallback"
        className="flex h-full flex-col gap-4 overflow-y-auto p-6"
        style={{
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="ed-card flex items-start gap-2 p-4 text-[13px]"
          style={{ color: "var(--text-primary)" }}
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <div>
            <p className="font-medium text-[15px]">3D view unavailable — showing sources</p>
            <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
              {webglError}
            </p>
          </div>
        </div>
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {stars.map((star) => {
            const cleanHeading = getCleanHeadingPath(star.heading_path, star.page_number);
            const rank = litRankByChunkId[star.chunk_id];
            const replayLit = replayState?.litChunkIds.includes(star.chunk_id);
            const replayCand = replayState?.candidateChunkIds.includes(star.chunk_id);
            const replayMuted = replayState?.mutedChunkIds.includes(star.chunk_id);
            const isMatched = typeof rank === "number" || Boolean(replayLit);
            return (
              <li
                key={star.star_id}
                className="ed-row flex flex-col justify-between p-4 text-[13px]"
                style={{
                  borderColor:
                    replayLit || isMatched || replayCand
                      ? "var(--text-primary)"
                      : "var(--border-hairline)",
                  opacity: replayMuted && !replayLit && !replayCand ? 0.45 : 1,
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium" style={{ color: "var(--text-primary)" }}>
                      <FileText
                        className="h-4 w-4"
                        strokeWidth={1.75}
                        style={{ color: "var(--text-secondary)" }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{star.filename}</span>
                    </span>
                    <span className="font-mono shrink-0 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                      {typeof star.page_number === "number"
                        ? `Page ${star.page_number}`
                        : "page unavailable"}
                    </span>
                  </div>
                  {cleanHeading && (
                    <p className="mt-1 truncate text-[13px]" style={{ color: "var(--text-primary)" }}>
                      {cleanHeading}
                    </p>
                  )}
                  <p className="mt-2 line-clamp-3 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                    {star.highlight}
                  </p>
                </div>
                <div className="mt-4 flex items-center justify-between">
                  {isMatched ? (
                    <span className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
                      Source <span className="font-mono">#{rank}</span>
                    </span>
                  ) : (
                    <span className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
                      Source
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectStar(star)}
                    className="ed-btn-secondary"
                  >
                    <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    <span>Show me the page</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={containerRef}
        data-testid="galaxy-webgl-container"
        aria-label="3D interactive document map"
        className="h-full w-full touch-none select-none"
      />

      {/* Projected 3D labels: one document label per sun + neutral source markers */}
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        {projectedLabels.map((lbl) => (
          <div
            key={lbl.id}
            style={{
              transform: `translate3d(${Math.round(lbl.x)}px, ${Math.round(lbl.y)}px, 0) translate(-50%, -100%)`,
            }}
            className="absolute left-0 top-0"
          >
            {lbl.kind === "sun" ? (
              <div
                className="inline-flex items-center gap-2 rounded-[10px] border px-2 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-primary)",
                }}
              >
                <span className="max-w-[180px] truncate">{lbl.label}</span>
              </div>
            ) : (
              <div
                className="font-mono rounded-[10px] border px-2 py-0.5 text-[13px] font-medium"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--text-primary)",
                  color: "var(--text-primary)",
                }}
              >
                {lbl.label}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
