import {
  Mesh,
  VertexData,
  PBRMaterial,
  Texture,
  Color3,
  Vector3,
  Matrix,
  Quaternion,
} from '@babylonjs/core';
import { getGroundHeight, getGroundNormal, WORLD_RADIUS } from './terrain.js';

// Deterministic seeded PRNG for reproducible handcrafted-feeling tree geometry
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createBufferSet(withColors = true) {
  return {
    positions: [],
    normals: [],
    uvs: [],
    colors: withColors ? [] : null,
    indices: [],
  };
}

/**
 * Append a smooth, torsion-free organic tapered tube along `points` using parallel transport frames.
 * Includes optional gnarled bark displacement for rich silhouettes on trunks and roots.
 */
function addTube(buf, points, radii, radialSegs, opts = {}) {
  const {
    uTiles = 1,
    vScale = 0.55,
    gnarl = 0.0,
    seed = 0,
    baseColor = [1, 1, 1],
    tipColor = [0.85, 0.87, 0.9],
    capEnd = true,
  } = opts;

  const baseIdx = buf.positions.length / 3;
  const n = points.length;
  if (n < 2) return;

  // Initial tangent & perpendicular frame
  let prevT = points[1].subtract(points[0]).normalize();
  const ref = Math.abs(prevT.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  let frameN = Vector3.Cross(prevT, ref).normalize();
  let frameB = Vector3.Cross(prevT, frameN).normalize();

  let arcLen = 0;

  for (let i = 0; i < n; i++) {
    if (i > 0) {
      arcLen += Vector3.Distance(points[i], points[i - 1]);
    }
    const tFrac = i / (n - 1);
    const tangent =
      i === 0
        ? points[1].subtract(points[0]).normalize()
        : i === n - 1
          ? points[n - 1].subtract(points[n - 2]).normalize()
          : points[i + 1].subtract(points[i - 1]).normalize();

    // Parallel transport to keep frame smooth without twisting artifacts
    const axis = Vector3.Cross(prevT, tangent);
    const axisLen = axis.length();
    if (axisLen > 1e-5) {
      axis.scaleInPlace(1 / axisLen);
      const dot = Math.max(-1, Math.min(1, Vector3.Dot(prevT, tangent)));
      const angle = Math.acos(dot);
      const q = Quaternion.RotationAxis(axis, angle);
      const m = new Matrix();
      q.toRotationMatrix(m);
      frameN = Vector3.TransformNormal(frameN, m).normalize();
      frameB = Vector3.Cross(tangent, frameN).normalize();
    }
    prevT = tangent;

    const r = radii[i];
    const vCoord = arcLen * vScale;
    const cr = baseColor[0] + (tipColor[0] - baseColor[0]) * tFrac;
    const cg = baseColor[1] + (tipColor[1] - baseColor[1]) * tFrac;
    const cb = baseColor[2] + (tipColor[2] - baseColor[2]) * tFrac;

    for (let s = 0; s <= radialSegs; s++) {
      const uFrac = s / radialSegs;
      const theta = uFrac * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Subtle bark rib & knot bump modulation on thick trunks/roots
      let disp = 1.0;
      if (gnarl > 0) {
        const rib =
          Math.sin(theta * 5 + arcLen * 0.55 + seed) * 0.55 +
          Math.sin(theta * 3 - arcLen * 1.15 + seed * 2.1) * 0.45;
        disp += rib * gnarl * (1.0 - tFrac * 0.55);
      }

      const dirX = frameN.x * cosT + frameB.x * sinT;
      const dirY = frameN.y * cosT + frameB.y * sinT;
      const dirZ = frameN.z * cosT + frameB.z * sinT;

      const rad = r * disp;
      buf.positions.push(
        points[i].x + dirX * rad,
        points[i].y + dirY * rad,
        points[i].z + dirZ * rad
      );
      buf.normals.push(dirX, dirY, dirZ);
      buf.uvs.push(uFrac * uTiles, vCoord);
      if (buf.colors) {
        // Darken crevices slightly near base for ambient occlusion grounding
        const ao = 0.62 + 0.38 * Math.min(1, tFrac * 2.4 + 0.12);
        buf.colors.push(cr * ao, cg * ao, cb * ao, 1);
      }
    }
  }

  const ringStride = radialSegs + 1;
  for (let i = 0; i < n - 1; i++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = baseIdx + i * ringStride + s;
      const b = a + 1;
      const c = a + ringStride;
      const d = c + 1;
      // Outward facing winding
      buf.indices.push(a, b, c, b, d, c);
    }
  }

  if (capEnd) {
    const tip = points[n - 1];
    const endIdx = buf.positions.length / 3;
    buf.positions.push(tip.x, tip.y, tip.z);
    buf.normals.push(prevT.x, prevT.y, prevT.z);
    buf.uvs.push(0.5, arcLen * vScale);
    if (buf.colors) {
      buf.colors.push(tipColor[0], tipColor[1], tipColor[2], 1);
    }
    const lastRing = baseIdx + (n - 1) * ringStride;
    for (let s = 0; s < radialSegs; s++) {
      buf.indices.push(lastRing + s, lastRing + s + 1, endIdx);
    }
  }
}

