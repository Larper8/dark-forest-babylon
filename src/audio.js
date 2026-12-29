// Procedural Web Audio API soundscape (wind, footsteps, distant owl & wood creaks)
export class ForestAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.windGain = null;
    this.enabled = true;
    this.initialized = false;
    this.nextAmbientEvent = 4;
  }

  unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? 0.85 : 0;
    this.master.connect(this.ctx.destination);

    // Filtered brown noise for eerie howling forest wind
    const bufLen = this.ctx.sampleRate * 4;
    const noiseBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.025 * white) / 1.025;
      data[i] = last * 3.4;
    }

    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;

    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 190;
    windFilter.Q.value = 1.6;

    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.09;
    lfoGain.gain.value = 95;
    lfo.connect(lfoGain);
    lfoGain.connect(windFilter.frequency);
    lfo.start();

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.24;

    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSrc.start();

    // Subtle deep forest ambience bed
    const drone1 = this.ctx.createOscillator();
    const drone2 = this.ctx.createOscillator();
    drone1.type = 'sine';
    drone2.type = 'triangle';
    drone1.frequency.value = 54;
    drone2.frequency.value = 55.2;

    const droneFilter = this.ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 120;

    const droneGain = this.ctx.createGain();
    droneGain.gain.value = 0.022;

    drone1.connect(droneFilter);
    drone2.connect(droneFilter);
    droneFilter.connect(droneGain);
    droneGain.connect(this.master);
    drone1.start();
    drone2.start();

    this.noiseBuf = noiseBuf;
    this.initialized = true;
  }

  setEnabled(val) {
    this.enabled = val;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(val ? 0.85 : 0, this.ctx.currentTime, 0.08);
    }
  }

  playFootstep(sprinting = false) {
    if (!this.initialized || !this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 420 + Math.random() * 240;
    filter.Q.value = 1.1;

    const gain = this.ctx.createGain();
    const vol = sprinting ? 0.22 : 0.12;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(now, Math.random() * 2.5, 0.18);
  }

  playClick() {
    if (!this.initialized || !this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.045);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  playDistantOwlOrCreak() {
    if (!this.initialized || !this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (Math.random() < 0.52) {
      // Distant owl hoot
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const base = 360 + Math.random() * 55;
      osc.frequency.setValueAtTime(base, now);
      osc.frequency.linearRampToValueAtTime(base * 0.88, now + 0.45);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.65);

      const pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
      if (pan) {
        pan.pan.value = Math.random() * 1.6 - 0.8;
        osc.connect(gain);
        gain.connect(pan);
        pan.connect(this.master);
      } else {
        osc.connect(gain);
        gain.connect(this.master);
      }
      osc.start(now);
      osc.stop(now + 0.7);
    } else {
      // Wood creak / twig snap
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1100 + Math.random() * 900;
      filter.Q.value = 8;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(now, Math.random() * 2.0, 0.12);
    }
  }

  update(dt) {
    if (!this.initialized || !this.enabled || !this.ctx) return;
    this.nextAmbientEvent -= dt;
    if (this.nextAmbientEvent <= 0) {
      this.playDistantOwlOrCreak();
      this.nextAmbientEvent = 7 + Math.random() * 12;
    }
  }
}
