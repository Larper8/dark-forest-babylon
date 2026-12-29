import { Mesh, VertexData, PBRMaterial, Texture, Color3 } from '@babylonjs/core';

export const WORLD_RADIUS = 56;

// Deterministic smooth noise for terrain elevation
function hash2(ix, iz) {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise(x, z) {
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

export function getGroundHeight(x, z) {
  const dist = Math.hypot(x, z);
  // Rolling natural forest floor
  let h = fbm(x * 0.032 + 4.1, z * 0.032 - 2.3) * 2.15;
  // Finer moss hummocks and depressions
  h += fbm(x * 0.095 - 1.7, z * 0.095 + 3.2) * 0.42;

  // Slightly flatter spawn clearing around (0, 0)
  const clearingBlend = Math.max(0, Math.min(1, (dist - 4.0) / 10.0));
  h *= 0.25 + 0.75 * clearingBlend;

  // Gentle valley rim rising near outer boundary so player feels enclosed
  if (dist > WORLD_RADIUS - 14) {
    const t = Math.min(1.5, (dist - (WORLD_RADIUS - 14)) / 18);
    h += t * t * 5.8;
  }
  return h;
}

export function getGroundNormal(x, z) {
  const eps = 0.35;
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

export function createTerrain(scene) {
  const size = 152;
  const segs = 92;
  const half = size * 0.5;
  const positions = [];
  const uvs = [];
  const colors = [];
  const indices = [];

  for (let iz = 0; iz <= segs; iz++) {
    const vz = iz / segs;
    const z = -half + vz * size;
    for (let ix = 0; ix <= segs; ix++) {
      const vx = ix / segs;
      const x = -half + vx * size;
      const y = getGroundHeight(x, z);
      positions.push(x, y, z);
      // Detailed tiling without obvious repetition
      uvs.push(x * 0.24, z * 0.24);

      // Subtle organic vertex tinting (darker damp hollows, faint mossy variation)
      const patch = smoothNoise(x * 0.08 + 11.2, z * 0.08 - 7.4);
      const damp = Math.max(0, Math.min(1, 0.72 + (y + 1.2) * 0.08 + patch * 0.28));
      const r = damp * (0.86 + patch * 0.14);
      const g = damp * (0.94 + (1 - patch) * 0.12);
      const b = damp * 0.88;
      colors.push(r, g, b, 1);
    }
  }

  const row = segs + 1;
  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const normals = [];
  VertexData.ComputeNormals(positions, indices, normals);

  const vd = new VertexData();
  vd.positions = positions;
  vd.indices = indices;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.colors = colors;

  const ground = new Mesh('forestGround', scene);
  vd.applyToMesh(ground);
  ground.receiveShadows = true;
  ground.checkCollisions = false;

  const mat = new PBRMaterial('floorMat', scene);
  const albedo = new Texture('./textures/floor_albedo.jpg', scene);
  albedo.uScale = 1;
  albedo.vScale = 1;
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
  mat.specularIntensity = 0.48;
  mat.maxSimultaneousLights = 3;

  ground.material = mat;
  ground.freezeWorldMatrix();
  return ground;
}
