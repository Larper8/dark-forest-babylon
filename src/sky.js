import {
  MeshBuilder,
  ShaderMaterial,
  StandardMaterial,
  Texture,
  Vector3,
  Color3,
  Effect,
  Constants,
  DirectionalLight,
  HemisphericLight,
} from '@babylonjs/core';

export function createNightSkyAndMoon(scene, glowLayer) {
  // Moon positioned in front-upper-right of initial title camera view so player immediately sees it through tree branches
  const moonDir = new Vector3(-0.24, 0.41, 0.88).normalize();
  const skyRadius = 210;

  Effect.ShadersStore['nightSkyVertexShader'] = `
    precision highp float;
    attribute vec3 position;
    uniform mat4 worldViewProjection;
    varying vec3 vWorldDir;
    void main() {
      vWorldDir = normalize(position);
      gl_Position = worldViewProjection * vec4(position, 1.0);
    }
  `;

  Effect.ShadersStore['nightSkyFragmentShader'] = `
    precision highp float;
    varying vec3 vWorldDir;
    uniform float uTime;
    uniform vec3 uMoonDir;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.52;
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 5; i++) {
        v += a * noise(p);
        p = rot * p * 2.05 + vec2(13.7, 7.3);
        a *= 0.5;
      }
      return v;
    }

    void main() {
      vec3 dir = normalize(vWorldDir);
      float elev = clamp(dir.y, -0.2, 1.0);
      float horizonT = smoothstep(-0.04, 0.52, elev);

      // Eerie deep midnight sky gradient (cold blue-slate horizon -> ink zenith)
      vec3 zenithCol = vec3(0.015, 0.025, 0.055);
      vec3 midCol    = vec3(0.038, 0.062, 0.115);
      vec3 horizonCol= vec3(0.078, 0.108, 0.165);
      vec3 col = mix(horizonCol, midCol, smoothstep(-0.02, 0.24, elev));
      col = mix(col, zenithCol, horizonT);

      // Soft broad atmospheric moonlight scattering & corona halo
      float moonDot = max(dot(dir, normalize(uMoonDir)), 0.0);
      float haloWide = pow(moonDot, 5.5) * 0.36;
      float haloMid  = pow(moonDot, 26.0) * 0.42;
      float haloCore = pow(moonDot, 140.0) * 0.22;
      col += vec3(0.42, 0.56, 0.82) * haloWide;
      col += vec3(0.62, 0.76, 0.96) * haloMid;
      col += vec3(0.78, 0.86, 0.98) * haloCore;

      // Crisp stars twinkling in sky breaks above horizon
      if (dir.y > 0.02) {
        vec2 starUv = dir.xz / (dir.y + 0.35) * 58.0;
        vec2 cell = floor(starUv);
        vec2 local = fract(starUv) - 0.5;
        float rnd = hash(cell);
        if (rnd > 0.972) {
          float dist = length(local);
          float twinkle = 0.65 + 0.35 * sin(uTime * (1.2 + rnd * 3.0) + rnd * 90.0);
          float star = smoothstep(0.14, 0.01, dist) * twinkle * smoothstep(0.02, 0.2, dir.y);
          // Fade stars slightly near moon glare
          star *= (1.0 - smoothstep(0.85, 0.995, moonDot) * 0.85);
          col += vec3(0.75, 0.84, 1.0) * star * 0.9;
        }
      }

      // Two-layer animated drifting storm clouds with silver-lined moonlight edges
      if (dir.y > -0.02) {
        float proj = 1.0 / (max(dir.y, 0.0) + 0.22);
        vec2 uv1 = dir.xz * proj * 0.85 + vec2(uTime * 0.018, uTime * 0.008);
        vec2 uv2 = dir.xz * proj * 1.65 + vec2(-uTime * 0.011, uTime * 0.024);

        float n1 = fbm(uv1);
        float n2 = fbm(uv2 + vec2(n1 * 0.8, -n1 * 0.5));
        float cloudRaw = n1 * 0.62 + n2 * 0.48;

        // Open a subtle brooding clearing near the moon so the lunar disk stays visible and dramatic
        float moonGap = smoothstep(0.955, 0.999, moonDot) * 0.22;
        float density = smoothstep(0.42, 0.78, cloudRaw - moonGap);
        float horizonFade = smoothstep(-0.02, 0.14, dir.y);
        density *= horizonFade;

        // Cloud optical thickness shading + bright silver-blue rim near moon
        float lightSample = fbm(uv1 + normalize(uMoonDir.xz + vec2(0.001)) * 0.14);
        float edgeRim = clamp((cloudRaw - lightSample) * 3.0 + 0.35, 0.0, 1.0);
        float scatter = pow(moonDot, 4.0) * 0.75 + pow(moonDot, 22.0) * 0.85;

        vec3 cloudDark  = vec3(0.032, 0.044, 0.072);
        vec3 cloudLight = vec3(0.24, 0.32, 0.46);
        vec3 cloudRim   = vec3(0.66, 0.78, 0.95);

        vec3 cloudCol = mix(cloudDark, cloudLight, clamp(edgeRim * 0.65 + (1.0 - density) * 0.45, 0.0, 1.0));
        cloudCol += cloudRim * scatter * (1.0 - density * 0.58) * 0.65;

        col = mix(col, cloudCol, density * 0.86);
      }

      // Ground fog mist transition right below horizon
      float lowFog = smoothstep(0.14, -0.05, dir.y);
      col = mix(col, vec3(0.045, 0.062, 0.095), lowFog * 0.92);

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const skyDome = MeshBuilder.CreateSphere(
    'nightSkyDome',
    { diameter: skyRadius * 2, segments: 32, sideOrientation: 1 /* BACKSIDE */ },
    scene
  );
  skyDome.infiniteDistance = true;
  skyDome.isPickable = false;

  const skyMat = new ShaderMaterial(
    'nightSkyMat',
    scene,
    { vertex: 'nightSky', fragment: 'nightSky' },
    {
      attributes: ['position'],
      uniforms: ['worldViewProjection', 'uTime', 'uMoonDir'],
      needAlphaBlending: false,
    }
  );
  skyMat.backFaceCulling = false;
  skyMat.disableDepthWrite = true;
  skyMat.setFloat('uTime', 0);
  skyMat.setVector3('uMoonDir', moonDir);
  skyDome.material = skyMat;
  skyDome.renderingGroupId = 0;
  skyDome.alphaIndex = 0;

  // Dedicated high-resolution glowing Full Moon disk aligned with moonDir
  const moonDist = 178;
  const moonPos = moonDir.scale(moonDist);

  const moonDisk = MeshBuilder.CreatePlane('moonDisk', { size: 28 }, scene);
  moonDisk.position.copyFrom(moonPos);
  moonDisk.billboardMode = 7; // BILLBOARDMODE_ALL
  moonDisk.infiniteDistance = true;
  moonDisk.isPickable = false;
  moonDisk.renderingGroupId = 0;
  moonDisk.alphaIndex = 2;

  const moonTex = new Texture('./textures/moon_disk.png', scene);
  const moonMat = new StandardMaterial('moonMat', scene);
  moonMat.diffuseTexture = moonTex;
  moonMat.diffuseTexture.hasAlpha = true;
  moonMat.useAlphaFromDiffuseTexture = true;
  moonMat.emissiveTexture = moonTex;
  moonMat.emissiveColor = new Color3(0.84, 0.89, 0.98);
  moonMat.diffuseColor = Color3.Black();
  moonMat.specularColor = Color3.Black();
  moonMat.disableLighting = true;
  moonMat.disableDepthWrite = true;
  moonMat.fogEnabled = false;
  moonMat.backFaceCulling = false;
  moonDisk.material = moonMat;

  // Soft outer luminous halo corona plane behind moon
  const haloCanvas = document.createElement('canvas');
  haloCanvas.width = 256;
  haloCanvas.height = 256;
  const hctx = haloCanvas.getContext('2d');
  const grad = hctx.createRadialGradient(128, 128, 22, 128, 128, 126);
  grad.addColorStop(0.0, 'rgba(186, 208, 245, 0.42)');
  grad.addColorStop(0.28, 'rgba(128, 160, 218, 0.22)');
  grad.addColorStop(0.60, 'rgba(62, 94, 152, 0.08)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  hctx.fillStyle = grad;
  hctx.fillRect(0, 0, 256, 256);

  const haloTex = new Texture(haloCanvas.toDataURL('image/png'), scene);
  const moonHalo = MeshBuilder.CreatePlane('moonHalo', { size: 74 }, scene);
  moonHalo.position.copyFrom(moonDir.scale(moonDist + 4));
  moonHalo.billboardMode = 7;
  moonHalo.infiniteDistance = true;
  moonHalo.isPickable = false;
  moonHalo.renderingGroupId = 0;
  moonHalo.alphaIndex = 1;

  const haloMat = new StandardMaterial('moonHaloMat', scene);
  haloMat.emissiveTexture = haloTex;
  haloMat.opacityTexture = haloTex;
  haloMat.diffuseColor = Color3.Black();
  haloMat.specularColor = Color3.Black();
  haloMat.disableLighting = true;
  haloMat.disableDepthWrite = true;
  haloMat.fogEnabled = false;
  haloMat.alphaMode = Constants.ALPHA_ADD;
  moonHalo.material = haloMat;

  // Thin wispy drifting cloud veil planes drifting slowly *in front* of the moon for real depth!
  const veilCanvas = document.createElement('canvas');
  veilCanvas.width = 512;
  veilCanvas.height = 256;
  const vctx = veilCanvas.getContext('2d');
  vctx.clearRect(0, 0, 512, 256);
  for (let i = 0; i < 42; i++) {
    const cx = Math.random() * 512;
    const cy = 60 + Math.random() * 140;
    const rx = 38 + Math.random() * 88;
    const ry = 14 + Math.random() * 34;
    const g = vctx.createRadialGradient(cx, cy, 4, cx, cy, rx);
    g.addColorStop(0, `rgba(110, 134, 174, ${(0.045 + Math.random() * 0.055).toFixed(3)})`);
    g.addColorStop(1, 'rgba(30, 44, 68, 0)');
    vctx.save();
    vctx.translate(cx, cy);
    vctx.scale(1, ry / rx);
    vctx.fillStyle = g;
    vctx.beginPath();
    vctx.arc(0, 0, rx, 0, Math.PI * 2);
    vctx.fill();
    vctx.restore();
  }
  const veilTex = new Texture(veilCanvas.toDataURL('image/png'), scene);
  veilTex.wrapU = Texture.WRAP_ADDRESSMODE;
  veilTex.wrapV = Texture.CLAMP_ADDRESSMODE;

  const moonVeil = MeshBuilder.CreatePlane('moonVeil', { width: 92, height: 48 }, scene);
  moonVeil.position.copyFrom(moonDir.scale(moonDist - 6));
  moonVeil.billboardMode = 7;
  moonVeil.infiniteDistance = true;
  moonVeil.isPickable = false;
  moonVeil.renderingGroupId = 0;
  moonVeil.alphaIndex = 3;

  const veilMat = new StandardMaterial('moonVeilMat', scene);
  veilMat.emissiveTexture = veilTex;
  veilMat.opacityTexture = veilTex;
  veilMat.emissiveColor = new Color3(0.55, 0.68, 0.88);
  veilMat.diffuseColor = Color3.Black();
  veilMat.specularColor = Color3.Black();
  veilMat.disableLighting = true;
  veilMat.disableDepthWrite = true;
  veilMat.fogEnabled = false;
  veilMat.alpha = 0.62;
  moonVeil.material = veilMat;

  if (glowLayer) {
    glowLayer.addIncludedOnlyMesh(moonDisk);
  }

  // Primary cool silvery-blue moonlight directional light aligned directly from the moon!
  const moonLight = new DirectionalLight('moonLight', moonDir.scale(-1), scene);
  moonLight.position = moonDir.scale(70);
  moonLight.diffuse = new Color3(0.58, 0.72, 0.96);
  moonLight.specular = new Color3(0.42, 0.54, 0.76);
  moonLight.intensity = 1.15;

  // Cold nocturnal ambient sky/ground fill so detailed bark crevices stay readable yet dark & eerie
  const hemiLight = new HemisphericLight('hemiLight', new Vector3(0, 1, 0), scene);
  hemiLight.diffuse = new Color3(0.28, 0.38, 0.56);
  hemiLight.groundColor = new Color3(0.08, 0.11, 0.16);
  hemiLight.specular = new Color3(0.14, 0.19, 0.26);
  hemiLight.intensity = 0.85;

  return {
    moonDir,
    moonLight,
    hemiLight,
    skyDome,
    moonDisk,
    moonHalo,
    moonVeil,
    update(timeSec) {
      skyMat.setFloat('uTime', timeSec);
      veilTex.uOffset = (timeSec * 0.0085) % 1;
    },
  };
}
