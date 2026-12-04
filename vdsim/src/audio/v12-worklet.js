// Procesador de audio (hilo de audio del navegador): ejecuta el sintetizador V12 muestra a muestra.
// Recibe del hilo principal el régimen, la carga y el corte de encendido de la simulación.
import { V12Synth } from './v12synth.js';

class V12Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.synth = new V12Synth(sampleRate);
    this.port.onmessage = e => this.synth.setTarget(e.data);
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    this.synth.process(out[0], out[1] || null, out[0].length);
    return true;
  }
}

registerProcessor('v12-engine', V12Processor);
