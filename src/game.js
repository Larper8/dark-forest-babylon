import {
  Engine,
  Scene,
  UniversalCamera,
  Vector3,
  Color3,
  Color4,
  Light,
  SpotLight,
  ParticleSystem,
  Texture,
  GlowLayer,
  ImageProcessingConfiguration,
} from '@babylonjs/core';
import { createTerrainStreamer, getGroundHeight } from './terrain.js';
import { createNightSkyAndMoon } from './sky.js';
import { createForestWorld } from './trees.js';
import { ForestAudio } from './audio.js';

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

    this.state = 'loading'; // 'loading' | 'title' | 'playing' | 'paused'
    this.elapsed = 0;

    // Player physics & look
    this.yaw = -0.22; // face toward moon corridor
    this.pitch = 0.06;
    this.playerPos = new Vector3(0, getGroundHeight(0, -2.5) + PLAYER_EYE_HEIGHT, -2.5);
    this.bobPhase = 0;
    this.lastStepSign = 1;
    this.flashlightOn = true;
    this.sprinting = false;
    this.sprintToggle = false;

    // Input state
    this.moveInput = { x: 0, y: 0 };
    this.keys = new Set();
    this.joyPointerId = null;
    this.joyOrigin = { x: 0, y: 0 };
    this.lookPointerId = null;
    this.lookLast = { x: 0, y: 0 };
    this.mouseDragging = false;
    this.mouseLast = { x: 0, y: 0 };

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

    // Rich nocturnal blue-slate exponential fog tuned for deep open-world visibility
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogDensity = 0.025;
    this.scene.fogColor = new Color3(0.048, 0.068, 0.106);

    // Filmic nocturnal tone mapping & crisp contrast
    this.scene.imageProcessingConfiguration.toneMappingEnabled = true;
    this.scene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    this.scene.imageProcessingConfiguration.exposure = 1.38;
    this.scene.imageProcessingConfiguration.contrast = 1.16;

    // Subtle bloom glow for the glowing full moon (mobile-optimized 256px buffer)
    this.glowLayer = new GlowLayer('glowLayer', this.scene, {
      mainTextureFixedSize: 256,
      blurKernelSize: 16,
    });
    this.glowLayer.intensity = 0.36;

    // First-person camera (FOV tuned slightly wider for mobile portrait/landscape comfort)
    this.camera = new UniversalCamera('playerCam', this.playerPos.clone(), this.scene);
    this.camera.minZ = 0.15;
    this.camera.maxZ = 320;
    this.camera.fov = 1.02;
    this.camera.inertia = 0;
    this.scene.activeCamera = this.camera;

    // Build Sky, Drifting Clouds, and Glowing Cratered Moon (creates moonLight + hemiLight)
    this.sky = createNightSkyAndMoon(this.scene, this.glowLayer);

    // Handheld flashlight using FALLOFF_STANDARD so the beam genuinely illuminates trees, bark, and ground up to 58m away!
    this.flashlight = new SpotLight(
      'flashlight',
      this.playerPos.clone(),
      new Vector3(0, 0, 1),
      Math.PI / 2.45,
      1.35,
      this.scene
    );
    this.flashlight.falloffType = Light.FALLOFF_STANDARD;
    this.flashlight.innerAngle = Math.PI / 4.8;
    this.flashlight.diffuse = new Color3(1.0, 0.90, 0.70);
    this.flashlight.specular = new Color3(1.0, 0.95, 0.82);
    this.flashlight.intensity = 9.5;
    this.flashlight.range = 58;
    this.flashlightDir = new Vector3(-0.2, 0, 0.98).normalize();
    this.flashlightPos = this.playerPos.clone();

    // Infinite chunked open-world terrain streamer (no valley walls!)
    this.terrain = createTerrainStreamer(this.scene);

    // Infinite chunked open-world forest streamer (~200+ detailed trees around player at ~12 draw calls!)
    this.forest = createForestWorld(this.scene);

    // Build drifting ground mist & pale forest spores
    this.buildAtmosphereParticles();

    // Bind controls & UI
    this.bindInputs();
    this.bindUI();

    this.loopPaused = false;
    window.__forestDebug = {
      setView: (x, z, yaw, pitch, mode = 'playing') => {
        if (mode) this.state = mode;
        this.terrain.update(x, z);
        this.forest.update(x, z);
        this.playerPos.set(x, getGroundHeight(x, z) + PLAYER_EYE_HEIGHT, z);
        this.yaw = yaw;
        this.pitch = pitch;
        this.applyCameraTransform(0, true);
        this.flashlight.intensity = this.flashlightOn ? 9.5 : 0;
        this.scene.render();
      },
      setFlashlight: (on) => {
        this.flashlightOn = on;
        this.flashlight.intensity = on ? 9.5 : 0;
        this.ui.flashlightBtn.classList.toggle('active', on);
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
        chunks: this.terrain.chunkCount,
        chunk: this.terrain.getChunkCoords(),
        colliders: this.forest.colliders.length,
        flashlightOn: this.flashlightOn,
        flashlightIntensity: this.flashlight.intensity,
        activeMeshes: this.scene.getActiveMeshes().length,
      }),
    };

    window.addEventListener('resize', () => this.engine.resize());

    this.scene.executeWhenReady(() => {
      this.ui.loadingOverlay.classList.add('hidden');
      this.state = 'title';
    });

    this.engine.runRenderLoop(() => {
      if (this.loopPaused) return;
      const dt = Math.min(0.05, this.engine.getDeltaTime() / 1000);
      this.tick(dt);
      this.scene.render();
    });
  }

  buildAtmosphereParticles() {
    // Low drifting eerie ground fog wisps hugging the forest floor (standard alpha blend)
    const mistTex = createSoftSpriteTexture(this.scene, 0.55, 130, 152, 188, 128);
    this.mistSystem = new ParticleSystem('groundMist', 60, this.scene);
    this.mistSystem.particleTexture = mistTex;
    this.mistSystem.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.mistSystem.emitter = this.playerPos;
    this.mistSystem.minEmitBox = new Vector3(-24, -1.65, -24);
    this.mistSystem.maxEmitBox = new Vector3(24, -0.85, 24);
    this.mistSystem.color1 = new Color4(0.32, 0.42, 0.58, 0.085);
    this.mistSystem.color2 = new Color4(0.24, 0.32, 0.46, 0.055);
    this.mistSystem.colorDead = new Color4(0.18, 0.24, 0.34, 0.0);
    this.mistSystem.minSize = 3.4;
    this.mistSystem.maxSize = 6.4;
    this.mistSystem.minLifeTime = 6.5;
    this.mistSystem.maxLifeTime = 12.0;
    this.mistSystem.emitRate = 6;
    this.mistSystem.direction1 = new Vector3(-0.32, 0.01, -0.2);
    this.mistSystem.direction2 = new Vector3(0.42, 0.04, 0.32);
    this.mistSystem.minEmitPower = 0.18;
    this.mistSystem.maxEmitPower = 0.48;
    this.mistSystem.preWarmCycles = 35;
    this.mistSystem.preWarmStepOffset = 5;
    this.mistSystem.start();

    // Subtle ghostly moonlit spores / pale forest fireflies hanging between tree trunks
    const sporeTex = createSoftSpriteTexture(this.scene, 0.92, 200, 226, 255, 64);
    this.sporeSystem = new ParticleSystem('moonSpores', 48, this.scene);
    this.sporeSystem.particleTexture = sporeTex;
    this.sporeSystem.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.sporeSystem.emitter = this.playerPos;
    this.sporeSystem.minEmitBox = new Vector3(-18, -1.2, -18);
    this.sporeSystem.maxEmitBox = new Vector3(18, 4.4, 18);
    this.sporeSystem.color1 = new Color4(0.75, 0.88, 1.0, 0.55);
    this.sporeSystem.color2 = new Color4(0.92, 0.80, 0.52, 0.42);
    this.sporeSystem.colorDead = new Color4(0.5, 0.65, 0.85, 0.0);
    this.sporeSystem.minSize = 0.035;
    this.sporeSystem.maxSize = 0.08;
    this.sporeSystem.minLifeTime = 4.0;
    this.sporeSystem.maxLifeTime = 8.0;
    this.sporeSystem.emitRate = 6;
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

    this.ui.pauseBtn.addEventListener('click', () => {
      if (this.state !== 'playing') return;
      this.state = 'paused';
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
      this.audio.unlock();
      this.toggleFlashlight();
    });

    this.ui.sprintBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.sprintToggle = !this.sprintToggle;
      this.ui.sprintBtn.classList.toggle('active', this.sprintToggle);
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
    this.flashlightOn = !this.flashlightOn;
    this.flashlight.intensity = this.flashlightOn ? 9.5 : 0;
    this.audio.playClick();
    this.ui.flashlightBtn.classList.toggle('active', this.flashlightOn);
  }

  startGame() {
    this.state = 'playing';
    this.flashlightOn = true;
    this.flashlight.intensity = 9.5;
    this.sprintToggle = false;
    this.playerPos.set(0, getGroundHeight(0, -2.5) + PLAYER_EYE_HEIGHT, -2.5);
    this.yaw = -0.22;
    this.pitch = 0.06;

    this.terrain.update(0, -2.5);
    this.forest.update(0, -2.5);

    this.ui.titleScreen.classList.add('hidden');
    this.ui.pauseScreen.classList.add('hidden');
    this.ui.hud.classList.remove('hidden');
    this.ui.flashlightBtn.classList.add('active');
    this.ui.sprintBtn.classList.remove('active');
    this.applyCameraTransform(0, true);
  }

  applyCameraTransform(bobY, instant = false) {
    this.camera.position.set(this.playerPos.x, this.playerPos.y + bobY, this.playerPos.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);

    // Compute exact analytical forward & right vectors directly from yaw/pitch (never stale matrix cache!)
    const cp = Math.cos(this.pitch);
    const lookDir = new Vector3(
      Math.sin(this.yaw) * cp,
      -Math.sin(this.pitch),
      Math.cos(this.yaw) * cp
    ).normalize();
    const rightDir = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const targetPos = this.camera.position
      .add(rightDir.scale(0.16))
      .add(new Vector3(0, -0.10, 0));

    if (instant) {
      this.flashlightDir.copyFrom(lookDir);
      this.flashlightPos.copyFrom(targetPos);
    } else {
      Vector3.LerpToRef(this.flashlightDir, lookDir, 0.34, this.flashlightDir);
      this.flashlightDir.normalize();
      Vector3.LerpToRef(this.flashlightPos, targetPos, 0.42, this.flashlightPos);
    }
    this.flashlight.position.copyFrom(this.flashlightPos);
    this.flashlight.direction.copyFrom(this.flashlightDir);
  }

  tick(dt) {
    this.elapsed += dt;
    this.sky.update(this.elapsed);

    if (this.state === 'title') {
      // Atmospheric slow sway looking slightly up through branching oaks to the glowing moon & clouds
      const sway = Math.sin(this.elapsed * 0.16) * 0.14;
      const tPitch = -0.27 + Math.sin(this.elapsed * 0.19) * 0.03;
      const tYaw = -0.25 + sway;
      this.camera.position.set(Math.sin(this.elapsed * 0.12) * 0.9, getGroundHeight(0, -3.5) + 1.85, -3.8);
      this.camera.rotation.set(tPitch, tYaw, 0);
      const cp = Math.cos(tPitch);
      this.flashlight.position.copyFrom(this.camera.position);
      this.flashlight.direction.set(Math.sin(tYaw) * cp, -Math.sin(tPitch), Math.cos(tYaw) * cp).normalize();
      this.flashlight.intensity = 3.2;
      return;
    }

    if (this.state !== 'playing') {
      return;
    }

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
    this.sprinting = wantsSprint && moving;

    const speed = this.sprinting ? 6.2 : 3.4;
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    let nextX = this.playerPos.x + (fwdX * my + rightX * mx) * speed * dt;
    let nextZ = this.playerPos.z + (fwdZ * my + rightZ * mx) * speed * dt;

    // Smooth sliding collision against tree trunks & boulders in neighboring chunks only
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

    // Seamlessly stream infinite open-world terrain & forest chunks as player crosses chunk borders!
    this.terrain.update(nextX, nextZ);
    this.forest.update(nextX, nextZ);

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
    this.audio.update(dt);
  }
}
