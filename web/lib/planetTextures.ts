export interface PlanetTextureSpec {
  id: string;
  label: string;
  url: string;
  hasRing?: boolean;
  ringInner?: number;
  ringOuter?: number;
  ringColor?: string;
}

export const SUN_TEXTURE_URL = "/textures/planets/sun.jpg";

export const PLANET_TEXTURES: readonly PlanetTextureSpec[] = [
  { id: "earth", label: "Terrestrial", url: "/textures/planets/earth.jpg" },
  { id: "mars", label: "Rusty Terrestrial", url: "/textures/planets/mars.jpg" },
  {
    id: "saturn",
    label: "Ringed Gas Giant",
    url: "/textures/planets/saturn.jpg",
    hasRing: true,
    ringInner: 1.38,
    ringOuter: 2.25,
    ringColor: "#dfd0b4",
  },
  { id: "neptune", label: "Ice Giant", url: "/textures/planets/neptune.jpg" },
  { id: "jupiter", label: "Gas Giant", url: "/textures/planets/jupiter.jpg" },
  { id: "venus", label: "Cloud World", url: "/textures/planets/venus.jpg" },
  {
    id: "uranus",
    label: "Tilted Ice Giant",
    url: "/textures/planets/uranus.jpg",
    hasRing: true,
    ringInner: 1.42,
    ringOuter: 1.82,
    ringColor: "#a5e1eb",
  },
  { id: "mercury", label: "Cratered Core", url: "/textures/planets/mercury.jpg" },
];

export const TEXTURE_CREDITS = {
  attribution: "Solar System Scope / NASA imagery",
  license: "CC BY 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  sourceUrl: "https://www.solarsystemscope.com/textures/",
} as const;

export function pickPlanetTexture(index: number, chunkId: string): PlanetTextureSpec {
  let hash = 0;
  for (let i = 0; i < chunkId.length; i++) {
    hash = (hash * 31 + chunkId.charCodeAt(i)) >>> 0;
  }
  const slot = (index + (hash % PLANET_TEXTURES.length)) % PLANET_TEXTURES.length;
  return PLANET_TEXTURES[slot];
}

export interface SolarSystemAnchor {
  docId: string;
  filename: string;
  x: number;
  y: number;
  z: number;
  sunRadius: number;
}

/**
 * Place each document's Sun along the outer/mid spiral arms of the galaxy so
 * systems remain distinct, well-spaced, and framed against the bright galactic core.
 */
export function computeSolarSystemAnchors(
  docs: Array<{ doc_id: string; filename: string; chunk_count: number }>
): SolarSystemAnchor[] {
  if (docs.length === 0) return [];
  const count = docs.length;
  return docs.map((doc, idx) => {
    // Spread systems cleanly around a tilted galactic ring (radius 13..22) so
    // the galactic core gleams at (0,0,0) while every solar system has room to orbit.
    const armAngle =
      count === 1
        ? 0.45
        : (idx / count) * Math.PI * 2 + 0.55;
    const armRadius = count === 1 ? 12.5 : 14.5 + (idx % 3) * 3.4;
    const x = Math.cos(armAngle) * armRadius;
    const z = Math.sin(armAngle) * armRadius;
    const y = Math.sin(armAngle * 2.0 + idx) * 1.45;
    const sunRadius = Math.min(2.15, 1.35 + Math.sqrt(Math.max(1, doc.chunk_count)) * 0.14);
    return {
      docId: doc.doc_id,
      filename: doc.filename,
      x,
      y,
      z,
      sunRadius,
    };
  });
}

export interface PlanetOrbitParams {
  orbitRadius: number;
  orbitSpeed: number;
  initialAngle: number;
  inclination: number;
  planetRadius: number;
  spinSpeed: number;
}

export function computePlanetOrbit(
  indexInDoc: number,
  totalInDoc: number,
  sunRadius: number
): PlanetOrbitParams {
  const safeTotal = Math.max(1, totalInDoc);
  // Expand orbit band gracefully even for 40+ chunks using subtle tiered spacing
  const bandStep = safeTotal > 18 ? 0.42 : 0.78;
  const orbitRadius = sunRadius + 2.1 + indexInDoc * bandStep;
  const initialAngle = (indexInDoc * 2.3999632) % (Math.PI * 2); // golden-angle distribution
  // Keplerian falloff: closer planets orbit noticeably faster than outer planets
  const orbitSpeed = 0.24 / Math.pow(orbitRadius * 0.35, 0.72);
  const inclination = ((indexInDoc % 5) - 2) * 0.045;
  const planetRadius = 0.34 + ((indexInDoc * 7) % 4) * 0.065;
  const spinSpeed = 0.35 + (indexInDoc % 3) * 0.14;
  return {
    orbitRadius,
    orbitSpeed,
    initialAngle,
    inclination,
    planetRadius,
    spinSpeed,
  };
}
