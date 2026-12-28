import {
  Engine,
  Scene,
  UniversalCamera,
  Vector3,
  Color3,
  Color4,
  SpotLight,
  PointLight,
  MeshBuilder,
  StandardMaterial,
  PBRMaterial,
  ParticleSystem,
  Texture,
  GlowLayer,
  TransformNode,
  ImageProcessingConfiguration,
} from '@babylonjs/core';
import { createTerrain, getGroundHeight, WORLD_RADIUS } from './terrain.js';
import { createNightSkyAndMoon } from './sky.js';
import { createForestWorld } from './trees.js';
import { ForestAudio } from './audio.js';

const TOTAL_LANTERNS = 5;
const PLAYER_EYE_HEIGHT = 1.68;
const PLAYER_RADIUS = 0.42;

function createSoftSpriteTexture(scene, innerAlpha = 0.85, r = 180, g = 200, b = 230, size = 128) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / (half * 0.88);
      const dy = (y + 0.5 - half) / (half * 0.88);
      const d = Math.hypot(dx, dy);
      const t = Math.max(0, 1 - d);
      const a = t * t * (3 - 2 * t) * t * innerAlpha; // silky smooth C2 falloff to 0 well before edge
      const idx = (y * size + x) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
      img.data[idx + 3] = Math.round(Math.max(0, Math.min(255, a * 255)));
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new Texture(c.toDataURL('image/png'), scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

export class DarkForestGame {
  constructor(canvas, ui) {
    this.canvas = canvas;
    this.ui = ui;
    this.audio = new ForestAudio();

    this.state = 'loading'; // 'loading' | 'title' | 'playing' | 'paused' | 'won' | 'lost'
    this.elapsed = 0;
    this.playTime = 0;

    // Player physics & look
    this.yaw = -0.22; // face toward moon corridor
    this.pitch = 0.14;
    this.playerPos = new Vector3(0, getGroundHeight(0, 0) + PLAYER_EYE_HEIGHT, -2.5);
    this.bobPhase = 0;
    this.lastStepSign = 1;
    this.flashlightOn = true;
    this.battery = 1.0;
    this.stamina = 1.0;
    this.sprinting = false;
    this.sprintToggle = false;
    this.collectedCount = 0;
    this.dangerLevel = 0;
    this.nearbyLantern = null;
    this.toastTimer = 0;

    // Input state
    this.moveInput = { x: 0, y: 0 };
    this.keys = new Set();
    this.joyPointerId = null;
    this.joyOrigin = { x: 0, y: 0 };
    this.lookPointerId = null;
    this.lookLast = { x: 0, y: 0 };
    this.mouseDragging = false;
    this.mouseLast = { x: 0, y: 0 };

    // Entity state
    this.entityPos = new Vector3(24, 0, 26);
    this.entityStunTimer = 0;
    this.entityPhase = 0;

    this.init();
  }

  async init() {
    this.engine = new Engine(this.canvas, true, {
      preserveDrawingBuffer: false,
      stencil: false,
      powerPreference: 'high-performance',
      adaptToDeviceRatio: true,
    });
    // Clamp resolution slightly on ultra-high-DPR mobile screens for silky smooth FPS
    const maxDpr = 1.65;
    this.engine.setHardwareScalingLevel(Math.max(1 / maxDpr, 1 / (window.devicePixelRatio || 1)));

    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.025, 0.036, 0.062, 1);
    this.scene.ambientColor = new Color3(0.08, 0.11, 0.17);

    // Rich nocturnal blue-slate exponential fog creating haunting layered silhouettes
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogDensity = 0.032;
    this.scene.fogColor = new Color3(0.048, 0.068, 0.106);

    // Filmic nocturnal tone mapping & crisp contrast
    this.scene.imageProcessingConfiguration.toneMappingEnabled = true;
    this.scene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    this.scene.imageProcessingConfiguration.exposure = 1.38;
    this.scene.imageProcessingConfiguration.contrast = 1.16;

    // Subtle bloom glow for glowing full moon, lanterns, and Shadow Watcher eyes (mobile-optimized 256px buffer)
    this.glowLayer = new GlowLayer('glowLayer', this.scene, {
      mainTextureFixedSize: 256,
      blurKernelSize: 16,
    });
    this.glowLayer.intensity = 0.68;

    // First-person camera (FOV tuned slightly wider for mobile portrait/landscape comfort)
    this.camera = new UniversalCamera('playerCam', this.playerPos.clone(), this.scene);
    this.camera.minZ = 0.15;
    this.camera.maxZ = 320;
    this.camera.fov = 1.02;
    this.camera.inertia = 0;
    this.scene.activeCamera = this.camera;

    // Build Sky, Drifting Clouds, and Glowing Cratered Moon (creates moonLight + hemiLight first!)
    this.sky = createNightSkyAndMoon(this.scene, this.glowLayer);

    // Handheld flashlight attached with subtle organic lag
    this.flashlight = new SpotLight(
      'flashlight',
      this.playerPos.clone(),
      new Vector3(0, 0, 1),
      Math.PI / 3.15,
      1.55,
      this.scene
    );
    this.flashlight.diffuse = new Color3(1.0, 0.94, 0.80);
    this.flashlight.specular = new Color3(1.0, 0.96, 0.88);
    this.flashlight.intensity = 12.0;
    this.flashlight.range = 44;
    this.flashlightDir = new Vector3(-0.2, 0, 0.98).normalize();
    this.flashlightPos = this.playerPos.clone();

    // Build undulating PBR forest terrain
    createTerrain(this.scene);

    // Choose 5 scenic ritual lantern spots around the dark forest (1 right along the starting view!)
    this.lanternSpots = [
      { x: -1.8, z: 12.8, r: 4.5 },  // Visible eerie beacon ahead under moonlit clearing!
      { x: -21.5, z: 16.0, r: 4.8 },
      { x: 20.5, z: 19.5, r: 4.8 },
      { x: 23.0, z: -18.5, r: 4.8 },
      { x: -19.0, z: -22.5, r: 4.8 },
    ];

    // Build rich procedural multi-tier branching forest with oak/pine bark & foliage clusters
    this.forest = createForestWorld(this.scene, this.lanternSpots);

    // Build lanterns, Shadow Watcher, drifting ground mist & fireflies
    this.buildLanterns();
    this.buildShadowWatcher();
    this.buildAtmosphereParticles();

    // Bind controls & UI
    this.bindInputs();
    this.bindUI();

    this.loopPaused = false;
    // Expose tiny helper for camera checks & deterministic verification
    window.__forestDebug = {
      setView: (x, y, z, yaw, pitch, mode = 'playing') => {
        if (mode) this.state = mode;
        this.playerPos.set(x, y, z);
        this.yaw = yaw;
        this.pitch = pitch;
        this.applyCameraTransform(0, true);
        this.scene.render();
      },
      setFlashlight: (on) => {
        this.flashlightOn = on;
        this.flashlight.intensity = on ? 12.0 : 0;
        this.scene.render();
      },
      setLoopPaused: (paused) => {
        this.loopPaused = paused;
      },
      renderOnce: () => {
        this.tick(0.016);
        this.scene.render();
      },
      getStats: () => ({
        state: this.state,
        fps: Math.round(this.engine.getFps()),
        trees: this.forest.treeCount,
        lanterns: this.collectedCount,
        activeMeshes: this.scene.getActiveMeshes().length,
      }),
    };

    // Resize listener
    window.addEventListener('resize', () => this.engine.resize());

    // Wait briefly until textures upload so first rendered frame is lush
    this.scene.executeWhenReady(() => {
      this.ui.loadingOverlay.classList.add('hidden');
      this.state = 'title';
      this.updateHUD();
    });

    this.engine.runRenderLoop(() => {
      if (this.loopPaused) return;
      const dt = Math.min(0.05, this.engine.getDeltaTime() / 1000);
      this.tick(dt);
      this.scene.render();
    });
  }

  buildLanterns() {
    this.lanterns = [];
    const woodMat = new PBRMaterial('postWoodMat', this.scene);
    woodMat.albedoColor = new Color3(0.18, 0.14, 0.11);
    woodMat.roughness = 0.92;
    woodMat.metallic = 0.0;

    const ironMat = new PBRMaterial('ironMat', this.scene);
    ironMat.albedoColor = new Color3(0.16, 0.17, 0.19);
    ironMat.roughness = 0.55;
    ironMat.metallic = 0.72;

    const glowMat = new StandardMaterial('lanternCoreMat', this.scene);
    glowMat.emissiveColor = new Color3(1.0, 0.66, 0.24);
    glowMat.diffuseColor = new Color3(1.0, 0.75, 0.35);
    glowMat.disableLighting = true;

    const emberTex = createSoftSpriteTexture(this.scene, 0.95, 255, 175, 78);

    this.lanternSpots.forEach((spot, i) => {
      const root = new TransformNode(`lanternRoot_${i}`, this.scene);
      const gy = getGroundHeight(spot.x, spot.z);
      root.position.set(spot.x, gy, spot.z);

      // Weathered wooden shrine post
      const post = MeshBuilder.CreateCylinder(`lPost_${i}`, { height: 1.9, diameterTop: 0.11, diameterBottom: 0.16, tessellation: 6 }, this.scene);
      post.position.y = 0.9;
      post.material = woodMat;
      post.parent = root;

      // Short cross arm
      const arm = MeshBuilder.CreateBox(`lArm_${i}`, { width: 0.62, height: 0.08, depth: 0.08 }, this.scene);
      arm.position.set(0.24, 1.72, 0);
      arm.material = woodMat;
      arm.parent = root;

      // Lantern swing pivot
      const lanternPivot = new TransformNode(`lPivot_${i}`, this.scene);
      lanternPivot.position.set(0.46, 1.66, 0);
      lanternPivot.parent = root;

      // Iron cap & base
      const cap = MeshBuilder.CreateCylinder(`lCap_${i}`, { height: 0.1, diameterTop: 0.06, diameterBottom: 0.32, tessellation: 6 }, this.scene);
      cap.position.y = -0.14;
      cap.material = ironMat;
      cap.parent = lanternPivot;

      const base = MeshBuilder.CreateCylinder(`lBase_${i}`, { height: 0.08, diameterTop: 0.26, diameterBottom: 0.22, tessellation: 6 }, this.scene);
      base.position.y = -0.46;
      base.material = ironMat;
      base.parent = lanternPivot;

      // Glowing amber core
      const core = MeshBuilder.CreateCylinder(`lCore_${i}`, { height: 0.28, diameter: 0.19, tessellation: 8 }, this.scene);
      core.position.y = -0.3;
      core.material = glowMat;
      core.parent = lanternPivot;
      this.glowLayer.addIncludedOnlyMesh(core);

      // Tall faint beacon light illuminating surrounding oak bark & forest floor!
      const light = new PointLight(`lLight_${i}`, new Vector3(spot.x + 0.46, gy + 1.4, spot.z), this.scene);
      light.diffuse = new Color3(1.0, 0.64, 0.26);
      light.specular = new Color3(1.0, 0.72, 0.36);
      light.intensity = 6.2;
      light.range = 17;

      // Rising warm ember sparks
      const embers = new ParticleSystem(`lEmbers_${i}`, 22, this.scene);
      embers.particleTexture = emberTex;
      embers.emitter = new Vector3(spot.x + 0.46, gy + 1.35, spot.z);
      embers.minEmitBox = new Vector3(-0.1, -0.05, -0.1);
      embers.maxEmitBox = new Vector3(0.1, 0.05, 0.1);
      embers.color1 = new Color4(1.0, 0.75, 0.3, 0.9);
      embers.color2 = new Color4(1.0, 0.42, 0.12, 0.6);
      embers.colorDead = new Color4(0.3, 0.08, 0.02, 0);
      embers.minSize = 0.04;
      embers.maxSize = 0.09;
      embers.minLifeTime = 0.9;
      embers.maxLifeTime = 2.0;
      embers.emitRate = 9;
      embers.direction1 = new Vector3(-0.2, 0.7, -0.2);
      embers.direction2 = new Vector3(0.2, 1.3, 0.2);
      embers.gravity = new Vector3(0, 0.2, 0);
      embers.start();

      this.lanterns.push({
        index: i,
        pos: new Vector3(spot.x + 0.46, gy + 1.35, spot.z),
        root,
        pivot: lanternPivot,
        core,
        light,
        embers,
        collected: false,
        phase: i * 1.4,
      });
    });
  }

  buildShadowWatcher() {
    this.entity = new TransformNode('shadowWatcher', this.scene);
    const bodyMat = new StandardMaterial('shadowBodyMat', this.scene);
    bodyMat.diffuseColor = new Color3(0.018, 0.022, 0.032);
    bodyMat.specularColor = new Color3(0.04, 0.05, 0.08);
    bodyMat.emissiveColor = new Color3(0.008, 0.01, 0.018);

    const torso = MeshBuilder.CreateCylinder('eTorso', { height: 2.35, diameterTop: 0.48, diameterBottom: 0.72, tessellation: 7 }, this.scene);
    torso.position.y = 1.25;
    torso.material = bodyMat;
    torso.parent = this.entity;

    const head = MeshBuilder.CreateSphere('eHead', { diameter: 0.44, segments: 8 }, this.scene);
    head.position.y = 2.55;
    head.scaling.set(0.85, 1.18, 0.9);
    head.material = bodyMat;
    head.parent = this.entity;

    // Eerie antler-like branch horns echoing the gnarled forest!
    for (const side of [-1, 1]) {
      const horn = MeshBuilder.CreateCylinder(`eHorn_${side}`, { height: 1.05, diameterTop: 0.02, diameterBottom: 0.09, tessellation: 5 }, this.scene);
      horn.position.set(side * 0.26, 3.05, 0);
      horn.rotation.z = -side * 0.42;
      horn.material = bodyMat;
      horn.parent = this.entity;

      const tine = MeshBuilder.CreateCylinder(`eTine_${side}`, { height: 0.48, diameterTop: 0.015, diameterBottom: 0.045, tessellation: 4 }, this.scene);
      tine.position.set(side * 0.46, 3.22, 0.08);
      tine.rotation.set(0.3, 0, -side * 0.85);
      tine.material = bodyMat;
      tine.parent = this.entity;
    }

    // Two gaunt long arms hanging near knees
    for (const side of [-1, 1]) {
      const arm = MeshBuilder.CreateCylinder(`eArm_${side}`, { height: 1.75, diameterTop: 0.14, diameterBottom: 0.07, tessellation: 5 }, this.scene);
      arm.position.set(side * 0.42, 1.55, 0.05);
      arm.rotation.z = side * 0.1;
      arm.material = bodyMat;
      arm.parent = this.entity;
    }

    // Piercing pale glowing eyes visible inside dense night fog
    const eyeMat = new StandardMaterial('eEyeMat', this.scene);
    eyeMat.emissiveColor = new Color3(0.92, 0.96, 1.0);
    eyeMat.disableLighting = true;

    for (const side of [-1, 1]) {
      const eye = MeshBuilder.CreateSphere(`eEye_${side}`, { diameter: 0.065, segments: 6 }, this.scene);
      eye.position.set(side * 0.085, 2.58, 0.19);
      eye.material = eyeMat;
      eye.parent = this.entity;
      this.glowLayer.addIncludedOnlyMesh(eye);
    }

    this.entity.position.copyFrom(this.entityPos);
  }

  buildAtmosphereParticles() {
    // Low drifting eerie ground fog wisps hugging the forest floor (standard alpha blend — zero cyan additive glare!)
    const mistTex = createSoftSpriteTexture(this.scene, 0.55, 130, 152, 188, 128);
    this.mistSystem = new ParticleSystem('groundMist', 64, this.scene);
    this.mistSystem.particleTexture = mistTex;
    this.mistSystem.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.mistSystem.emitter = this.playerPos;
    this.mistSystem.minEmitBox = new Vector3(-22, -1.65, -22);
    this.mistSystem.maxEmitBox = new Vector3(22, -0.85, 22);
    this.mistSystem.color1 = new Color4(0.32, 0.42, 0.58, 0.085);
    this.mistSystem.color2 = new Color4(0.24, 0.32, 0.46, 0.055);
    this.mistSystem.colorDead = new Color4(0.18, 0.24, 0.34, 0.0);
    this.mistSystem.minSize = 3.2;
    this.mistSystem.maxSize = 6.2;
    this.mistSystem.minLifeTime = 6.5;
    this.mistSystem.maxLifeTime = 12.0;
    this.mistSystem.emitRate = 7;
    this.mistSystem.direction1 = new Vector3(-0.32, 0.01, -0.2);
    this.mistSystem.direction2 = new Vector3(0.42, 0.04, 0.32);
    this.mistSystem.minEmitPower = 0.18;
    this.mistSystem.maxEmitPower = 0.48;
    this.mistSystem.preWarmCycles = 35;
    this.mistSystem.preWarmStepOffset = 5;
    this.mistSystem.start();

    // Subtle ghostly moonlit spores / pale forest fireflies hanging between tree trunks
    const sporeTex = createSoftSpriteTexture(this.scene, 0.92, 200, 226, 255, 64);
    this.sporeSystem = new ParticleSystem('moonSpores', 50, this.scene);
    this.sporeSystem.particleTexture = sporeTex;
    this.sporeSystem.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.sporeSystem.emitter = this.playerPos;
    this.sporeSystem.minEmitBox = new Vector3(-16, -1.2, -16);
    this.sporeSystem.maxEmitBox = new Vector3(16, 4.4, 16);
    this.sporeSystem.color1 = new Color4(0.75, 0.88, 1.0, 0.55);
    this.sporeSystem.color2 = new Color4(0.92, 0.80, 0.52, 0.42);
    this.sporeSystem.colorDead = new Color4(0.5, 0.65, 0.85, 0.0);
    this.sporeSystem.minSize = 0.035;
    this.sporeSystem.maxSize = 0.08;
    this.sporeSystem.minLifeTime = 4.0;
    this.sporeSystem.maxLifeTime = 8.0;
    this.sporeSystem.emitRate = 7;
    this.sporeSystem.direction1 = new Vector3(-0.22, -0.1, -0.22);
    this.sporeSystem.direction2 = new Vector3(0.22, 0.22, 0.22);
    this.sporeSystem.minEmitPower = 0.08;
    this.sporeSystem.maxEmitPower = 0.34;
    this.sporeSystem.preWarmCycles = 25;
    this.sporeSystem.preWarmStepOffset = 5;
    this.sporeSystem.start();
  }

  bindUI() {
    this.ui.startBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playClick();
      this.startGame();
    });

    this.ui.resumeBtn.addEventListener('click', () => {
      this.audio.playClick();
      this.state = 'playing';
      this.ui.pauseScreen.classList.add('hidden');
      this.ui.hud.classList.remove('hidden');
    });

    this.ui.restartPauseBtn.addEventListener('click', () => {
      this.audio.playClick();
      this.startGame();
    });

    this.ui.retryBtn.addEventListener('click', () => {
      this.audio.playClick();
      this.startGame();
    });

    this.ui.pauseBtn.addEventListener('click', () => {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      this.ui.pauseLanterns.textContent = `${this.collectedCount} / ${TOTAL_LANTERNS}`;
      this.ui.pauseScreen.classList.remove('hidden');
      if (document.pointerLockElement) document.exitPointerLock();
    });

    this.ui.audioBtn.addEventListener('click', () => {
      this.audio.unlock();
      const next = !this.audio.enabled;
      this.audio.setEnabled(next);
      this.ui.audioOnIcon.classList.toggle('hidden', !next);
      this.ui.audioOffIcon.classList.toggle('hidden', next);
    });

    this.ui.flashlightBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleFlashlight();
    });

    this.ui.sprintBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.sprintToggle = !this.sprintToggle;
      this.ui.sprintBtn.classList.toggle('active', this.sprintToggle);
    });

    this.ui.interactPrompt.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.tryCollectLantern();
    });
  }

  bindInputs() {
    // Touch Virtual Joystick (left zone)
    const jZone = this.ui.joystickZone;
    const jThumb = this.ui.joystickThumb;
    const maxR = 40;

    jZone.addEventListener('pointerdown', (e) => {
      if (this.joyPointerId !== null) return;
      this.audio.unlock();
      this.joyPointerId = e.pointerId;
      jZone.setPointerCapture(e.pointerId);
      const rect = this.ui.joystickBase.getBoundingClientRect();
      this.joyOrigin.x = rect.left + rect.width * 0.5;
      this.joyOrigin.y = rect.top + rect.height * 0.5;
      this.updateJoystick(e.clientX, e.clientY, maxR, jThumb);
    });

    jZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      this.updateJoystick(e.clientX, e.clientY, maxR, jThumb);
    });

    const resetJoy = (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.moveInput.x = 0;
      this.moveInput.y = 0;
      jThumb.style.transform = 'translate(0px, 0px)';
    };
    jZone.addEventListener('pointerup', resetJoy);
    jZone.addEventListener('pointercancel', resetJoy);

    // Touch Look Zone (right half)
    const lZone = this.ui.lookZone;
    lZone.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      if (this.lookPointerId !== null) return;
      this.lookPointerId = e.pointerId;
      this.lookLast.x = e.clientX;
      this.lookLast.y = e.clientY;
      lZone.setPointerCapture(e.pointerId);
    });

    lZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.lookPointerId) return;
      const dx = e.clientX - this.lookLast.x;
      const dy = e.clientY - this.lookLast.y;
      this.lookLast.x = e.clientX;
      this.lookLast.y = e.clientY;
      const sens = 0.0046;
      this.yaw += dx * sens;
      this.pitch = Math.max(-1.05, Math.min(1.08, this.pitch + dy * sens));
    });

    const endLook = (e) => {
      if (e.pointerId !== this.lookPointerId) return;
      this.lookPointerId = null;
    };
    lZone.addEventListener('pointerup', endLook);
    lZone.addEventListener('pointercancel', endLook);

    // Desktop keyboard fallback
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (this.state === 'playing') {
        if (e.code === 'KeyF') this.toggleFlashlight();
        if (e.code === 'KeyE') this.tryCollectLantern();
        if (e.code === 'Escape') {
          this.state = 'paused';
          this.ui.pauseScreen.classList.remove('hidden');
        }
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    // Desktop drag-look on canvas fallback (in addition to right touch zone)
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.state !== 'playing') return;
      this.mouseDragging = true;
      this.mouseLast.x = e.clientX;
      this.mouseLast.y = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (this.state !== 'playing') return;
      if (document.pointerLockElement === this.canvas) {
        this.yaw += e.movementX * 0.0024;
        this.pitch = Math.max(-1.05, Math.min(1.08, this.pitch + e.movementY * 0.0024));
      } else if (this.mouseDragging && this.lookPointerId === null && this.joyPointerId === null) {
        const dx = e.clientX - this.mouseLast.x;
        const dy = e.clientY - this.mouseLast.y;
        this.mouseLast.x = e.clientX;
        this.mouseLast.y = e.clientY;
        this.yaw += dx * 0.0038;
        this.pitch = Math.max(-1.05, Math.min(1.08, this.pitch + dy * 0.0038));
      }
    });
    window.addEventListener('pointerup', () => {
      this.mouseDragging = false;
    });
  }

  updateJoystick(cx, cy, maxR, thumbEl) {
    let dx = cx - this.joyOrigin.x;
    let dy = cy - this.joyOrigin.y;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    this.moveInput.x = dx / maxR;
    this.moveInput.y = -dy / maxR; // forward positive
    thumbEl.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  toggleFlashlight() {
    if (this.battery <= 0.04) {
      this.showToast('Фонарик разряжен — подожди немного');
      return;
    }
    this.flashlightOn = !this.flashlightOn;
    this.audio.playClick();
    this.ui.flashlightBtn.classList.toggle('active', this.flashlightOn);
  }

  showToast(msg, duration = 2.6) {
    this.ui.statusToast.textContent = msg;
    this.ui.statusToast.classList.remove('hidden');
    this.toastTimer = duration;
  }

  startGame() {
    this.state = 'playing';
    this.playTime = 0;
    this.collectedCount = 0;
    this.flashlightOn = true;
    this.battery = 1.0;
    this.stamina = 1.0;
    this.sprintToggle = false;
    this.dangerLevel = 0;
    this.playerPos.set(0, getGroundHeight(0, -2.5) + PLAYER_EYE_HEIGHT, -2.5);
    this.yaw = -0.22;
    this.pitch = 0.06;

    // Reset lanterns
    this.lanterns.forEach((l) => {
      l.collected = false;
      l.root.setEnabled(true);
      l.light.setEnabled(true);
      l.embers.start();
    });

    // Place Shadow Watcher far out in the mist
    this.entityPos.set(28, getGroundHeight(28, 30), 30);
    this.entityStunTimer = 2.0;

    this.ui.titleScreen.classList.add('hidden');
    this.ui.pauseScreen.classList.add('hidden');
    this.ui.endScreen.classList.add('hidden');
    this.ui.hud.classList.remove('hidden');
    this.ui.flashlightBtn.classList.add('active');
    this.ui.sprintBtn.classList.remove('active');
    this.ui.fearOverlay.style.opacity = '0';
    this.updateHUD();
    this.showToast('Найди 5 ритуальных фонарей', 3.4);
  }

  tryCollectLantern() {
    if (!this.nearbyLantern || this.nearbyLantern.collected) return;
    const l = this.nearbyLantern;
    l.collected = true;
    l.root.setEnabled(false);
    l.light.setEnabled(false);
    l.embers.stop();
    this.collectedCount++;
    this.battery = Math.min(1.0, this.battery + 0.35);
    this.audio.playLanternCollect();
    this.updateHUD();
    this.nearbyLantern = null;
    this.ui.interactPrompt.classList.add('hidden');

    if (this.collectedCount >= TOTAL_LANTERNS) {
      this.endGame(true);
    } else {
      const left = TOTAL_LANTERNS - this.collectedCount;
      this.showToast(`Фонарь зажжён · осталось ${left}`, 2.8);
      // Slight haunting teleport of the Shadow Watcher
      this.repositionEntity(19 + Math.random() * 10);
    }
  }

  endGame(won) {
    this.state = won ? 'won' : 'lost';
    this.ui.hud.classList.add('hidden');
    this.ui.fearOverlay.style.opacity = won ? '0' : '0.85';
    this.ui.endScreen.classList.remove('hidden');
    const mins = Math.floor(this.playTime / 60);
    const secs = Math.floor(this.playTime % 60).toString().padStart(2, '0');
    if (won) {
      this.ui.endEyebrow.textContent = 'РАССВЕТ БЛИЗОК';
      this.ui.endTitle.textContent = 'ВЫ ВЫБРАЛИСЬ';
      this.ui.endSubtitle.textContent = 'Все 5 ритуальных фонарей погасили проклятие чащи.';
    } else {
      this.ui.endEyebrow.textContent = 'НОЧЬ ПОГЛОТИЛА ВАС';
      this.ui.endTitle.textContent = 'ТЬМА НАСТИГЛА ВАС';
      this.ui.endSubtitle.textContent = 'Свет фонарика помогает отгонять существо из тумана.';
    }
    this.ui.endStats.textContent = `Фонарей: ${this.collectedCount} / ${TOTAL_LANTERNS} · Время: ${mins}:${secs}`;
  }

  repositionEntity(dist) {
    const angle = Math.random() * Math.PI * 2;
    const x = Math.max(-WORLD_RADIUS + 6, Math.min(WORLD_RADIUS - 6, this.playerPos.x + Math.cos(angle) * dist));
    const z = Math.max(-WORLD_RADIUS + 6, Math.min(WORLD_RADIUS - 6, this.playerPos.z + Math.sin(angle) * dist));
    this.entityPos.set(x, getGroundHeight(x, z), z);
  }

  applyCameraTransform(bobY, instant = false) {
    const shake = this.dangerLevel > 0.35 ? (this.dangerLevel - 0.35) * 0.045 : 0;
    const sx = (Math.random() - 0.5) * shake;
    const sy = (Math.random() - 0.5) * shake;

    this.camera.position.set(this.playerPos.x + sx, this.playerPos.y + bobY + sy, this.playerPos.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);

    const lookDir = this.camera.getDirection(Vector3.Forward());
    const rightDir = this.camera.getDirection(Vector3.Right());
    const targetPos = this.camera.position
      .add(rightDir.scale(0.18))
      .add(new Vector3(0, -0.14, 0));

    if (instant) {
      this.flashlightDir.copyFrom(lookDir);
      this.flashlightPos.copyFrom(targetPos);
    } else {
      Vector3.LerpToRef(this.flashlightDir, lookDir, 0.24, this.flashlightDir);
      this.flashlightDir.normalize();
      Vector3.LerpToRef(this.flashlightPos, targetPos, 0.32, this.flashlightPos);
    }
    this.flashlight.position.copyFrom(this.flashlightPos);
    this.flashlight.direction.copyFrom(this.flashlightDir);
  }

  updateHUD() {
    this.ui.lanternText.textContent = `${this.collectedCount} / ${TOTAL_LANTERNS}`;
    this.ui.batteryFill.style.width = `${Math.round(this.battery * 100)}%`;
    this.ui.staminaFill.style.width = `${Math.round(this.stamina * 100)}%`;
  }

  tick(dt) {
    this.elapsed += dt;
    this.sky.update(this.elapsed);
    this.forest.update(this.elapsed);

    // Subtle lantern swing, flicker, and keep only 2 nearest dynamic lantern lights active (mobile friendly!)
    const activeLanterns = this.lanterns
      .filter((l) => !l.collected)
      .map((l) => ({
        l,
        distSq:
          (l.pos.x - this.camera.position.x) ** 2 +
          (l.pos.z - this.camera.position.z) ** 2,
      }))
      .sort((a, b) => a.distSq - b.distSq);

    activeLanterns.forEach(({ l }, idx) => {
      l.pivot.rotation.z = Math.sin(this.elapsed * 1.4 + l.phase) * 0.065;
      l.pivot.rotation.x = Math.cos(this.elapsed * 1.1 + l.phase) * 0.04;
      const flick = 0.88 + Math.sin(this.elapsed * 11.3 + l.phase) * 0.08 + Math.sin(this.elapsed * 23.7 + l.phase) * 0.05;
      const isLit = idx < 2;
      l.light.setEnabled(isLit);
      if (isLit) l.light.intensity = 7.4 * flick;
    });

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.ui.statusToast.classList.add('hidden');
    }

    if (this.state === 'title') {
      // Dramatic atmospheric pan looking slightly up through branching oaks to the glowing moon & clouds!
      const sway = Math.sin(this.elapsed * 0.16) * 0.14;
      this.camera.position.set(Math.sin(this.elapsed * 0.12) * 0.9, getGroundHeight(0, -3.5) + 1.85, -3.8);
      this.camera.rotation.set(-0.27 + Math.sin(this.elapsed * 0.19) * 0.03, -0.25 + sway, 0);
      this.flashlight.position.copyFrom(this.camera.position);
      this.flashlight.direction.copyFrom(this.camera.getDirection(Vector3.Forward()));
      this.flashlight.intensity = 4.2;
      this.entity.position.set(16, getGroundHeight(16, 26), 26);
      this.entity.rotation.y = Math.PI;
      return;
    }

    if (this.state !== 'playing') {
      return;
    }

    this.playTime += dt;

    // Combine touch joystick + keyboard movement
    let mx = this.moveInput.x;
    let my = this.moveInput.y;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) my += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) my -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) mx += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) mx -= 1;

    const mag = Math.hypot(mx, my);
    if (mag > 1) {
      mx /= mag;
      my /= mag;
    }

    const moving = mag > 0.08;
    const wantsSprint = this.sprintToggle || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    this.sprinting = wantsSprint && moving && this.stamina > 0.08;

    if (this.sprinting) {
      this.stamina = Math.max(0, this.stamina - dt * 0.24);
      if (this.stamina <= 0.02) {
        this.sprintToggle = false;
        this.ui.sprintBtn.classList.remove('active');
      }
    } else {
      this.stamina = Math.min(1, this.stamina + dt * (moving ? 0.1 : 0.22));
    }

    const speed = this.sprinting ? 5.65 : 3.25;
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    let nextX = this.playerPos.x + (fwdX * my + rightX * mx) * speed * dt;
    let nextZ = this.playerPos.z + (fwdZ * my + rightZ * mx) * speed * dt;

    // Keep inside valley boundary
    const rFromCenter = Math.hypot(nextX, nextZ);
    if (rFromCenter > WORLD_RADIUS - 3) {
      const s = (WORLD_RADIUS - 3) / rFromCenter;
      nextX *= s;
      nextZ *= s;
    }

    // Smooth sliding collision against tree trunks & boulders
    for (const c of this.forest.colliders) {
      const dx = nextX - c.x;
      const dz = nextZ - c.z;
      const d = Math.hypot(dx, dz);
      const minD = c.r + PLAYER_RADIUS;
      if (d < minD && d > 0.0001) {
        const push = (minD - d) / d;
        nextX += dx * push;
        nextZ += dz * push;
      }
    }

    this.playerPos.x = nextX;
    this.playerPos.z = nextZ;
    this.playerPos.y = getGroundHeight(nextX, nextZ) + PLAYER_EYE_HEIGHT;

    // Subtle organic head-bob + footsteps audio sync
    let bobY = 0;
    if (moving) {
      this.bobPhase += dt * (this.sprinting ? 11.4 : 7.6);
      bobY = Math.sin(this.bobPhase) * (this.sprinting ? 0.075 : 0.044);
      const sgn = Math.sin(this.bobPhase) >= 0 ? 1 : -1;
      if (sgn !== this.lastStepSign && sgn < 0) {
        this.audio.playFootstep(this.sprinting);
      }
      this.lastStepSign = sgn;
    } else {
      this.bobPhase += dt * 1.4;
      bobY = Math.sin(this.bobPhase) * 0.009;
    }

    this.applyCameraTransform(bobY);

    // Flashlight battery & eerie flicker
    if (this.flashlightOn) {
      this.battery = Math.max(0, this.battery - dt * 0.011);
      if (this.battery <= 0.01) {
        this.flashlightOn = false;
        this.ui.flashlightBtn.classList.remove('active');
        this.showToast('Фонарик погас!');
      }
    } else {
      this.battery = Math.min(1, this.battery + dt * 0.045);
    }

    let flashFlicker = 1.0;
    if (this.flashlightOn && (this.battery < 0.22 || this.dangerLevel > 0.45)) {
      const f = Math.sin(this.elapsed * 37) * Math.sin(this.elapsed * 19.3);
      flashFlicker = f > 0.55 ? 0.22 : 0.94;
    }
    this.flashlight.intensity = this.flashlightOn ? 11.2 * flashFlicker : 0;

    // Check nearby ritual lantern (prompt + effortless auto-collect if very close)
    this.nearbyLantern = null;
    for (const l of this.lanterns) {
      if (l.collected) continue;
      const d = Math.hypot(this.playerPos.x - l.pos.x, this.playerPos.z - l.pos.z);
      if (d < 1.6) {
        this.nearbyLantern = l;
        this.tryCollectLantern();
        break;
      } else if (d < 3.6) {
        this.nearbyLantern = l;
      }
    }
    this.ui.interactPrompt.classList.toggle('hidden', !this.nearbyLantern);

    // Update Lurking Shadow Watcher AI
    this.entityPhase += dt;
    const toPlayerX = this.playerPos.x - this.entityPos.x;
    const toPlayerZ = this.playerPos.z - this.entityPos.z;
    const entDist = Math.hypot(toPlayerX, toPlayerZ);

    // Is player shining flashlight directly on the entity?
    let lookedAt = false;
    if (this.flashlightOn && entDist < 22) {
      const dirToEnt = new Vector3(
        this.entityPos.x - this.playerPos.x,
        (this.entityPos.y + 1.8) - this.playerPos.y,
        this.entityPos.z - this.playerPos.z
      ).normalize();
      if (Vector3.Dot(this.flashlightDir, dirToEnt) > 0.90) {
        lookedAt = true;
      }
    }

    if (this.entityStunTimer > 0) {
      this.entityStunTimer -= dt;
    } else if (lookedAt && entDist > 4.2) {
      // Held back & shudders in the beam — retreats into the fog!
      this.entityPos.x -= (toPlayerX / entDist) * 1.4 * dt;
      this.entityPos.z -= (toPlayerZ / entDist) * 1.4 * dt;
      if (Math.random() < dt * 0.48) {
        this.repositionEntity(22 + Math.random() * 12);
        this.entityStunTimer = 3.0;
      }
    } else if (entDist > 0.2) {
      const chaseSpeed = 1.15 + this.collectedCount * 0.26;
      this.entityPos.x += (toPlayerX / entDist) * chaseSpeed * dt;
      this.entityPos.z += (toPlayerZ / entDist) * chaseSpeed * dt;
    }

    this.entityPos.y = getGroundHeight(this.entityPos.x, this.entityPos.z);
    this.entity.position.set(
      this.entityPos.x + (lookedAt ? (Math.random() - 0.5) * 0.14 : 0),
      this.entityPos.y + Math.sin(this.entityPhase * 2.2) * 0.06,
      this.entityPos.z
    );
    this.entity.rotation.y = Math.atan2(toPlayerX, toPlayerZ);

    // Fear / danger proximity pulse
    this.dangerLevel = Math.max(0, Math.min(1, 1 - (entDist - 2.5) / 18.0));
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * (4.5 + this.dangerLevel * 6.5));
    this.ui.fearOverlay.style.opacity = String(this.dangerLevel * (0.35 + pulse * 0.45));

    if (entDist < 1.85) {
      this.endGame(false);
      return;
    }

    this.audio.update(dt, this.dangerLevel, this.elapsed);
    this.updateHUD();
  }
}
