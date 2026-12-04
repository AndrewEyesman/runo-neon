const SOUND_KEY = 'runo_sound_enabled';

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.unlocked = false;
    this.enabled = this._loadPref();
    this._bindUnlock();
  }

  _loadPref() {
    try {
      const saved = localStorage.getItem(SOUND_KEY);
      if (saved === 'false') return false;
      return true;
    } catch {
      return true;
    }
  }

  _savePref() {
    try {
      localStorage.setItem(SOUND_KEY, String(this.enabled));
    } catch {
      // Ignore storage failures
    }
  }

  _bindUnlock() {
    const unlock = () => {
      this.unlocked = true;
      if (this.enabled) {
        this._ensureContext();
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  _ensureContext() {
    if (!this.unlocked) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isEnabled() {
    return this.enabled;
  }

  toggle() {
    this.enabled = !this.enabled;
    this._savePref();
    if (this.enabled && this.unlocked) {
      this._ensureContext();
      this.playTone(587.33, 0.08, 'triangle', 0.08);
    }
    return this.enabled;
  }

  playTone(freq, duration, type = 'sine', gainPeak = 0.12, delay = 0, endFreq = null) {
    if (!this.enabled || !this.unlocked) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playNoiseBurst(duration = 0.06, gainPeak = 0.08, delay = 0, filterFreq = 1800) {
    if (!this.enabled || !this.unlocked) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    filter.Q.setValueAtTime(1.2, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
  }

  playDeal() {
    for (let i = 0; i < 5; i++) {
      this.playNoiseBurst(0.045, 0.07, i * 0.055, 1600 + i * 220);
      this.playTone(300 + i * 45, 0.05, 'triangle', 0.04, i * 0.055);
    }
  }

  playCard() {
    this.playNoiseBurst(0.05, 0.09, 0, 2200);
    this.playTone(420, 0.09, 'triangle', 0.1, 0, 220);
  }

  playDraw() {
    this.playNoiseBurst(0.08, 0.07, 0, 1200);
    this.playTone(280, 0.1, 'sine', 0.06, 0.01, 390);
  }

  playRuno() {
    this.playTone(523.25, 0.14, 'triangle', 0.14, 0);
    this.playTone(659.25, 0.14, 'triangle', 0.14, 0.09);
    this.playTone(783.99, 0.24, 'triangle', 0.16, 0.18);
  }

  playYourTurn() {
    this.playTone(587.33, 0.11, 'sine', 0.09, 0);
    this.playTone(880.0, 0.15, 'sine', 0.09, 0.09);
  }

  playPenalty() {
    this.playTone(280, 0.14, 'sawtooth', 0.08, 0, 210);
    this.playTone(190, 0.22, 'sawtooth', 0.09, 0.14, 130);
  }

  playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1174.66];
    notes.forEach((n, idx) => {
      this.playTone(n, idx === notes.length - 1 ? 0.36 : 0.14, 'triangle', 0.13, idx * 0.09);
    });
  }
}

export const sound = new SoundEngine();
