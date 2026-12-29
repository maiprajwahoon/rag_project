import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  computePlanetOrbit,
  computeSolarSystemAnchors,
  pickPlanetTexture,
  PLANET_TEXTURES,
  SUN_TEXTURE_URL,
  TEXTURE_CREDITS,
} from "@/lib/planetTextures";

describe("planetTextures and solar system layout", () => {
  it("ships every Solar System Scope CC BY 4.0 texture in public/textures/planets", () => {
    const publicDir = resolve(process.cwd(), "public");
    expect(existsSync(resolve(publicDir, SUN_TEXTURE_URL.slice(1)))).toBe(true);
    for (const spec of PLANET_TEXTURES) {
      expect(existsSync(resolve(publicDir, spec.url.slice(1)))).toBe(true);
    }
    expect(TEXTURE_CREDITS.license).toBe("CC BY 4.0");
  });

  it("places document suns spaced apart with non-overlapping orbiting chunk radii", () => {
    const anchors = computeSolarSystemAnchors([
      { doc_id: "d1", filename: "alpha.pdf", chunk_count: 5 },
      { doc_id: "d2", filename: "beta.txt", chunk_count: 12 },
    ]);
    expect(anchors).toHaveLength(2);
    const dist = Math.hypot(anchors[0].x - anchors[1].x, anchors[0].z - anchors[1].z);
    expect(dist).toBeGreaterThan(10);

    const o0 = computePlanetOrbit(0, 5, anchors[0].sunRadius);
    const o1 = computePlanetOrbit(1, 5, anchors[0].sunRadius);
    expect(o1.orbitRadius).toBeGreaterThan(o0.orbitRadius);
    expect(o0.orbitSpeed).toBeGreaterThan(o1.orbitSpeed);
  });

  it("deterministically assigns planet textures per chunk", () => {
    const a = pickPlanetTexture(0, "chunk_a::0001");
    const b = pickPlanetTexture(0, "chunk_a::0001");
    expect(a.id).toBe(b.id);
  });
});
