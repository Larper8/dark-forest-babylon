import { Mesh, VertexData, PBRMaterial, Texture, Color3 } from '@babylonjs/core';

export const CHUNK_SIZE = 32;
export const TERRAIN_ACTIVE_RADIUS = 2; // 5x5 grid minus 4 far corners = 21 chunks (~160m x 160m)
const CHUNK_SEGS = 14; // lean per-chunk mesh for silky mobile FPS with seamless normals

// Deterministic smooth noise for infinite open-world elevation & biome density
function hash2(ix, iz) {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function smoothNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x, z) {
  let val = 0;
  let amp = 0.55;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    val += amp * (smoothNoise(x * freq, z * freq) * 2 - 1);
    freq *= 2.04;
    amp *= 0.46;
  }
  return val;
}

/**
 * Infinite rolling open-world forest terrain elevation (no walls, no borders).
 */
export function getGroundHeight(x, z) {
  // Broad undulating woodland hills & gentle ridges
  let h = fbm(x * 0.011 + 2.7, z * 0.011 - 1.9) * 4.8;
  // Medium forest slopes & shallow hollows
  h += fbm(x * 0.032 + 4.1, z * 0.032 - 2.3) * 1.95;
  // Fine mossy hummocks
  h += fbm(x * 0.095 - 1.7, z * 0.095 + 3.2) * 0.38;

  // Gentle flattened clearing right around initial spawn (0, 0)
  const dist = Math.hypot(x, z);
  if (dist < 16.0) {
    const blend = Math.max(0, Math.min(1, (dist - 4.0) / 12.0));
    h *= 0.18 + 0.82 * blend;
  }
  return h;
}

