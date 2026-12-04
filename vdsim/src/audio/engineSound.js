// Sonido del motor: grafo de Web Audio alrededor del sintetizador V12.
//   motor (AudioWorklet) → filtro y volumen por distancia de la cámara → seco + reverberación corta
//   → volumen general → compresor suave → altavoces
// Los datos llegan de la física en cada fotograma (régimen, acelerador, corte en el cambio de marcha).

import { V12Synth } from './v12synth.js';

export class EngineSound {
  constructor() {
    this.on = false; this.ctx = null; this.vol = 0.7; this.lastSend = 0;
  }

  async build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('este navegador no tiene Web Audio');
    const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
    let worklet = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await ctx.audioWorklet.addModule(new URL('./v12-worklet.js', import.meta.url));
        this.node = new AudioWorkletNode(ctx, 'v12-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        this.post = d => this.node.port.postMessage(d);
        worklet = true;
      } catch (e) { console.warn('AudioWorklet no disponible, se usa el respaldo:', e); }
    }
    if (!worklet) {
      // respaldo para navegadores sin AudioWorklet: el mismo sintetizador en el hilo principal
      const synth = new V12Synth(ctx.sampleRate);
      this.node = ctx.createScriptProcessor(1024, 0, 2);
      this.node.onaudioprocess = e => synth.process(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1), e.outputBuffer.length);
      this.post = d => synth.setTarget(d);
    }
    this.distLp = ctx.createBiquadFilter(); this.distLp.type = 'lowpass'; this.distLp.frequency.value = 18000; this.distLp.Q.value = 0.5;
    this.distGain = ctx.createGain();
    this.dry = ctx.createGain(); this.dry.gain.value = 1;
    this.wet = ctx.createGain(); this.wet.gain.value = 0.10;
    this.reverb = ctx.createConvolver(); this.reverb.buffer = this.impulse(0.55);
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -12; this.comp.knee.value = 8; this.comp.ratio.value = 3; this.comp.attack.value = 0.004; this.comp.release.value = 0.15;
    this.node.connect(this.distLp); this.distLp.connect(this.distGain);
    this.distGain.connect(this.dry); this.dry.connect(this.master);
    this.distGain.connect(this.wet); this.wet.connect(this.reverb); this.reverb.connect(this.master);
    this.master.connect(this.comp); this.comp.connect(ctx.destination);
  }

  /** Respuesta al impulso sintética: ruido con caída exponencial (espacio abierto con gradas cercanas). */
  impulse(sec) {
    const ctx = this.ctx, n = Math.round(sec * ctx.sampleRate), buf = ctx.createBuffer(2, n, ctx.sampleRate);
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / ctx.sampleRate;
        lp += 0.35 * (rnd() - lp);                      // algo oscura: el aire y las gradas absorben agudos
        d[i] = lp * Math.exp(-t / 0.13) * (t < 0.012 ? t / 0.012 : 1);
      }
    }
    return buf;
  }

  async start(vol = this.vol) {
    if (!this.ctx) await this.build();
    await this.ctx.resume();
    this.on = true;
    this.setVolume(vol);
  }

  stop() {
    this.on = false;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    setTimeout(() => { if (!this.on && this.ctx) this.ctx.suspend(); }, 300);
  }

  setVolume(v) {
    this.vol = v;
    if (this.ctx && this.on) this.master.gain.setTargetAtTime(v * v * 1.2, this.ctx.currentTime, 0.05);   // curva perceptual
  }

  /**
   * Datos de la simulación (cada fotograma).
   * @param d { rpm, throttle, shifting, speed, limiter, paused, timeScale, distance }
   */
  update(d) {
    if (!this.ctx || !this.on) return;
    const now = performance.now();
    const dt = (now - this.lastSend) / 1000;
    if (dt < 0.008) return;
    this.lastSend = now;
    this.post({
      rpm: d.rpm, load: d.throttle, cut: d.shifting, speed: d.speed, limiter: d.limiter,
      ramp: Math.min(0.05, Math.max(0.008, dt)), active: !d.paused,
    });
    // distancia de escucha: a 8 m (cámara de persecución) suena tal cual; más lejos, más bajo y más apagado
    const dist = Math.max(4, d.distance || 8);
    const g = Math.min(1, Math.pow(8 / dist, 0.9));
    const fc = Math.max(1800, Math.min(18000, 18000 * Math.pow(12 / dist, 0.7)));
    const t = this.ctx.currentTime;
    this.distGain.gain.setTargetAtTime(Math.max(0.03, g), t, 0.08);
    this.distLp.frequency.setTargetAtTime(fc, t, 0.08);
  }
}
