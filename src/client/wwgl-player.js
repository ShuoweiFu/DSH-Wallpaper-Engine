/* WebWallGL player: lifecycle, sizing, loop, pointer and audio hooks. */
(function () {
  const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});
  const DEFAULTS = {
    apiBase: '/wallpaper-engine',
    maxDpr: 1.5,
    maxPixels: 1600 * 900,
    maxSide: 1920,
    targetFps: 60,
    autoQuality: true,
    pauseWhenHidden: true,
    pauseOffscreen: true,
    msaa: 1
  };

  class Player {
    constructor(container, options) {
      this.container = container;
      this.options = Object.assign({}, DEFAULTS, options || {});
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'wwgl-canvas';
      this.canvas.style.width = '100%';
      this.canvas.style.height = '100%';
      this.canvas.style.display = 'block';
      this.canvas.style.touchAction = 'none';
      this.container.appendChild(this.canvas);
      this.renderer = new WWGL.Renderer(this.canvas, this.options);
      this.scene = null;
      this.pkg = null;
      this.running = false;
      this.paused = false;
      this.time = 0;
      this.quality = 1;
      this.lastFrameAt = 0;
      this.lastRenderAt = 0;
      this.raf = 0;
      this.fps = 0;
      this.frames = 0;
      this.fpsAt = 0;
      this.renderMs = 0;
    this.diagnosticsSignature = '';
      this.slowFrames = 0;
      this.fastFrames = 0;
      this.startedAt = 0;
      this.cssWidth = 0;
      this.cssHeight = 0;
      this.visible = true;
      this.listeners = { state: [], error: [] };
      this.pointerHandler = (event) => this.pushPointer(event.clientX, event.clientY, event.buttons);
      this.pointerEnterHandler = () => {
        if (this.renderer) this.renderer.dispatchCursor('cursorEnter', this.pointerX, this.pointerY);
      };
      this.pointerDownHandler = (event) => {
        this.pushPointer(event.clientX, event.clientY, event.buttons);
        if (this.renderer) {
          this.renderer.dispatchCursor('cursorDown', this.pointerX, this.pointerY);
          this.renderer.dispatchCursor('cursorClick', this.pointerX, this.pointerY);
        }
      };
      this.pointerUpHandler = (event) => {
        this.pushPointer(event.clientX, event.clientY, event.buttons);
        if (this.renderer) this.renderer.dispatchCursor('cursorUp', this.pointerX, this.pointerY);
      };
      this.pointerLeaveHandler = () => {
        if (this.renderer) this.renderer.dispatchCursor('cursorLeave', this.pointerX, this.pointerY);
      };
      this.canvas.addEventListener('pointermove', this.pointerHandler);
      this.canvas.addEventListener('pointerenter', this.pointerEnterHandler);
      this.canvas.addEventListener('pointerdown', this.pointerDownHandler);
      this.canvas.addEventListener('pointerup', this.pointerUpHandler);
      this.canvas.addEventListener('pointerleave', this.pointerLeaveHandler);
      this.visibilityHandler = () => {
        if (document.hidden) this.suspend();
        else this.resume();
      };
      if (this.options.pauseWhenHidden) document.addEventListener('visibilitychange', this.visibilityHandler);
      this.observer = null;
      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(() => this.measure());
        this.observer.observe(this.container);
      } else {
        window.addEventListener('resize', this.resizeBound = () => this.measure());
      }
      this.intersection = null;
      if (this.options.pauseOffscreen && typeof IntersectionObserver !== 'undefined') {
        this.intersection = new IntersectionObserver((entries) => {
          this.visible = !!(entries && entries[0] && entries[0].isIntersecting);
          if (!this.visible) this.suspend();
          else this.resume();
        }, { threshold: 0.01 });
        this.intersection.observe(this.container);
      }
      this.measure();
    }

    pushPointer(clientX, clientY, buttons) {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, 1 - (clientY - rect.top) / rect.height));
      this.pointerX = x;
      this.pointerY = y;
      if (this.renderer) {
        this.renderer.setPointer(x, y, buttons);
        this.renderer.dispatchCursor('cursorMove', x, y);
      }
    }

    setPointer(x, y, buttons) {
      this.pointerX = Math.min(1, Math.max(0, Number(x) || 0));
      this.pointerY = Math.min(1, Math.max(0, Number(y) || 0));
      if (this.renderer) this.renderer.setPointer(this.pointerX, this.pointerY, buttons);
    }

    setUserProperties(properties) {
      if (this.renderer) this.renderer.setUserProperties(properties);
    }

    setScriptsEnabled(value) {
      if (!this.renderer) return;
      this.renderer.scriptsEnabled = value !== false;
      if (!this.renderer.scriptsEnabled) this.renderer.scriptContexts.clear();
    }

    on(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
      return () => {
        const list = this.listeners[type];
        const index = list.indexOf(fn);
        if (index >= 0) list.splice(index, 1);
      };
    }

    emit(type, value) {
      const list = this.listeners[type] || [];
      for (const fn of list) {
        try { fn(value); } catch (error) { console.warn('[webwallgl] listener failed', error); }
      }
    }

    measure() {
      const rect = this.container.getBoundingClientRect();
      const width = rect.width || this.container.clientWidth || 960;
      const height = rect.height || this.container.clientHeight || 540;
      if (Math.abs(width - this.cssWidth) < 0.5 && Math.abs(height - this.cssHeight) < 0.5) return;
      this.cssWidth = width;
      this.cssHeight = height;
      this.resize();
    }

    resize() {
      if (!this.cssWidth || !this.cssHeight) return;
      const dpr = Math.min(Number(this.options.maxDpr) || 1, window.devicePixelRatio || 1);
      let width = Math.max(1, Math.round(this.cssWidth * dpr * this.quality));
      let height = Math.max(1, Math.round(this.cssHeight * dpr * this.quality));
      const maxPixels = Math.max(4096, Number(this.options.maxPixels) || 0);
      if (maxPixels && width * height > maxPixels) {
        const scale = Math.sqrt(maxPixels / (width * height));
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      const maxSide = Math.max(256, Number(this.options.maxSide) || 0);
      if (maxSide && (width > maxSide || height > maxSide)) {
        const scale = Math.min(maxSide / width, maxSide / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
        if (this.renderer) this.renderer.resize(width, height);
      }
    }

    schedule() {
      if (this.raf || !this.running || this.paused) return;
      if (this.options.pauseWhenHidden && document.hidden) return;
      if (!this.visible) return;
      this.lastFrameAt = performance.now();
      this.raf = requestAnimationFrame((now) => this.tick(now));
    }

    suspend() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    }

    resume() {
      if (!this.running || this.paused) return;
      if (this.options.pauseWhenHidden && document.hidden) return;
      if (!this.visible) return;
      this.schedule();
    }

    tick(now) {
      this.raf = 0;
      if (!this.running || this.paused) return;
      if (this.options.pauseWhenHidden && document.hidden) return;
      if (!this.visible) return;
      const interval = 1000 / Math.max(1, Math.min(60, Number(this.options.targetFps) || 60));
      // Keep a small tolerance: at a 60 Hz display a 16.7 ms RAF delta can
      // otherwise fall just under a 16.67 ms interval and halve the rate.
      if (this.lastRenderAt && now - this.lastRenderAt < interval - 2) {
        this.raf = requestAnimationFrame((next) => this.tick(next));
        return;
      }
      const dt = Math.min(0.1, Math.max(0, (now - this.lastFrameAt) / 1000));
      this.lastFrameAt = now;
      this.lastRenderAt = now;
      let spent = 0;
      if (!this.paused) {
        this.time += dt;
        const before = performance.now();
        try {
          this.renderer.render(this.scene, this.time, dt);
        } catch (error) {
          this.emit('error', error);
          this.stop();
          return;
        }
        spent = performance.now() - before;
        this.reportDiagnostics();
      }
      this.renderMs = this.renderMs ? this.renderMs * 0.9 + spent * 0.1 : spent;
      this.frames++;
      if (this.options.autoQuality !== false) this.adaptQuality(dt);
      if (now - this.fpsAt >= 1000) {
        this.fps = this.frames * 1000 / Math.max(1, now - this.fpsAt);
        this.frames = 0;
        this.fpsAt = now;
        this.emit('state', { phase: 'running', fps: this.fps, time: this.time, quality: this.quality, renderMs: this.renderMs });
      }
      if (this.running) this.raf = requestAnimationFrame((next) => this.tick(next));
    }

    adaptQuality(dt) {
      if (!this.startedAt) this.startedAt = performance.now();
      if (performance.now() - this.startedAt < 2500) return;
      // A hidden/occluded tab is throttled by the browser to 1-30 Hz. Those
      // long frames are not GPU cost, and lowering resolution cannot fix them.
      if (typeof document !== 'undefined' && document.hidden) return;
      // Auto quality protects the 35 FPS floor the plugin targets on an
      // integrated GPU, not merely a catastrophic sub-12 FPS state. Require
      // both a slow cadence and a genuinely expensive frame so a compositor
      // throttle does not force a needless downscale.
      if (dt > 0.028 && this.renderMs > 20) {
        this.slowFrames++;
        this.fastFrames = 0;
      } else if (dt < 0.020) {
        this.fastFrames++;
        this.slowFrames = 0;
      } else {
        this.slowFrames = 0;
        this.fastFrames = 0;
      }
      if (this.slowFrames >= 10 && this.quality > 0.5) {
        this.quality = Math.max(0.5, this.quality * 0.88);
        this.slowFrames = 0;
        this.fastFrames = 0;
        this.resize();
        this.emit('state', { phase: 'quality', quality: this.quality, fps: this.fps, time: this.time });
      } else if (this.fastFrames >= 240 && this.quality < 1) {
        this.quality = Math.min(1, this.quality * 1.06);
        this.fastFrames = 0;
        this.resize();
        this.emit('state', { phase: 'quality', quality: this.quality, fps: this.fps, time: this.time });
      }
    }

    async load(sceneId) {
      // A second load() while the first package is still decoding used to finish
      // later and overwrite the newer scene, leaving the canvas on the old one.
      // Every load gets a token; stale results are dropped without touching the
      // renderer or emitting a state the UI could act on.
      const token = (this.loadToken = (this.loadToken || 0) + 1);
      this.stop();
      this.scene = null;
      this.pkg = null;
      this.time = 0;
      this.quality = 1;
      this.emit('state', { phase: 'loading', id: sceneId });
      try {
        const pkg = await WWGL.openPackage(sceneId, this.options.apiBase);
        if (token !== this.loadToken) return null;
        const scene = await WWGL.buildScene(pkg);
        if (token !== this.loadToken) return null;
        this.pkg = pkg;
        this.scene = scene;
        this.renderer.setScene(scene);
        if (Array.isArray(scene.skipped)) {
          for (const skip of scene.skipped) {
            this.renderer.diagnostics.unsupported.add('object ' + skip.name + ': ' + skip.message);
          }
        }
        if (Array.isArray(scene.unsupported)) {
          for (const item of scene.unsupported) {
            this.renderer.diagnostics.unsupported.add('layer ' + item.name + ': ' + item.message);
          }
        }
        this.emit('state', { phase: 'preloading', id: sceneId, scene: scene });
        await this.renderer.preload(scene);
        if (token !== this.loadToken) return null;
        this.emit('state', {
          phase: 'ready', id: sceneId, scene: scene, width: scene.width, height: scene.height,
          diagnostics: this.renderer.diagnostics ? this.diagnosticsSnapshot() : null
        });
        this.start();
        return scene;
      } catch (error) {
        if (token !== this.loadToken) return null;
        this.scene = null;
        this.pkg = null;
        this.emit('state', { phase: 'error', id: sceneId, error: error });
        this.emit('error', error);
        throw error;
      }
    }

    reportDiagnostics() {
      const diagnostics = this.renderer && this.renderer.diagnostics;
      if (!diagnostics) return;
      const signature = diagnostics.shaderErrors.length + ':' + diagnostics.errors.length + ':' + (diagnostics.unsupported ? diagnostics.unsupported.size : 0);
      if (signature === this.diagnosticsSignature) return;
      this.diagnosticsSignature = signature;
      this.emit('state', { phase: 'diagnostics', diagnostics: this.diagnosticsSnapshot() });
    }

    diagnosticsSnapshot() {
      const diagnostics = this.renderer && this.renderer.diagnostics;
      if (!diagnostics) return null;
      return {
        shaderErrors: Array.isArray(diagnostics.shaderErrors) ? diagnostics.shaderErrors.slice(0, 16) : [],
        errors: Array.isArray(diagnostics.errors) ? diagnostics.errors.slice(0, 16) : [],
        unsupported: diagnostics.unsupported ? Array.from(diagnostics.unsupported).slice(0, 32) : []
      };
    }

    start() {
      if (!this.scene) return;
      if (this.running) { this.resume(); return; }
      this.running = true;
      this.lastFrameAt = performance.now();
      this.lastRenderAt = 0;
      this.fpsAt = performance.now();
      this.frames = 0;
      this.startedAt = performance.now();
      this.schedule();
      this.emit('state', { phase: 'running', fps: 0, time: this.time, quality: this.quality });
    }

    stop() {
      this.running = false;
      this.suspend();
      this.emit('state', { phase: 'stopped' });
    }

    setPaused(value) {
      this.paused = !!value;
      if (this.paused) this.suspend();
      else this.resume();
      this.emit('state', { phase: this.paused ? 'paused' : 'running', fps: this.fps, time: this.time, quality: this.quality });
    }

    setQuality(value) {
      const next = Math.max(0.5, Math.min(1, Number(value) || 1));
      if (next === this.quality) return;
      this.quality = next;
      this.resize();
      this.emit('state', { phase: 'quality', quality: this.quality, fps: this.fps, time: this.time });
    }

    setTargetFps(value) {
      this.options.targetFps = Math.max(1, Math.min(60, Number(value) || 60));
    }

    setAudio(left, right) {
      if (!this.renderer) return;
      const leftBins = left || right;
      const rightBins = right || left;
      if (!leftBins || !rightBins) return;
      const count = Math.min(64, leftBins.length, rightBins.length);
      for (let i = 0; i < 64; i++) {
        this.renderer.audio.left[i] = i < count ? Number(leftBins[i]) || 0 : 0;
        this.renderer.audio.right[i] = i < count ? Number(rightBins[i]) || 0 : 0;
      }
      this.renderer.syncAudioBuffers();
    }

    // Host FFT gives a single 128-bin mono spectrum; WebWallGL shaders expect
    // 16 or 64 stereo bands, so fold the spectrum down and mirror it.
    setSpectrum(bins) {
      if (!this.renderer || !bins || !bins.length) return;
      const left = new Float32Array(64);
      const right = new Float32Array(64);
      const count = Math.min(128, bins.length);
      for (let i = 0; i < 64; i++) {
        const start = Math.floor(i * count / 64);
        const end = Math.max(start + 1, Math.floor((i + 1) * count / 64));
        let sum = 0;
        for (let j = start; j < end; j++) sum += Number(bins[j]) || 0;
        const value = sum / (end - start);
        left[i] = value;
        right[i] = value;
      }
      this.setAudio(left, right);
    }

    async audioFromMedia(mediaElement) {
      if (!mediaElement) return null;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      const context = this.audioContext || (this.audioContext = new AudioContextClass());
      if (context.state === 'suspended') await context.resume();
      const source = context.createMediaElementSource(mediaElement);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.75;
      source.connect(analyser);
      analyser.connect(context.destination);
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const left = new Float32Array(64);
      const right = new Float32Array(64);
      this.audioTimer = setInterval(() => {
        analyser.getByteFrequencyData(bins);
        for (let i = 0; i < 64; i++) {
          const value = (bins[i] || 0) / 255;
          left[i] = value;
          right[i] = value;
        }
        this.setAudio(left, right);
      }, 66);
      return { context: context, analyser: analyser, source: source };
    }

    dispose() {
      this.loadToken = (this.loadToken || 0) + 1;
      this.stop();
      if (this.audioTimer) clearInterval(this.audioTimer);
      if (this.audioContext) { try { this.audioContext.close(); } catch (error) {} }
      if (this.observer) this.observer.disconnect();
      else if (this.resizeBound) window.removeEventListener('resize', this.resizeBound);
      if (this.intersection) this.intersection.disconnect();
      if (this.options.pauseWhenHidden) document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.canvas.removeEventListener('pointermove', this.pointerHandler);
      this.canvas.removeEventListener('pointerenter', this.pointerEnterHandler);
      this.canvas.removeEventListener('pointerdown', this.pointerDownHandler);
      this.canvas.removeEventListener('pointerup', this.pointerUpHandler);
      this.canvas.removeEventListener('pointerleave', this.pointerLeaveHandler);
      if (this.renderer) this.renderer.dispose();
      if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    }
  }

  WWGL.Player = Player;
  WWGL.createPlayer = function createPlayer(container, options) {
    return new Player(container, options);
  };
})();