/**
 * Append a gently arched/cupped 3D foliage branchlet cluster card (3x2 grid)
 * so canopies look rich and volumetric from every angle (including looking straight up).
 */
function addLeafCard(buf, anchor, forwardDir, size, roll, shade, rand) {
  const fwd = forwardDir.clone().normalize();
  const upRef = Math.abs(fwd.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  let right = Vector3.Cross(upRef, fwd).normalize();
  let up = Vector3.Cross(fwd, right).normalize();

  // Apply organic roll around forward axis
  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);
  const r2 = right.scale(cosR).add(up.scale(sinR));
  const u2 = up.scale(cosR).subtract(right.scale(sinR));
  right = r2;
  up = u2;

  const baseIdx = buf.positions.length / 3;
  const cols = 2; // 3 verts across
  const rows = 2; // 3 verts along
  const width = size * (0.9 + rand() * 0.28);
  const length = size * (0.94 + rand() * 0.28);
  const arch = size * (0.16 + rand() * 0.14);
  const droop = size * (0.1 + rand() * 0.14);

  // Subtle organic per-cluster tint variation (cool moonlit silver-olive <-> deep forest green)
  const tintR = shade * (0.86 + rand() * 0.22);
  const tintG = shade * (0.92 + rand() * 0.18);
  const tintB = shade * (0.86 + rand() * 0.24);

  for (let iy = 0; iy <= rows; iy++) {
    const v = iy / rows; // 0 = base near twig, 1 = outer leaf tip
    for (let ix = 0; ix <= cols; ix++) {
      const u = ix / cols; // 0..1 across cluster
      const ux = (u - 0.5) * 2.0; // -1..1
      const cup = (1.0 - ux * ux) * arch - v * v * droop;

      const pos = anchor
        .add(fwd.scale(v * length - length * 0.18))
        .add(right.scale(ux * width * 0.5))
        .add(up.scale(cup));

      // Blend outward canopy normal upward for soft moonlight catching
      const nrm = up.scale(0.7).add(fwd.scale(0.35)).add(right.scale(ux * 0.25)).normalize();
      buf.positions.push(pos.x, pos.y, pos.z);
      buf.normals.push(nrm.x, nrm.y, nrm.z);
      buf.uvs.push(u, 1.0 - v);

      if (buf.colors) {
        // Darker ambient occlusion inside crown near twig base, brighter outer rim
        const tipGlow = 0.62 + v * 0.44;
        buf.colors.push(
          Math.min(1, tintR * tipGlow),
          Math.min(1, tintG * tipGlow),
          Math.min(1, tintB * tipGlow),
          1
        );
      }
    }
  }

  const stride = cols + 1;
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const a = baseIdx + iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      buf.indices.push(a, b, c, b, d, c);
    }
  }
}

/**
 * Helper to generate a curved multi-segment branch polyline.
 */
function buildBranchCurve(start, dir, length, segs, droop, jitter, rand) {
  const pts = [start.clone()];
  let cur = start.clone();
  let d = dir.clone().normalize();
  const step = length / segs;

  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    d.x += (rand() - 0.5) * jitter;
    d.z += (rand() - 0.5) * jitter;
    d.y += droop * (t - 0.15) + (rand() - 0.45) * jitter * 0.7;
    d.normalize();
    cur = cur.add(d.scale(step));
    pts.push(cur.clone());
  }
  return pts;
}

/**
 * Construct a complete multi-tier branching tree prototype (roots -> trunk -> primary -> secondary -> twigs -> foliage cards).
 */