export function getGroundNormal(x, z) {
  const eps = 0.45;
  const hL = getGroundHeight(x - eps, z);
  const hR = getGroundHeight(x + eps, z);
  const hD = getGroundHeight(x, z - eps);
  const hU = getGroundHeight(x, z + eps);
  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Returns woodland biome factors across the open world:
 * clearing (0..1), pineBias (0..1), deadBias (0..1)
 */
export function getForestBiome(x, z) {
  const clearingNoise = smoothNoise(x * 0.018 + 7.3, z * 0.018 - 4.1);
  const pineNoise = smoothNoise(x * 0.015 - 12.4, z * 0.015 + 9.2);
  const deadNoise = smoothNoise(x * 0.022 + 3.8, z * 0.022 + 15.7);
  return { clearingNoise, pineNoise, deadNoise };
}

export function createTerrainStreamer(scene) {
  const mat = new PBRMaterial('floorMat', scene);
  const albedo = new Texture('./textures/floor_albedo.jpg', scene);
  albedo.anisotropicFilteringLevel = 4;
  const normal = new Texture('./textures/floor_normal.png', scene);
  normal.anisotropicFilteringLevel = 4;
  const orm = new Texture('./textures/floor_orm.png', scene);
  orm.anisotropicFilteringLevel = 4;

  mat.albedoTexture = albedo;
  mat.bumpTexture = normal;
  mat.bumpTexture.level = 1.45;
  mat.metallicTexture = orm;
  mat.useRoughnessFromMetallicTextureAlpha = false;
  mat.useRoughnessFromMetallicTextureGreen = true;
  mat.useMetallnessFromMetallicTextureBlue = true;
  mat.useAmbientOcclusionFromMetallicTextureRed = true;
  mat.ambientTextureStrength = 0.72;
  mat.metallic = 0.0;
  mat.roughness = 0.94;
  mat.environmentIntensity = 0.35;
  mat.albedoColor = new Color3(0.84, 0.86, 0.90);
  mat.specularIntensity = 0.50;
  mat.maxSimultaneousLights = 3;
  mat.usePhysicalLightFalloff = false;

  // Shared triangle index topology across every terrain chunk
  const row = CHUNK_SEGS + 1;
  const sharedIndices = [];
  for (let iz = 0; iz < CHUNK_SEGS; iz++) {
    for (let ix = 0; ix < CHUNK_SEGS; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      sharedIndices.push(a, b, c, b, d, c);
    }
  }

  // Active circular-ish offset list: 5x5 minus 4 farthest corners = 21 chunks
  const offsets = [];
  for (let dz = -TERRAIN_ACTIVE_RADIUS; dz <= TERRAIN_ACTIVE_RADIUS; dz++) {
    for (let dx = -TERRAIN_ACTIVE_RADIUS; dx <= TERRAIN_ACTIVE_RADIUS; dx++) {
      if (Math.abs(dx) === TERRAIN_ACTIVE_RADIUS && Math.abs(dz) === TERRAIN_ACTIVE_RADIUS) continue;
      offsets.push([dx, dz]);
    }
  }

  // Allocate reusable pool of chunk meshes & typed vertex buffers (zero GC churn while walking!)
  const vertCount = row * row;
  const slots = offsets.map((_, i) => {
    const mesh = new Mesh(`terrainChunk_${i}`, scene);
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 4);

    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.uvs = uvs;
    vd.colors = colors;
    vd.indices = sharedIndices;
    vd.applyToMesh(mesh, true);

    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    return { mesh, positions, normals, uvs, colors, key: null };
  });

  function fillChunk(slot, cx, cz) {
    const startX = cx * CHUNK_SIZE;
    const startZ = cz * CHUNK_SIZE;
    const step = CHUNK_SIZE / CHUNK_SEGS;

    let p = 0;
    let u = 0;
    let c = 0;
    for (let iz = 0; iz <= CHUNK_SEGS; iz++) {
      const wz = startZ + iz * step;
      for (let ix = 0; ix <= CHUNK_SEGS; ix++) {
        const wx = startX + ix * step;
        const wy = getGroundHeight(wx, wz);
        const nrm = getGroundNormal(wx, wz);

        slot.positions[p] = wx;
        slot.positions[p + 1] = wy;
        slot.positions[p + 2] = wz;

        slot.normals[p] = nrm.x;
        slot.normals[p + 1] = nrm.y;
        slot.normals[p + 2] = nrm.z;
        p += 3;

        slot.uvs[u] = wx * 0.24;
        slot.uvs[u + 1] = wz * 0.24;
        u += 2;

        const patch = smoothNoise(wx * 0.08 + 11.2, wz * 0.08 - 7.4);
        const damp = Math.max(0.45, Math.min(1, 0.72 + (wy + 1.2) * 0.05 + patch * 0.28));
        slot.colors[c] = damp * (0.86 + patch * 0.14);
        slot.colors[c + 1] = damp * (0.94 + (1 - patch) * 0.12);
        slot.colors[c + 2] = damp * 0.88;
        slot.colors[c + 3] = 1;
        c += 4;
      }
    }

    slot.mesh.updateVerticesData('position', slot.positions, false, false);
    slot.mesh.updateVerticesData('normal', slot.normals, false, false);
    slot.mesh.updateVerticesData('uv', slot.uvs, false, false);
    slot.mesh.updateVerticesData('color', slot.colors, false, false);
    slot.key = `${cx},${cz}`;
  }

  let curCx = null;
  let curCz = null;

  function update(px, pz) {
    const cx = Math.floor(px / CHUNK_SIZE);
    const cz = Math.floor(pz / CHUNK_SIZE);
    if (cx === curCx && cz === curCz) return false;
    curCx = cx;
    curCz = cz;

    const needed = new Map();
    for (const [dx, dz] of offsets) {
      const tx = cx + dx;
      const tz = cz + dz;
      needed.set(`${tx},${tz}`, [tx, tz]);
    }

    // Reuse slots already holding a still-visible chunk so we only rebuild newly entered edge chunks!
    const freeSlots = [];
    for (const slot of slots) {
      if (slot.key && needed.has(slot.key)) {
        needed.delete(slot.key);
      } else {
        freeSlots.push(slot);
      }
    }

    let fi = 0;
    for (const [, [tx, tz]] of needed) {
      fillChunk(freeSlots[fi++], tx, tz);
    }
    return true;
  }

  update(0, 0);

  return {
    update,
    chunkCount: slots.length,
    getChunkCoords: () => ({ cx: curCx, cz: curCz }),
  };
}
