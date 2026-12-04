// FFT radix-2 y espectro de amplitud con ventana de Hann.

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** Espectro de amplitud de x muestreada a fs. Quita la media, ventana de Hann, relleno con ceros ×4. */
export function spectrum(x, fs, pad = 4) {
  const n = x.length;
  if (n < 8) return { freq: [], amp: [] };
  const mean = x.reduce((a, b) => a + b, 0) / n;
  let N = 1;
  while (N < n * pad) N <<= 1;
  const re = new Float64Array(N), im = new Float64Array(N);
  let wsum = 0;
  for (let k = 0; k < n; k++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * k / (n - 1)); re[k] = (x[k] - mean) * w; wsum += w; }
  fft(re, im);
  const freq = [], amp = [];
  for (let k = 0; k <= N / 2; k++) { freq.push(k * fs / N); amp.push(2 * Math.hypot(re[k], im[k]) / wsum); }
  return { freq, amp };
}

/** Frecuencia del pico dominante (interpolación parabólica sobre el logaritmo de la amplitud). */
export function peakFrequency(x, fs, fmin = 0) {
  const { freq, amp } = spectrum(x, fs);
  let k = -1, best = 0;
  for (let i = 1; i < amp.length - 1; i++) if (freq[i] >= fmin && amp[i] > best && amp[i] >= amp[i - 1] && amp[i] >= amp[i + 1]) { best = amp[i]; k = i; }
  if (k < 0) return { f: 0, amp: 0, freq, spec: amp };
  const a = Math.log(amp[k - 1] + 1e-30), b = Math.log(amp[k] + 1e-30), c = Math.log(amp[k + 1] + 1e-30);
  const d = 0.5 * (a - c) / (a - 2 * b + c || 1e-30);
  const df = freq[1] - freq[0];
  return { f: freq[k] + d * df, amp: best, freq, spec: amp };
}