function buildTreePrototype(config, seed) {
  const rand = mulberry32(seed);
  const barkBuf = createBufferSet(true);
  const leafBuf = config.hasLeaves ? createBufferSet(true) : null;

  const {
    height = 12.5,
    baseRadius = 0.62,
    topRadius = 0.08,
    rootCount = 5,
    primaryCount = 6,
    primaryStart = 0.36,
    spread = 0.85,
    leafClustersPerSecondary = 3,
    leafSize = 2.45,
    trunkTwist = 0.16,
    droopBias = 0.05,
    isDead = false,
    crownStyle = 'oak', // 'oak' | 'tall' | 'pine' | 'sapling'
  } = config;

  // 1. Trunk curve
  const trunkSegs = 9;
  const trunkPts = [];
  const trunkRads = [];
  let tx = 0;
  let tz = 0;
  let leanX = (rand() - 0.5) * trunkTwist;
  let leanZ = (rand() - 0.5) * trunkTwist;

  for (let i = 0; i <= trunkSegs; i++) {
    const t = i / trunkSegs;
    const y = -0.35 + t * (height + 0.35);
    if (i > 0) {
      leanX += (rand() - 0.5) * 0.09;
      leanZ += (rand() - 0.5) * 0.09;
      tx += leanX * (height / trunkSegs);
      tz += leanZ * (height / trunkSegs);
    }
    trunkPts.push(new Vector3(tx, y, tz));

    // Organic buttress flare at trunk base + steady taper upward
    const flare = Math.pow(Math.max(0, 1 - t * 4.5), 2.2) * baseRadius * 0.68;
    const r = baseRadius * Math.pow(1 - t, 0.82) + topRadius * t + flare;
    trunkRads.push(r);
  }

  addTube(barkBuf, trunkPts, trunkRads, 9, {
    uTiles: 2,
    vScale: 0.42,
    gnarl: 0.14,
    seed: seed * 0.1,
    baseColor: [0.82, 0.84, 0.8],
    tipColor: [0.95, 0.96, 0.98],
    capEnd: true,
  });

  // 2. Flared Buttress Roots gripping ground
  for (let rIdx = 0; rIdx < rootCount; rIdx++) {
    const ang = (rIdx / rootCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    const startH = 0.65 + rand() * 0.75;
    const reach = baseRadius * (2.6 + rand() * 1.9);
    const rootPts = [
      new Vector3(dirX * baseRadius * 0.42, startH, dirZ * baseRadius * 0.42),
      new Vector3(dirX * reach * 0.45, startH * 0.32 + rand() * 0.15, dirZ * reach * 0.45),
      new Vector3(dirX * reach * 0.82, 0.06 + rand() * 0.08, dirZ * reach * 0.82),
      new Vector3(dirX * reach * 1.15, -0.58, dirZ * reach * 1.15),
    ];
    const rStart = baseRadius * (0.34 + rand() * 0.14);
    addTube(barkBuf, rootPts, [rStart, rStart * 0.66, rStart * 0.38, rStart * 0.16], 5, {
      uTiles: 1,
      vScale: 0.55,
      gnarl: 0.12,
      seed: seed + rIdx * 3.7,
      baseColor: [0.75, 0.78, 0.72],
      tipColor: [0.58, 0.6, 0.56],
      capEnd: true,
    });
  }

  // Helper to sample trunk position & radius at height fraction `t`
  const sampleTrunk = (t) => {
    const f = Math.max(0, Math.min(1, t)) * trunkSegs;
    const idx = Math.min(trunkSegs - 1, Math.floor(f));
    const frac = f - idx;
    return {
      pos: Vector3.Lerp(trunkPts[idx], trunkPts[idx + 1], frac),
      rad: trunkRads[idx] * (1 - frac) + trunkRads[idx + 1] * frac,
    };
  };

  // 3. Primary boughs + Secondary forks + Tertiary twigs + Foliage clusters
  const golden = 2.3999632;
  let az = rand() * Math.PI * 2;

  for (let i = 0; i < primaryCount; i++) {
    const tierT = i / Math.max(1, primaryCount - 1);
    const tTrunk = primaryStart + tierT * (0.94 - primaryStart);
    const samp = sampleTrunk(tTrunk);
    az += golden + (rand() - 0.5) * 0.65;

    let pitchUp = crownStyle === 'pine'
      ? -0.22 + tierT * 0.42
      : 0.25 + tierT * 0.55 + (rand() - 0.5) * 0.25;
    if (isDead) pitchUp += 0.1;

    const dir = new Vector3(
      Math.cos(az) * Math.cos(pitchUp),
      Math.sin(pitchUp),
      Math.sin(az) * Math.cos(pitchUp)
    ).normalize();

    const lenFactor =
      crownStyle === 'pine'
        ? (1.15 - tierT * 0.68)
        : crownStyle === 'oak'
          ? (0.92 + Math.sin(tierT * Math.PI) * 0.35 - tierT * 0.18)
          : (0.85 - tierT * 0.22);

    const pLen = height * (0.36 + rand() * 0.14) * spread * lenFactor;
    const pRad0 = Math.max(0.06, samp.rad * (0.58 - tierT * 0.12));
    const pPts = buildBranchCurve(
      samp.pos.add(dir.scale(samp.rad * 0.35)),
      dir,
      pLen,
      5,
      crownStyle === 'pine' ? -0.14 : droopBias + (rand() - 0.5) * 0.28,
      0.34,
      rand
    );
    const pRads = pPts.map((_, idx) => pRad0 * Math.pow(1 - idx / (pPts.length - 1), 0.78) + 0.025);

    addTube(barkBuf, pPts, pRads, 5, {
      uTiles: 1,
      vScale: 0.68,
      gnarl: 0.08,
      seed: seed + i * 7.1,
      baseColor: [0.85, 0.86, 0.88],
      tipColor: [0.95, 0.96, 1.0],
      capEnd: true,
    });

    // Secondary branches forking off primary
    const secCount = isDead ? 3 : crownStyle === 'sapling' ? 2 : 3;
    for (let s = 0; s < secCount; s++) {
      const nodeIdx = Math.min(pPts.length - 2, 1 + Math.floor((s / secCount) * (pPts.length - 2)) + (s === secCount - 1 ? 1 : 0));
      const nodePos = pPts[nodeIdx];
      const baseDir = pPts[nodeIdx + 1].subtract(nodePos).normalize();
      const sideSign = s % 2 === 0 ? 1 : -1;
      const sideAngle = sideSign * (0.55 + rand() * 0.55);
      const cosA = Math.cos(sideAngle);
      const sinA = Math.sin(sideAngle);
      const sDir = new Vector3(
        baseDir.x * cosA - baseDir.z * sinA,
        baseDir.y + 0.15 + (rand() - 0.35) * 0.45,
        baseDir.x * sinA + baseDir.z * cosA
      ).normalize();

      const sLen = pLen * (0.48 + rand() * 0.24);
      const sRad0 = Math.max(0.035, pRads[nodeIdx] * 0.66);
      const sPts = buildBranchCurve(nodePos, sDir, sLen, 4, (rand() - 0.42) * 0.32, 0.42, rand);
      const sRads = sPts.map((_, idx) => sRad0 * (1 - (idx / (sPts.length - 1)) * 0.82) + 0.012);

      addTube(barkBuf, sPts, sRads, 4, {
        uTiles: 1,
        vScale: 0.9,
        gnarl: 0.0,
        seed: seed + s * 2.3,
        baseColor: [0.82, 0.84, 0.86],
        tipColor: [0.95, 0.96, 1.0],
        capEnd: true,
      });

      // Tertiary crooked twigs for eerie intricate sky silhouettes!
      const twigCount = isDead ? 3 : 2;
      for (let tw = 0; tw < twigCount; tw++) {
        const twIdx = tw === 0 ? sPts.length - 1 : Math.max(1, sPts.length - 2);
        const twBase = sPts[twIdx];
        const twFwd = sPts[twIdx].subtract(sPts[Math.max(0, twIdx - 1)]).normalize();
        const twAng = (tw % 2 === 0 ? 1 : -1) * (0.45 + rand() * 0.65);
        const c2 = Math.cos(twAng);
        const s2 = Math.sin(twAng);
        const twDir = new Vector3(
          twFwd.x * c2 - twFwd.z * s2,
          twFwd.y + 0.12 + (rand() - 0.3) * 0.5,
          twFwd.x * s2 + twFwd.z * c2
        ).normalize();
        const twLen = sLen * (0.42 + rand() * 0.3);
        const twPts = buildBranchCurve(twBase, twDir, twLen, 3, (rand() - 0.35) * 0.35, 0.48, rand);
        const twRads = twPts.map((_, idx) => Math.max(0.01, sRads[twIdx] * 0.55 * (1 - idx * 0.32)));
        addTube(barkBuf, twPts, twRads, 3, {
          uTiles: 1,
          vScale: 1.2,
          capEnd: true,
        });

        // Anchor foliage clusters right onto outer twigs & secondary branch tips
        if (leafBuf) {
          const tip = twPts[twPts.length - 1];
          const clSize = leafSize * (0.8 + rand() * 0.38);
          addLeafCard(leafBuf, tip, twDir, clSize, rand() * Math.PI * 2, 0.85 + tierT * 0.15, rand);
          addLeafCard(
            leafBuf,
            tip.add(new Vector3((rand() - 0.5) * 0.55, (rand() - 0.4) * 0.4, (rand() - 0.5) * 0.55)),
            twDir.add(new Vector3(rand() - 0.5, 0.35, rand() - 0.5)).normalize(),
            clSize * 0.9,
            rand() * Math.PI * 2,
            0.78 + tierT * 0.16,
            rand
          );
        }
      }

      // Additional mid-branch volume clusters along secondary branch
      if (leafBuf) {
        for (let k = 0; k < leafClustersPerSecondary; k++) {
          const kIdx = Math.min(sPts.length - 1, Math.max(1, Math.floor(((k + 1) / (leafClustersPerSecondary + 0.5)) * (sPts.length - 1)) + (k % 2)));
          const anchor = sPts[kIdx];
          const outDir = anchor.subtract(new Vector3(0, anchor.y - 0.6, 0)).normalize();
          const sz = leafSize * (0.82 + rand() * 0.36);
          addLeafCard(leafBuf, anchor, outDir, sz, rand() * Math.PI * 2, 0.68 + (k / leafClustersPerSecondary) * 0.25, rand);
        }
      }
    }
  }

  // Crown apex leader branches & top canopy
  const crownTop = trunkPts[trunkPts.length - 1];
  const crownDir = new Vector3((rand() - 0.5) * 0.25, 1, (rand() - 0.5) * 0.25).normalize();
  const leaderCount = isDead ? 3 : 4;
  for (let l = 0; l < leaderCount; l++) {
    const la = (l / leaderCount) * Math.PI * 2 + rand() * 0.6;
    const ld = new Vector3(Math.cos(la) * 0.52, 0.85, Math.sin(la) * 0.52).normalize();
    const lPts = buildBranchCurve(crownTop.add(new Vector3(0, -0.35, 0)), ld, height * (0.18 + rand() * 0.1), 3, 0.05, 0.35, rand);
    const lRads = lPts.map((_, idx) => Math.max(0.015, topRadius * (0.95 - idx * 0.28)));
    addTube(barkBuf, lPts, lRads, 4, { uTiles: 1, vScale: 0.9, capEnd: true });
    if (leafBuf) {
      const tip = lPts[lPts.length - 1];
      addLeafCard(leafBuf, tip, ld.add(crownDir).normalize(), leafSize * 1.05, rand() * Math.PI * 2, 1.0, rand);
      addLeafCard(leafBuf, lPts[Math.max(1, lPts.length - 2)], ld, leafSize * 0.95, rand() * Math.PI * 2, 0.88, rand);
    }
  }

  return { barkBuf, leafBuf };
}

function bufferToMesh(name, buf, scene, material, receiveShadows = true) {
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = buf.positions;
  vd.normals = buf.normals;
  vd.uvs = buf.uvs;
  vd.indices = buf.indices;
  if (buf.colors) vd.colors = buf.colors;
  vd.applyToMesh(mesh);
  mesh.material = material;
  mesh.receiveShadows = receiveShadows;
  mesh.isPickable = false;
  return mesh;
}

function makeBarkMaterial(name, prefix, scene, uTint = new Color3(0.84, 0.86, 0.9)) {
  const mat = new PBRMaterial(name, scene);
  const albedo = new Texture(`./textures/${prefix}_albedo.jpg`, scene);
  albedo.anisotropicFilteringLevel = 4;
  const normal = new Texture(`./textures/${prefix}_normal.png`, scene);
  normal.anisotropicFilteringLevel = 4;
  const orm = new Texture(`./textures/${prefix}_orm.png`, scene);
  orm.anisotropicFilteringLevel = 4;

  mat.albedoTexture = albedo;
  mat.albedoColor = uTint;
  mat.bumpTexture = normal;
  mat.bumpTexture.level = 1.65;
  mat.metallicTexture = orm;
  mat.useRoughnessFromMetallicTextureAlpha = false;
  mat.useRoughnessFromMetallicTextureGreen = true;
  mat.useMetallnessFromMetallicTextureBlue = true;
  mat.useAmbientOcclusionFromMetallicTextureRed = true;
  mat.ambientTextureStrength = 0.8;
  mat.metallic = 0.0;
  mat.roughness = 0.94;
  mat.specularIntensity = 0.48;
  mat.environmentIntensity = 0.46;
  mat.maxSimultaneousLights = 3;
  mat.backFaceCulling = true;
  return mat;
}

function makeFoliageMaterial(name, texturePath, scene, tint = new Color3(0.82, 0.90, 0.86)) {
  const mat = new PBRMaterial(name, scene);
  const diffuse = new Texture(texturePath, scene);
  diffuse.hasAlpha = true;
  diffuse.anisotropicFilteringLevel = 4;
  const normal = new Texture('./textures/foliage_normal.png', scene);

  mat.albedoTexture = diffuse;
  mat.albedoColor = tint;
  mat.bumpTexture = normal;
  mat.bumpTexture.level = 0.9;
  mat.useAlphaFromAlbedoTexture = true;
  mat.alphaCutOff = 0.42;
  mat.metallic = 0.0;
  mat.roughness = 0.78;
  mat.specularIntensity = 0.34;
  mat.environmentIntensity = 0.48;
  mat.maxSimultaneousLights = 3;
  mat.backFaceCulling = false;
  mat.twoSidedLighting = true;
  mat.forceDepthWrite = true;
  return mat;
}

export function createForestWorld(scene, reservedSpots = []) {
  const rand = mulberry32(13379);
  const colliders = []; // { x, z, r }
  const foliageInstances = [];

  const oakBarkMat = makeBarkMaterial('oakBarkMat', 'bark_oak', scene, new Color3(0.86, 0.88, 0.92));
  const pineBarkMat = makeBarkMaterial('pineBarkMat', 'bark_pine', scene, new Color3(0.88, 0.84, 0.82));
  const foliageOakMat = makeFoliageMaterial('foliageOakMat', './textures/foliage_oak.png', scene, new Color3(0.72, 0.82, 0.78));
  const foliageDeadMat = makeFoliageMaterial('foliageDeadMat', './textures/foliage_dead.png', scene, new Color3(0.76, 0.74, 0.68));

  // Build 5 distinct hyper-detailed multi-tier branching tree prototypes
  const protoConfigs = [
    {
      id: 'ancientOak',
      barkMat: oakBarkMat,
      leafMat: foliageOakMat,
      seed: 101,
      colRadius: 0.72,
      cfg: {
        height: 13.8,
        baseRadius: 0.68,
        topRadius: 0.09,
        rootCount: 6,
        primaryCount: 7,
        primaryStart: 0.32,
        spread: 0.96,
        leafClustersPerSecondary: 3,
        leafSize: 2.65,
        trunkTwist: 0.19,
        hasLeaves: true,
        crownStyle: 'oak',
      },
    },
    {
      id: 'tallOak',
      barkMat: oakBarkMat,
      leafMat: foliageDeadMat,
      seed: 202,
      colRadius: 0.56,
      cfg: {
        height: 16.2,
        baseRadius: 0.52,
        topRadius: 0.07,
        rootCount: 5,
        primaryCount: 6,
        primaryStart: 0.42,
        spread: 0.82,
        leafClustersPerSecondary: 3,
        leafSize: 2.45,
        trunkTwist: 0.15,
        hasLeaves: true,
        crownStyle: 'tall',
      },
    },
    {
      id: 'mossPine',
      barkMat: pineBarkMat,
      leafMat: foliageOakMat,
      seed: 303,
      colRadius: 0.58,
      cfg: {
        height: 15.0,
        baseRadius: 0.56,
        topRadius: 0.07,
        rootCount: 5,
        primaryCount: 8,
        primaryStart: 0.28,
        spread: 0.88,
        leafClustersPerSecondary: 3,
        leafSize: 2.35,
        trunkTwist: 0.11,
        hasLeaves: true,
        crownStyle: 'pine',
      },
    },
    {
      id: 'deadSnag',
      barkMat: oakBarkMat,
      leafMat: null,
      seed: 404,
      colRadius: 0.48,
      cfg: {
        height: 12.6,
        baseRadius: 0.48,
        topRadius: 0.05,
        rootCount: 5,
        primaryCount: 6,
        primaryStart: 0.34,
        spread: 0.92,
        isDead: true,
        hasLeaves: false,
        trunkTwist: 0.26,
        droopBias: 0.12,
        crownStyle: 'oak',
      },
    },
    {
      id: 'sapling',
      barkMat: pineBarkMat,
      leafMat: foliageDeadMat,
      seed: 505,
      colRadius: 0.28,
      cfg: {
        height: 7.4,
        baseRadius: 0.24,
        topRadius: 0.04,
        rootCount: 4,
        primaryCount: 5,
        primaryStart: 0.36,
        spread: 0.88,
        leafClustersPerSecondary: 2,
        leafSize: 1.85,
        trunkTwist: 0.18,
        hasLeaves: true,
        crownStyle: 'sapling',
      },
    },
  ];

  const protos = protoConfigs.map((p) => {
    const geom = buildTreePrototype(p.cfg, p.seed);
    const barkMesh = bufferToMesh(`proto_${p.id}_bark`, geom.barkBuf, scene, p.barkMat, true);
    let leafMesh = null;
    if (geom.leafBuf) {
      leafMesh = bufferToMesh(`proto_${p.id}_leaves`, geom.leafBuf, scene, p.leafMat, false);
    }
    return { ...p, barkMesh, leafMesh, barkMats: [], leafMats: [] };
  });

  function pushThinMatrix(arr, pos, scaleVec, rotX, rotY, rotZ) {
    const q = Quaternion.RotationYawPitchRoll(rotY, rotX, rotZ);
    const m = Matrix.Compose(scaleVec, q, pos);
    arr.push(m);
  }

  let spawnedTrees = 0;
  function spawnTree(proto, x, z, scale, rotY, leanX = 0, leanZ = 0, isHero = false) {
    const y = getGroundHeight(x, z) - 0.12;
    const pos = new Vector3(x, y, z);
    const scl = new Vector3(scale, scale, scale);
    pushThinMatrix(proto.barkMats, pos, scl, leanX, rotY, leanZ);

    if (proto.leafMesh) {
      if (isHero) {
        const lInst = proto.leafMesh.createInstance(`heroLeaf_${spawnedTrees}`);
        lInst.position.copyFrom(pos);
        lInst.scaling.copyFrom(scl);
        lInst.rotation.set(leanX, rotY, leanZ);
        foliageInstances.push({
          mesh: lInst,
          baseX: leanX,
          baseY: rotY,
          baseZ: leanZ,
          phase: rand() * Math.PI * 2,
          amp: 0.008 + rand() * 0.007,
          speed: 0.65 + rand() * 0.45,
        });
      } else {
        pushThinMatrix(proto.leafMats, pos, scl, leanX, rotY, leanZ);
      }
    }

    colliders.push({ x, z, r: proto.colRadius * scale });
    spawnedTrees++;
  }

  // Hand-placed hero framing trees around spawn clearing (0, 0) looking toward (-0.24, 0.41, 0.88) moon!
  spawnTree(protos[0], -5.8, 9.2, 1.08, 0.8, 0.02, -0.02, true);   // Left foreground Ancient Oak
  spawnTree(protos[2], 6.4, 8.8, 1.02, 2.1, -0.01, 0.02, true);   // Right foreground Mossy Pine
  spawnTree(protos[3], -4.5, 17.8, 1.10, 1.1, 0.04, 0.03, true);  // Twisted dead snag framing moon cleanly!
  spawnTree(protos[1], 5.6, 21.5, 1.04, 4.2, -0.02, 0.01, true);  // Tall Oak framing right of moon
  spawnTree(protos[0], -10.8, 15.5, 1.15, 3.3, 0.01, 0.02, true); // Deeper left oak
  spawnTree(protos[4], 7.8, 14.5, 0.96, 0.4, 0.03, -0.01, true);  // Right mid-story sapling
  spawnTree(protos[0], -8.2, -6.4, 1.05, 5.1, 0, 0, true);
  spawnTree(protos[2], 7.9, -7.2, 0.98, 1.7, 0, 0, true);

  // Scatter dense atmospheric forest across valley (124 richly detailed trees)
  const targetTrees = 124;
  let attempts = 0;
  while (spawnedTrees < targetTrees && attempts < 2200) {
    attempts++;
    const angle = rand() * Math.PI * 2;
    const rad = Math.pow(rand(), 0.62) * (WORLD_RADIUS + 2);
    const x = Math.cos(angle) * rad;
    const z = Math.sin(angle) * rad;

    // Keep player spawn clearing & direct sightline corridor to moon open
    if (Math.hypot(x, z) < 6.4) continue;
    if (z > 0 && z < 16 && Math.abs(x + z * 0.25) < 3.4) continue;

    // Keep ritual lantern spots readable
    let blocked = false;
    for (const s of reservedSpots) {
      if (Math.hypot(x - s.x, z - s.z) < (s.r || 4.0)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    // Natural minimum spacing between trunks
    const minDist = rad < 20 ? 4.6 : 4.2;
    for (const c of colliders) {
      if (Math.hypot(x - c.x, z - c.z) < minDist) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    const roll = rand();
    let proto;
    if (roll < 0.28) proto = protos[0];
    else if (roll < 0.50) proto = protos[1];
    else if (roll < 0.72) proto = protos[2];
    else if (roll < 0.86) proto = protos[3];
    else proto = protos[4];

    const scale = 0.78 + rand() * 0.52;
    spawnTree(
      proto,
      x,
      z,
      scale,
      rand() * Math.PI * 2,
      (rand() - 0.5) * 0.09,
      (rand() - 0.5) * 0.09,
      false
    );
  }

  // Upload all tree matrices as single GPU thinInstance buffers (~9 draw calls!)
  function applyThinMatrices(mesh, mats) {
    if (!mesh) return;
    if (mats.length === 0) {
      mesh.setEnabled(false);
      return;
    }
    const buf = new Float32Array(mats.length * 16);
    for (let i = 0; i < mats.length; i++) {
      mats[i].copyToArray(buf, i * 16);
    }
    mesh.thinInstanceSetBuffer('matrix', buf, 16, true);
    mesh.thinInstanceRefreshBoundingInfo(false);
    mesh.freezeWorldMatrix();
    mesh.alwaysSelectAsActiveMesh = true;
  }

  protos.forEach((p) => {
    applyThinMatrices(p.barkMesh, p.barkMats);
    if (p.leafMesh) {
      if (p.leafMats.length > 0) {
        applyThinMatrices(p.leafMesh, p.leafMats);
      } else {
        p.leafMesh.setEnabled(false);
      }
    }
  });

  // ---- Forest Props: Mossy Boulders, Fallen Logs, Fern/Grass Undergrowth ----
  const rockMat = new PBRMaterial('rockMat', scene);
  const rockAlb = new Texture('./textures/bark_oak_albedo.jpg', scene);
  const rockNrm = new Texture('./textures/bark_oak_normal.png', scene);
  rockMat.albedoTexture = rockAlb;
  rockMat.albedoColor = new Color3(0.48, 0.52, 0.55);
  rockMat.bumpTexture = rockNrm;
  rockMat.bumpTexture.level = 1.2;
  rockMat.metallic = 0.0;
  rockMat.roughness = 0.9;
  rockMat.specularIntensity = 0.35;
  rockMat.maxSimultaneousLights = 3;

  const rockBuf = createBufferSet(true);
  const rockBase = Mesh.CreateIcoSphere('tmpRock', { radius: 1, subdivisions: 2 }, scene);
  const rPos = rockBase.getVerticesData('position');
  const rInd = rockBase.getIndices();
  const rUv = [];
  for (let i = 0; i < rPos.length; i += 3) {
    let x = rPos[i];
    let y = rPos[i + 1];
    let z = rPos[i + 2];
    const d = 0.78 + 0.24 * Math.sin(x * 3.1 + y * 2.4) * Math.cos(z * 2.9 - x * 1.6);
    x *= d * 1.15;
    y *= d * 0.72;
    z *= d;
    rockBuf.positions.push(x, y, z);
    rUv.push(x * 0.6 + 0.5, z * 0.6 + y * 0.4 + 0.5);
    const ao = Math.max(0.45, Math.min(1, 0.58 + y * 0.48));
    rockBuf.colors.push(ao * 0.85, ao * 0.92, ao * 0.88, 1);
  }
  rockBuf.uvs = rUv;
  rockBuf.indices = Array.from(rInd);
  VertexData.ComputeNormals(rockBuf.positions, rockBuf.indices, rockBuf.normals);
  rockBase.dispose();

  const rockProto = bufferToMesh('proto_rock', rockBuf, scene, rockMat, true);
  const rockMats = [];
  for (let i = 0; i < 42; i++) {
    const a = rand() * Math.PI * 2;
    const r = 6 + rand() * (WORLD_RADIUS - 8);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = getGroundHeight(x, z);
    const sx = 0.55 + rand() * 1.1;
    const sy = 0.45 + rand() * 0.65;
    const sz = 0.55 + rand() * 0.95;
    pushThinMatrix(rockMats, new Vector3(x, y + sy * 0.22, z), new Vector3(sx, sy, sz), rand() * 0.3, rand() * Math.PI * 2, rand() * 0.3);
    if (sx > 0.95) colliders.push({ x, z, r: Math.max(sx, sz) * 0.68 });
  }
  applyThinMatrices(rockProto, rockMats);

  // Fallen mossy dead logs
  const logBuf = createBufferSet(true);
  const logPts = [
    new Vector3(-2.6, 0.14, 0),
    new Vector3(-0.9, 0.22, 0.18),
    new Vector3(0.8, 0.18, -0.14),
    new Vector3(2.7, 0.1, 0.08),
  ];
  addTube(logBuf, logPts, [0.34, 0.3, 0.27, 0.2], 7, {
    uTiles: 2,
    vScale: 0.5,
    gnarl: 0.14,
    seed: 91,
    baseColor: [0.68, 0.72, 0.62],
    tipColor: [0.58, 0.62, 0.54],
    capEnd: true,
  });
  const stubPts = [new Vector3(-0.2, 0.26, 0.08), new Vector3(0.35, 0.85, 0.58), new Vector3(0.6, 1.15, 0.72)];
  addTube(logBuf, stubPts, [0.12, 0.07, 0.02], 4, { uTiles: 1, vScale: 0.8, capEnd: true });
  const logProto = bufferToMesh('proto_log', logBuf, scene, oakBarkMat, true);
  const logMats = [];

  for (let i = 0; i < 18; i++) {
    const a = rand() * Math.PI * 2;
    const r = 7 + rand() * (WORLD_RADIUS - 14);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.hypot(x, z) < 7) continue;
    const nrm = getGroundNormal(x, z);
    const y = getGroundHeight(x, z) + 0.04;
    const s = 0.8 + rand() * 0.65;
    pushThinMatrix(logMats, new Vector3(x, y, z), new Vector3(s, s, s), nrm.z * 0.5, rand() * Math.PI * 2, -nrm.x * 0.5);
  }
  applyThinMatrices(logProto, logMats);

  // Dense Ground Ferns & Forest Grass Tufts (crossed cupped cards using undergrowth.png)
  const grassMat = new PBRMaterial('grassMat', scene);
  const grassTex = new Texture('./textures/undergrowth.png', scene);
  grassTex.hasAlpha = true;
  grassMat.albedoTexture = grassTex;
  grassMat.useAlphaFromAlbedoTexture = true;
  grassMat.alphaCutOff = 0.35;
  grassMat.albedoColor = new Color3(0.70, 0.82, 0.72);
  grassMat.metallic = 0.0;
  grassMat.roughness = 0.88;
  grassMat.backFaceCulling = false;
  grassMat.twoSidedLighting = true;
  grassMat.environmentIntensity = 0.38;
  grassMat.maxSimultaneousLights = 3;

  const tuftBuf = createBufferSet(true);
  for (let p = 0; p < 3; p++) {
    const ang = (p / 3) * Math.PI;
    const dx = Math.cos(ang) * 0.78;
    const dz = Math.sin(ang) * 0.78;
    const h = 0.92 + (p % 2) * 0.14;
    const b = tuftBuf.positions.length / 3;
    tuftBuf.positions.push(
      -dx, -0.05, -dz,
      dx, -0.05, dz,
      -dx * 1.15, h, -dz * 1.15,
      dx * 1.15, h, dz * 1.15
    );
    tuftBuf.normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    tuftBuf.uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
    tuftBuf.colors.push(0.55, 0.58, 0.55, 1, 0.55, 0.58, 0.55, 1, 0.95, 0.98, 0.95, 1, 0.95, 0.98, 0.95, 1);
    tuftBuf.indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const tuftProto = bufferToMesh('proto_fern', tuftBuf, scene, grassMat, false);
  const fernMats = [];

  for (let i = 0; i < 220; i++) {
    let x, z;
    if (i < 110 && colliders.length > 0) {
      const host = colliders[Math.floor(rand() * Math.min(colliders.length, 85))];
      const a = rand() * Math.PI * 2;
      const d = host.r + 0.45 + rand() * 2.2;
      x = host.x + Math.cos(a) * d;
      z = host.z + Math.sin(a) * d;
    } else {
      const a = rand() * Math.PI * 2;
      const r = 2.8 + rand() * (WORLD_RADIUS - 6);
      x = Math.cos(a) * r;
      z = Math.sin(a) * r;
    }
    const y = getGroundHeight(x, z);
    const s = 0.65 + rand() * 0.85;
    pushThinMatrix(fernMats, new Vector3(x, y, z), new Vector3(s, s * (0.78 + rand() * 0.45), s), 0, rand() * Math.PI * 2, 0);
  }
  applyThinMatrices(tuftProto, fernMats);

  return {
    colliders,
    treeCount: spawnedTrees,
    update(timeSec) {
      // Gentle living nocturnal wind swaying hero leaf crowns
      for (let i = 0; i < foliageInstances.length; i++) {
        const fi = foliageInstances[i];
        const w = Math.sin(timeSec * fi.speed + fi.phase);
        fi.mesh.rotation.z = fi.baseZ + w * fi.amp;
        fi.mesh.rotation.x = fi.baseX + Math.cos(timeSec * fi.speed * 0.7 + fi.phase) * fi.amp * 0.65;
      }
    },
  };
}
