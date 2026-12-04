// Entrada del piloto humano: teclado (con rampas suaves) y mando (Gamepad API).

export class HumanInput {
  constructor() {
    this.keys = new Set();
    this.steer = 0; this.throttle = 0; this.brake = 0;
    this.shiftUp = false; this.shiftDown = false;
    this.autoShift = true;
    this.source = 'teclado';
    this._edge = {};
    window.addEventListener('keydown', e => {
      if (e.target && /input|select|textarea/i.test(e.target.tagName)) return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  edge(name, now) { const was = this._edge[name]; this._edge[name] = now; return now && !was; }

  /**
   * Actualiza y devuelve la entrada para el vehículo.
   * @param dt     tiempo de frame [s]
   * @param speed  velocidad del coche [m/s] (dirección sensible a la velocidad para teclado)
   * @param maxSteer ángulo máximo de rueda [rad]
   */
  sample(dt, speed, maxSteer) {
    const k = this.keys;
    let steerT = 0, thrT = 0, brkT = 0, up = false, down = false, usingPad = false;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && Array.from(pads).find(p => p && p.connected);
    if (gp) {
      const ax = gp.axes[0] || 0;
      const dz = 0.06;
      const s = Math.abs(ax) < dz ? 0 : Math.sign(ax) * (Math.abs(ax) - dz) / (1 - dz);
      const rt = gp.buttons[7] ? gp.buttons[7].value : 0, lt = gp.buttons[6] ? gp.buttons[6].value : 0;
      if (Math.abs(s) > 0 || rt > 0.02 || lt > 0.02) usingPad = true;
      steerT = -(0.5 * s + 0.5 * s * Math.abs(s));   // eje izquierdo negativo → giro a izquierdas (+); curva progresiva
      thrT = rt; brkT = lt;
      up = gp.buttons[5] && gp.buttons[5].pressed; down = gp.buttons[4] && gp.buttons[4].pressed;
    }
    if (!usingPad) {
      const left = k.has('arrowleft') || k.has('a'), right = k.has('arrowright') || k.has('d');
      steerT = (left ? 1 : 0) - (right ? 1 : 0);
      thrT = k.has('arrowup') || k.has('w') ? 1 : 0;
      brkT = k.has('arrowdown') || k.has('s') || k.has(' ') ? 1 : 0;
      up = k.has('e') || k.has('shift'); down = k.has('q') || k.has('control');
      // rampas (un piloto con teclado no puede dar el 100 % instantáneo)
      const rs = steerT === 0 ? 4.0 : 2.2;
      this.steer += Math.max(-rs * dt, Math.min(rs * dt, steerT - this.steer));
      this.throttle += Math.max(-6 * dt, Math.min(5 * dt, thrT - this.throttle));
      this.brake += Math.max(-8 * dt, Math.min(6 * dt, brkT - this.brake));
    } else {
      this.steer = steerT; this.throttle = thrT; this.brake = brkT;
    }
    this.source = usingPad ? 'mando' : 'teclado';
    // límite de dirección sensible a la velocidad (aprox. lo que da a_y ≈ 4 g + deriva de pico)
    const lim = Math.min(maxSteer, 3.1 * 40 / Math.max(speed * speed, 1) + 0.10);
    return {
      steer: this.steer * lim,
      throttle: this.throttle, brake: this.brake,
      shiftUp: this.edge('up', up), shiftDown: this.edge('down', down),
      autoShift: this.autoShift,
    };
  }

  pressed(key) { return this.keys.has(key); }
}
