import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("three", () => {
  const vec3 = () => ({
    x: 0,
    y: 0,
    z: 0,
    set: vi.fn().mockReturnThis(),
    copy: vi.fn().mockReturnThis(),
    lerp: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    clone: () => vec3(),
  });
  const group = () => ({
    position: vec3(),
    rotation: { x: 0, y: 0, z: 0 },
    scale: { setScalar: vi.fn() },
    add: vi.fn(),
  });
  const mat = () => ({
    emissive: { setHex: vi.fn() },
    emissiveIntensity: 0,
    color: { setHex: vi.fn() },
    opacity: 1,
    dispose: vi.fn(),
  });
  const mesh = () => ({
    ...group(),
    userData: {},
    lookAt: vi.fn(),
    getWorldPosition: vi.fn((out: ReturnType<typeof vec3>) => out),
  });
  return {
    Scene: vi.fn(function () {
      return { background: null, add: vi.fn() };
    }),
    Color: vi.fn(function () {
      const col = {
        r: 1,
        g: 1,
        b: 1,
        setHex: vi.fn(() => col),
        copy: vi.fn(() => col),
        lerp: vi.fn(() => col),
        multiplyScalar: vi.fn(() => col),
      };
      return col;
    }),
    FogExp2: vi.fn(function () {
      return {};
    }),
    PerspectiveCamera: vi.fn(function () {
      return {
        aspect: 1,
        position: vec3(),
        updateProjectionMatrix: vi.fn(),
        lookAt: vi.fn(),
      };
    }),
    WebGLRenderer: vi.fn(function () {
      return {
        domElement: document.createElement("canvas"),
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setClearColor: vi.fn(),
        dispose: vi.fn(),
        toneMapping: 0,
        toneMappingExposure: 1,
      };
    }),
    ACESFilmicToneMapping: 0,
    SRGBColorSpace: "srgb",
    TextureLoader: vi.fn(function () {
      return { load: vi.fn(() => ({ dispose: vi.fn(), colorSpace: "" })) };
    }),
    AmbientLight: vi.fn(function () {
      return {};
    }),
    DirectionalLight: vi.fn(function () {
      return { position: vec3() };
    }),
    PointLight: vi.fn(function () {
      return { position: vec3() };
    }),
    Group: vi.fn(function () {
      return group();
    }),
    BufferGeometry: vi.fn(function () {
      const geom = {
        setAttribute: vi.fn(() => geom),
        setFromPoints: vi.fn(() => geom),
        dispose: vi.fn(),
      };
      return geom;
    }),
    BufferAttribute: vi.fn(function () {
      return {};
    }),
    LineBasicMaterial: vi.fn(function () {
      return mat();
    }),
    LineLoop: vi.fn(function () {
      return mesh();
    }),
    PointsMaterial: vi.fn(function () {
      return mat();
    }),
    Points: vi.fn(function () {
      return mesh();
    }),
    SphereGeometry: vi.fn(function () {
      return { dispose: vi.fn() };
    }),
    MeshBasicMaterial: vi.fn(function () {
      return mat();
    }),
    MeshStandardMaterial: vi.fn(function () {
      return mat();
    }),
    Mesh: vi.fn(function () {
      return mesh();
    }),
    SpriteMaterial: vi.fn(function () {
      return mat();
    }),
    Sprite: vi.fn(function () {
      return { ...group(), scale: { set: vi.fn(), setScalar: vi.fn() } };
    }),
    TorusGeometry: vi.fn(function () {
      return { dispose: vi.fn() };
    }),
    RingGeometry: vi.fn(function () {
      return { dispose: vi.fn() };
    }),
    CanvasTexture: vi.fn(function () {
      return { dispose: vi.fn(), colorSpace: "", needsUpdate: true };
    }),
    AdditiveBlending: 1,
    DoubleSide: 2,
    Vector2: vi.fn(function () {
      return { x: 0, y: 0 };
    }),
    Vector3: vi.fn(function () {
      return vec3();
    }),
    Raycaster: vi.fn(function () {
      return { setFromCamera: vi.fn(), intersectObjects: vi.fn(() => []) };
    }),
  };
});

vi.mock("three/examples/jsm/postprocessing/EffectComposer.js", () => ({
  EffectComposer: vi.fn(function () {
    return { addPass: vi.fn(), setSize: vi.fn(), render: vi.fn(), dispose: vi.fn() };
  }),
}));
vi.mock("three/examples/jsm/postprocessing/RenderPass.js", () => ({
  RenderPass: vi.fn(function () {
    return {};
  }),
}));
vi.mock("three/examples/jsm/postprocessing/UnrealBloomPass.js", () => ({
  UnrealBloomPass: vi.fn(function () {
    return { setSize: vi.fn() };
  }),
}));
vi.mock("three/examples/jsm/postprocessing/OutputPass.js", () => ({
  OutputPass: vi.fn(function () {
    return {};
  }),
}));

import { GalaxyCanvas } from "@/components/galaxy/GalaxyCanvas";
import type { GalaxyStar } from "@/lib/types";

const SAMPLE_STAR: GalaxyStar = {
  star_id: "s1",
  chunk_id: "d1::0000",
  doc_id: "d1",
  filename: "notes.pdf",
  heading_path: "Page 1",
  page_number: 1,
  x: 1,
  y: 2,
  z: 3,
  cluster_id: 0,
  cluster_label: "Topic",
  color: "#ffffff",
  matched: false,
  text: "Sample galaxy text.",
  highlight: "Sample galaxy text.",
};

describe("GalaxyCanvas loop pause/resume", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      }
    );
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "canvas") {
        (el as unknown as { getContext: (t: string) => unknown }).getContext = (
          kind: string
        ) => {
          if (kind === "2d") {
            return {
              createRadialGradient: () => ({ addColorStop: () => {} }),
              fillRect: () => {},
              fillStyle: "",
            };
          }
          return {};
        };
      }
      return el;
    }) as typeof document.createElement);
  });

  it("resumes requestAnimationFrame motion when paused changes back from true to false", () => {
    const callbacks: FrameRequestCallback[] = [];
    let nextId = 1;
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        callbacks.push(cb);
        return nextId++;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { rerender } = render(
      <GalaxyCanvas
        stars={[SAMPLE_STAR]}
        hasQuery={false}
        focusedStarId={null}
        hoveredStarId={null}
        resetSignal={0}
        reducedMotion={false}
        paused={false}
        onHoverStar={() => {}}
        onSelectStar={() => {}}
      />
    );

    expect(rafSpy).toHaveBeenCalledTimes(1);

    // Pause while drawer is open and run queued frame -> loop stops (rafId becomes 0)
    rerender(
      <GalaxyCanvas
        stars={[SAMPLE_STAR]}
        hasQuery={false}
        focusedStarId={SAMPLE_STAR.star_id}
        hoveredStarId={null}
        resetSignal={0}
        reducedMotion={false}
        paused={true}
        onHoverStar={() => {}}
        onSelectStar={() => {}}
      />
    );
    const pausedFrame = callbacks.shift();
    pausedFrame?.(16);
    expect(rafSpy).toHaveBeenCalledTimes(1);

    // Unpause (close drawer / unclick) -> loop must immediately schedule a new frame
    rerender(
      <GalaxyCanvas
        stars={[SAMPLE_STAR]}
        hasQuery={false}
        focusedStarId={null}
        hoveredStarId={null}
        resetSignal={0}
        reducedMotion={false}
        paused={false}
        onHoverStar={() => {}}
        onSelectStar={() => {}}
      />
    );
    expect(rafSpy).toHaveBeenCalledTimes(2);
  });
});
