/* WebWallGL particle system: CPU simulation of Wallpaper Engine particle JSON.
 *
 * Wallpaper Engine renderers (sprite, spritetrail, rope) are approximated with
 * camera-facing textured quads. The simulation is deliberately bounded and
 * records unsupported operators instead of silently discarding them.
 */
(function () {
  const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});
  const TAU = Math.PI * 2;

  function number(value, fallback) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  function clamp(value, low, high) { return Math.min(high, Math.max(low, value)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function vec3(value, fallback) {
    const out = (fallback || [0, 0, 0]).slice(0, 3);
    if (Array.isArray(value)) {
      for (let i = 0; i < 3; i++) out[i] = number(value[i], out[i]);
    } else if (typeof value === 'string') {
      const parts = value.trim().split(/\s+/);
      for (let i = 0; i < 3; i++) out[i] = number(parts[i], out[i]);
    } else if (typeof value === 'number') {
      out[0] = out[1] = out[2] = value;
    }
    return out;
  }
  function randomRange(min, max, exponent) {
    const a = number(min, 0), b = number(max, a);
    const low = Math.min(a, b), high = Math.max(a, b);
    const t = exponent ? Math.pow(Math.random(), exponent) : Math.random();
    return low + (high - low) * t;
  }
  function randomVector(target) {
    const z = Math.random() * 2 - 1;
    const angle = Math.random() * TAU;
    const radius = Math.sqrt(Math.max(0, 1 - z * z));
    target[0] = radius * Math.cos(angle);
    target[1] = radius * Math.sin(angle);
    target[2] = z;
    return target;
  }
  function colorVector(value, fallback) {
    const raw = vec3(value, fallback || [255, 255, 255]);
    return [raw[0] / 255, raw[1] / 255, raw[2] / 255];
  }
  function vecLength(x, y, z) { return Math.sqrt(x * x + y * y + z * z); }

  const SUPPORTED_INITIALIZERS = new Set([
    'lifetimerandom', 'sizerandom', 'colorrandom', 'velocityrandom', 'rotationrandom',
    'alpharandom', 'angularvelocityrandom', 'turbulentvelocityrandom'
  ]);
  const SUPPORTED_OPERATORS = new Set([
    'movement', 'alphafade', 'sizechange', 'controlpointattract', 'oscillateposition',
    'oscillatealpha', 'oscillatesize', 'angularmovement', 'turbulence', 'vortex',
    'alphachange'
  ]);

  class ParticleSystem {
    constructor(particle) {
      const definition = (particle && particle.json) || {};
      this.definition = definition;
      this.particle = particle;
      const requestedCount = Math.floor(number(definition.maxcount, 100));
      this.unsupported = [];
      this.maxCount = clamp(requestedCount, 1, 4000);
      if (requestedCount > this.maxCount) this.noteUnsupported('maxcount ' + requestedCount + ' clipped to ' + this.maxCount + ' for performance');
      this.startTime = Math.max(0, number(definition.starttime, 0));
      this.age = 0;
      this.particles = [];
      this.emitters = (Array.isArray(definition.emitter) ? definition.emitter : []).map((emitter) => ({
        name: String(emitter.name || 'sphererandom').toLowerCase(),
        origin: vec3(emitter.origin, [0, 0, 0]),
        directions: vec3(emitter.directions, [0, 0, 0]),
        distanceMin: vec3(emitter.distancemin, [0, 0, 0]),
        distanceMax: vec3(emitter.distancemax, [0, 0, 0]),
        speedMin: number(emitter.speedmin, 0),
        speedMax: number(emitter.speedmax, 0),
        rate: Math.max(0, number(emitter.rate, 0)),
        sign: vec3(emitter.sign, [0, 0, 0]),
        instantaneous: Math.max(0, Math.floor(number(emitter.instantaneous, 0))),
        emitAccumulator: 0,
        emittedInstant: false
      }));
      this.initializers = (Array.isArray(definition.initializer) ? definition.initializer : []).filter(Boolean);
      this.operators = (Array.isArray(definition.operator) ? definition.operator : []).filter(Boolean);
      for (const initializer of this.initializers) {
        if (!SUPPORTED_INITIALIZERS.has(String(initializer.name || '').toLowerCase())) this.noteUnsupported('initializer ' + initializer.name);
      }
      for (const operator of this.operators) {
        if (!SUPPORTED_OPERATORS.has(String(operator.name || '').toLowerCase())) this.noteUnsupported('operator ' + operator.name);
      }
      const renderers = Array.isArray(definition.renderer) ? definition.renderer : [];
      this.rendererType = renderers.length ? String(renderers[0].name || 'sprite').toLowerCase() : 'sprite';
      this.trailLength = renderers.length ? number(renderers[0].maxlength, 1) : 1;
      if (this.rendererType === 'spritetrail') this.noteUnsupported('spritetrail approximated as one stretched sprite');
      else if (this.rendererType !== 'sprite') this.noteUnsupported('renderer ' + this.rendererType + ' is not supported');
      this.prewarm();
    }

    noteUnsupported(name) {
      if (this.unsupported.length < 24 && this.unsupported.indexOf(name) < 0) this.unsupported.push(name);
    }

    prewarm() {
      // Start with an established cloud for particles that are already active
      // at scene time zero. Delayed emitters keep their authored starttime.
      if (this.startTime > 0) return;
      for (let i = 0; i < 60; i++) this.step(1 / 30);
    }

    makeParticle(emitter) {
      const p = {
        age: 0, life: 5, size: 100, sizeScale: 1, alpha: 1,
        color: [1, 1, 1], x: emitter.origin[0], y: emitter.origin[1], z: emitter.origin[2],
        vx: 0, vy: 0, vz: 0, rotation: 0, spin: 0,
        ox: 0, oy: 0, oz: 0,
        seed: Math.random() * TAU,
        turbulence: null
      };
      let velocitySet = false;
      for (const initializer of this.initializers) {
        const name = String(initializer.name || '').toLowerCase();
        if (name === 'lifetimerandom') {
          p.life = Math.max(0.001, randomRange(initializer.min, initializer.max, initializer.exponent));
        } else if (name === 'sizerandom') {
          p.size = Math.max(0.01, randomRange(initializer.min, initializer.max, initializer.exponent));
        } else if (name === 'colorrandom') {
          const low = initializer.min === undefined ? '0 0 0' : initializer.min;
          const high = initializer.max === undefined ? '255 255 255' : initializer.max;
          p.color = [
            lerp(colorVector(low)[0], colorVector(high)[0], Math.random()),
            lerp(colorVector(low)[1], colorVector(high)[1], Math.random()),
            lerp(colorVector(low)[2], colorVector(high)[2], Math.random())
          ];
        } else if (name === 'velocityrandom') {
          p.vx = randomRange(vec3(initializer.min, [0, 0, 0])[0], vec3(initializer.max, [0, 0, 0])[0]);
          p.vy = randomRange(vec3(initializer.min, [0, 0, 0])[1], vec3(initializer.max, [0, 0, 0])[1]);
          p.vz = randomRange(vec3(initializer.min, [0, 0, 0])[2], vec3(initializer.max, [0, 0, 0])[2]);
          velocitySet = true;
        } else if (name === 'rotationrandom') {
          if (initializer.min === undefined && initializer.max === undefined) p.rotation = Math.random() * TAU;
          else p.rotation = randomRange(vec3(initializer.min, [0, 0, 0])[2], vec3(initializer.max, [0, 0, 0])[2]);
        } else if (name === 'alpharandom') {
          p.alpha = randomRange(initializer.min === undefined ? 0 : initializer.min, initializer.max === undefined ? 1 : initializer.max);
        } else if (name === 'angularvelocityrandom') {
          p.spin = randomRange(vec3(initializer.min, [0, 0, 0])[2], vec3(initializer.max, [0, 0, 0])[2]);
        } else if (name === 'turbulentvelocityrandom') {
          p.turbulence = {
            speedMin: number(initializer.speedmin, 0),
            speedMax: number(initializer.speedmax, 0),
            scale: number(initializer.scale, 1),
            timescale: number(initializer.timescale, 1)
          };
        }
      }
      if (!velocitySet) {
        const speed = randomRange(emitter.speedMin, emitter.speedMax);
        if (speed) {
          const direction = randomVector([0, 0, 0]);
          p.vx = direction[0] * speed;
          p.vy = direction[1] * speed;
          p.vz = direction[2] * speed;
        }
      }
      return p;
    }

    spawn(emitter) {
      if (this.particles.length >= this.maxCount) return;
      const p = this.makeParticle(emitter);
      if (emitter.name === 'boxrandom') {
        p.x += randomRange(-emitter.distanceMax[0], emitter.distanceMax[0]);
        p.y += randomRange(-emitter.distanceMax[1], emitter.distanceMax[1]);
        p.z += randomRange(-emitter.distanceMax[2], emitter.distanceMax[2]);
      } else {
        const direction = randomVector([0, 0, 0]);
        const minDistance = Math.max(emitter.distanceMin[0], emitter.distanceMin[1], emitter.distanceMin[2], 0);
        const maxDistance = Math.max(emitter.distanceMax[0], emitter.distanceMax[1], emitter.distanceMax[2], minDistance);
        const distance = randomRange(minDistance, maxDistance);
        p.x += direction[0] * distance;
        p.y += direction[1] * distance;
        p.z += direction[2] * distance;
      }
      this.particles.push(p);
    }

    emit(dt) {
      for (const emitter of this.emitters) {
        if (emitter.instantaneous && !emitter.emittedInstant) {
          emitter.emittedInstant = true;
          for (let i = 0; i < emitter.instantaneous && this.particles.length < this.maxCount; i++) this.spawn(emitter);
        }
        if (!emitter.rate) continue;
        emitter.emitAccumulator += emitter.rate * dt;
        let guard = 0;
        while (emitter.emitAccumulator >= 1 && this.particles.length < this.maxCount && guard++ < 256) {
          emitter.emitAccumulator -= 1;
          this.spawn(emitter);
        }
      }
    }

    step(dt) {
      this.age += dt;
      if (this.age < this.startTime) return;
      this.emit(dt);
      const movement = this.operators.find((operator) => String(operator.name || '').toLowerCase() === 'movement');
      const gravity = movement ? vec3(movement.gravity, [0, 0, 0]) : [0, 0, 0];
      const drag = movement ? Math.max(0, number(movement.drag, 0)) : 0;
      const alive = [];
      for (const p of this.particles) {
        p.age += dt;
        if (p.age >= p.life) continue;
        let sizeScale = 1;
        let alphaScale = 1;
        // Oscillator operators produce an offset relative to the simulated
        // position; they must never accumulate over frames.
        let ox = 0, oy = 0, oz = 0;
        for (const operator of this.operators) {
          const name = String(operator.name || '').toLowerCase();
          const mask = vec3(operator.mask, [1, 1, 1]);
          if (name === 'oscillateposition') {
            const frequency = randomRange(operator.frequencymin === undefined ? 1 : operator.frequencymin, operator.frequencymax === undefined ? 1 : operator.frequencymax);
            const phase = randomRange(operator.phasemin === undefined ? 0 : operator.phasemin, operator.phasemax === undefined ? TAU : operator.phasemax);
            const scale = randomRange(operator.scalemin === undefined ? 0 : operator.scalemin, operator.scalemax === undefined ? 1 : operator.scalemax);
            const wave = Math.sin(p.age * frequency * TAU + phase + p.seed) * scale;
            ox += wave * mask[0];
            oy += wave * mask[1];
            oz += wave * mask[2];
          } else if (name === 'turbulence') {
            const timeScale = Math.max(0.0001, number(operator.timescale, 1));
            const speed = randomRange(operator.speedmin === undefined ? 0 : operator.speedmin, operator.speedmax === undefined ? 1 : operator.speedmax);
            const wave = Math.sin(p.age / timeScale * TAU + p.seed) * speed * 0.01;
            ox += wave * mask[0];
            oy += wave * mask[1];
            oz += wave * mask[2];
          } else if (name === 'alphafade') {
            const fadeIn = Math.max(0, number(operator.fadeintime, 0));
            const fadeOut = Math.max(0, number(operator.fadeouttime, 0));
            if (fadeIn > 0 && p.age < fadeIn) alphaScale *= p.age / fadeIn;
            if (fadeOut > 0 && p.age > p.life - fadeOut) alphaScale *= Math.max(0, (p.life - p.age) / fadeOut);
          } else if (name === 'alphachange') {
            const end = Math.max(0.0001, number(operator.endtime, p.life));
            const t = clamp(p.age / end, 0, 1);
            alphaScale *= lerp(number(operator.startvalue, 1), number(operator.endvalue, 0), t);
          } else if (name === 'oscillatealpha') {
            const frequency = randomRange(operator.frequencymin === undefined ? 1 : operator.frequencymin, operator.frequencymax === undefined ? 1 : operator.frequencymax);
            const scale = number(operator.scalemax, 1);
            alphaScale *= 1 - scale * 0.5 * (1 - Math.sin(p.age * frequency * TAU + p.seed));
          } else if (name === 'sizechange') {
            const start = Math.max(0, number(operator.starttime, 0));
            const end = Math.max(start + 0.0001, number(operator.endtime, p.life));
            const t = clamp((p.age - start) / (end - start), 0, 1);
            sizeScale *= lerp(number(operator.startvalue, 1), number(operator.endvalue, 1), t);
          } else if (name === 'oscillatesize') {
            const frequency = randomRange(operator.frequencymin === undefined ? 1 : operator.frequencymin, operator.frequencymax === undefined ? 1 : operator.frequencymax);
            const scale = number(operator.scalemax, 0.5);
            sizeScale *= 1 + scale * 0.5 * Math.sin(p.age * frequency * TAU + p.seed);
          } else if (name === 'controlpointattract') {
            const target = vec3(operator.origin, [0, 0, 0]);
            const dx = target[0] - p.x, dy = target[1] - p.y, dz = target[2] - p.z;
            const distance = vecLength(dx, dy, dz);
            const threshold = number(operator.threshold, 0);
            if (!threshold || distance > threshold) {
              const strength = number(operator.scale, 0) * 0.01;
              if (distance > 0.001) {
                p.vx += dx / distance * strength * dt * 60;
                p.vy += dy / distance * strength * dt * 60;
                p.vz += dz / distance * strength * dt * 60;
              }
            }
          } else if (name === 'vortex') {
            const dx = p.x, dy = p.y;
            const distance = Math.max(0.001, vecLength(dx, dy, 0));
            const inner = number(operator.distanceinner, 0);
            const outer = number(operator.distanceouter, 100);
            const speedInner = number(operator.speedinner, 0);
            const speedOuter = number(operator.speedouter, 0);
            const t = clamp((distance - inner) / Math.max(0.001, outer - inner), 0, 1);
            const speed = lerp(speedInner, speedOuter, t);
            p.vx += -dy / distance * speed * dt;
            p.vy += dx / distance * speed * dt;
          } else if (name === 'angularmovement') {
            const force = vec3(operator.force, [0, 0, 0]);
            p.spin += force[2] * dt;
          }
        }
        p.vx += gravity[0] * dt;
        p.vy += gravity[1] * dt;
        p.vz += gravity[2] * dt;
        if (drag > 0) {
          const damp = 1 / (1 + drag * dt);
          p.vx *= damp;
          p.vy *= damp;
          p.vz *= damp;
        }
        if (p.turbulence) {
          const t = p.age * Math.max(0.001, p.turbulence.timescale);
          const speed = randomRange(p.turbulence.speedMin, p.turbulence.speedMax);
          p.vx += Math.sin(t + p.seed) * speed * 0.01 * p.turbulence.scale * dt;
          p.vy += Math.cos(t * 1.13 + p.seed) * speed * 0.01 * p.turbulence.scale * dt;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.rotation += p.spin * dt;
        p.ox = ox;
        p.oy = oy;
        p.oz = oz;
        p.renderX = p.x + ox;
        p.renderY = p.y + oy;
        p.renderZ = p.z + oz;
        p.renderAlpha = clamp(p.alpha * alphaScale, 0, 1);
        p.renderSize = Math.max(0, p.size * p.sizeScale * sizeScale);
        alive.push(p);
      }
      this.particles = alive;
    }

    update(dt) {
      const step = clamp(Number(dt) || 0, 0, 0.1);
      if (step > 0) this.step(step);
    }
  }

  WWGL.ParticleSystem = ParticleSystem;
  WWGL.particleHelpers = { vec3: vec3, number: number, clamp: clamp };
})();
