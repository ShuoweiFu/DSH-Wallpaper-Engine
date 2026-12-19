/* WebWallGL renderer: WebGL2 scene painting, effect chains, textures, text. */
(function () {
  const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});

  function identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        out[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
      }
    }
    return out;
  }
  function translate(x, y, z) {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  }
  function scale(x, y, z) {
    return new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
  }
  function rotateZ(angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  function projection(width, height, centerX, centerY, zoom) {
    const sx = 2 * zoom / width;
    const sy = -2 * zoom / height;
    return new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, -centerX * sx - 1, -centerY * sy + 1, 0, 1]);
  }
  function layerProjection(width, height, flip) {
    const sx = 2 / width;
    const sy = (flip ? 2 : -2) / height;
    return new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;
  function anglesFromScript(value) {
    return [Number(value && value.x) || 0, Number(value && value.y) || 0, Number(value && value.z) || 0].map(function (angle) { return angle * DEG_TO_RAD; });
  }
  function anglesToScript(angles) {
    return new WWGL.Vec3((angles[0] || 0) * RAD_TO_DEG, (angles[1] || 0) * RAD_TO_DEG, (angles[2] || 0) * RAD_TO_DEG);
  }

  function objectScale(object) {
    // A few scene formats omit size on an autosized image. A tiny non-zero quad
    // would silently hide the layer, so use a visible fallback and let preload
    // refine it from the texture's real dimensions when one can be loaded.
    const w = Math.abs(object.size[0] * object.scale[0]);
    const h = Math.abs(object.size[1] * object.scale[1]);
    return [w > 0.0001 ? w : 256, h > 0.0001 ? h : 256];
  }

  function parentFrame(object) {
    const parent = object && object.parentObject;
    if (!parent) return identity();
    const parentWorld = parentFrame(parent);
    const angle = parent.angles[2] || 0;
    const scaleX = Number(parent.scale[0]) || 1;
    const scaleY = Number(parent.scale[1]) || 1;
    const local = multiply(
      translate(parent.origin[0], parent.origin[1], parent.origin[2] || 0),
      multiply(rotateZ(angle), scale(scaleX, scaleY, 1))
    );
    return multiply(parentWorld, local);
  }

  function objectModel(object, local) {
    const wh = objectScale(object);
    const angle = object.angles[2] || 0;
    const rotation = rotateZ(angle);
    const scaling = scale(wh[0], -wh[1], 1);
    const localTransform = multiply(multiply(translate(object.origin[0], object.origin[1], object.origin[2] || 0), rotation), scaling);
    if (local) return multiply(rotation, scaling);
    const parallax = object.__parallax;
    const withParallax = parallax && (parallax[0] || parallax[1])
      ? multiply(translate(parallax[0], parallax[1], 0), localTransform)
      : localTransform;
    return multiply(parentFrame(object), withParallax);
  }
  function settingValue(raw, fallback) {
    if (raw === undefined || raw === null) return fallback;
    if (typeof raw === 'object' && !Array.isArray(raw) && raw.value !== undefined) raw = raw.value;
    return raw === undefined || raw === null ? fallback : raw;
  }
  function settingNumber(raw, fallback) {
    const value = settingValue(raw, fallback);
    const parsed = typeof value === 'number' ? value : parseFloat(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  function particleModel(object) {
    const scaleX = Number(object.scale[0]) || 1;
    const scaleY = Number(object.scale[1]) || 1;
    const local = multiply(
      translate(object.origin[0], object.origin[1], object.origin[2] || 0),
      multiply(rotateZ(object.angles[2] || 0), scale(scaleX, scaleY, 1))
    );
    const parallax = object.__parallax;
    const withParallax = parallax && (parallax[0] || parallax[1])
      ? multiply(translate(parallax[0], parallax[1], 0), local)
      : local;
    return multiply(parentFrame(object), withParallax);
  }
  function parseArray(value, length, fallback) {
    if (Array.isArray(value)) {
      const out = value.slice(0, length).map(Number);
      while (out.length < length) out.push(Number(fallback[out.length]) || 0);
      return out;
    }
    if (typeof value === 'string') {
      const parts = value.trim().split(/\s+/).map(Number);
      const out = parts.slice(0, length);
      while (out.length < length) out.push(Number(fallback[out.length]) || 0);
      return out;
    }
    if (typeof value === 'number') return [value, value, value, value].slice(0, length);
    return fallback.slice();
  }

  const WHITE = { w: 1, h: 1 };

  class Renderer {
    constructor(canvas, options) {
      this.canvas = canvas;
      this.options = options || {};
      this.gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: true, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: this.options.preserveDrawingBuffer === true });
      if (!this.gl) throw new Error('WebGL2 is not available');
      this.gl.getExtension('EXT_color_buffer_float');
      // Explicit hardware MSAA for the scene canvas: a multisampled FBO is the
      // render target, and render() resolves it to the default framebuffer with
      // blitFramebuffer. 1 = off; 2/4/8/16 request N samples and are clamped to
      // the GPU's MAX_SAMPLES when the target is created.
      const requestedMsaa = Number(this.options.msaa);
      this.msaaRequested = [2, 4, 8, 16].includes(requestedMsaa) ? requestedMsaa : 1;
      this.msaaTarget = null;
      this.s3tc = this.gl.getExtension('WEBGL_compressed_texture_s3tc');
      this.dxtFormats = {
        dxt1: this.s3tc ? this.s3tc.COMPRESSED_RGB_S3TC_DXT1_EXT : 0x83F0,
        dxt3: this.s3tc ? this.s3tc.COMPRESSED_RGBA_S3TC_DXT3_EXT : 0x83F2,
        dxt5: this.s3tc ? this.s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT : 0x83F3
      };
      this.maxTexture = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) || 4096;
      // Wallpaper Engine packages routinely ship 8192px artwork. A single
      // 7920x4436 RGBA upload is ~140 MB, and on an integrated GPU that is
      // enough to push the shared-memory budget over the edge when the glass
      // renderer is alive too. Cap decoded sides at 4096 (still 2.5x a 1600px
      // scene stage) so the scene keeps its detail without the 4x memory bill.
      this.maxTextureSide = Math.max(512, Math.min(this.maxTexture, Number(this.options.maxTextureSide) || 4096));
      this.maxLayerSize = Math.max(256, Math.min(this.maxTexture, Number(this.options.maxLayerSize) || 1920));
      this.decodeDxt = this.options.decodeDxt === true;
      this.gl.pixelStorei(this.gl.UNPACK_ALIGNMENT, 1);
      this.width = canvas.width;
      this.height = canvas.height;
      this.pkg = null;
      this.scene = null;
      this.time = 0;
      // Pointer is normalised to 0..1 over the canvas, matching the convention
      // scene shaders and camera-parallax scripts expect.
      this.pointer = [0.5, 0.5];
      this.pointerButtons = 0;
      this.parallaxOffset = [0, 0];
      this.parallaxFactor = 0;
      this.cameraShakeOffset = [0, 0];
      this.cameraShakeTime = 0;
      this.particleVao = null;
      this.particleBuffer = null;
      this.scriptsEnabled = this.options.scripts !== false;
      this.userProperties = {};
      this.textures = new Map();
      this.fbos = new Map();
      this.textStates = new Map();
      this.scriptContexts = new Map();
      this.layerProxies = new Map();
      this.animationProxies = new Map();
      this.shaderErrors = new Map();
      this.diagnostics = { shaderErrors: [], errors: [], unsupported: new Set() };
      this.audio = { left: new Float32Array(64), right: new Float32Array(64) };
      this.audioBuffers = [];
      WWGL.onShaderError = (key, error) => {
        const message = String((error && error.message) || error);
        this.diagnostics.shaderErrors.push({ key: key, message: message });
        if (this.diagnostics.shaderErrors.length > 32) this.diagnostics.shaderErrors.shift();
        console.warn('[webwallgl] shader failed', key, message);
      };
      this.initGeometry();
      this.initTextures();
    }

    initGeometry() {
      const gl = this.gl;
      this.quadVao = gl.createVertexArray();
      gl.bindVertexArray(this.quadVao);
      const objectPositions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0]);
      const objectUvs = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]);
      this.objectProgram = this.makeQuadBuffers(objectPositions, objectUvs);
      const fullPositions = new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]);
      const fullUvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
      this.fullProgram = this.makeQuadBuffers(fullPositions, fullUvs);
      gl.bindVertexArray(null);
      this.indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3]), gl.STATIC_DRAW);
      this.objectVao = this.makeVao(this.objectProgram, objectPositions, objectUvs);
      this.fullVao = this.makeVao(this.fullProgram, fullPositions, fullUvs);
    }

    makeQuadBuffers(positions, uvs) {
      const gl = this.gl;
      const positionBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      const uvBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      return { positionBuffer: positionBuffer, uvBuffer: uvBuffer };
    }

    makeVao(buffers, positions, uvs) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.positionBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.uvBuffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bindVertexArray(null);
      return vao;
    }

    initTextures() {
      const gl = this.gl;
      this.whiteTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.blackTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.blackTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    setScene(scene) {
      if (this.scene && this.scene !== scene) this.releaseScene();
      this.scene = scene;
      this.pkg = scene.pkg;
    }

    releaseScene() {
      const gl = this.gl;
      const white = this.whiteTexture;
      for (const entry of this.textures.values()) {
        Promise.resolve(entry).then(function (value) {
          if (value && value.texture && value.texture !== white) gl.deleteTexture(value.texture);
        }).catch(function () {});
      }
      this.textures.clear();
      for (const fbo of this.fbos.values()) {
        gl.deleteFramebuffer(fbo.framebuffer);
        gl.deleteTexture(fbo.texture);
      }
      this.fbos.clear();
      for (const state of this.textStates.values()) {
        if (state.texture) gl.deleteTexture(state.texture);
      }
      this.textStates.clear();
      this.scriptContexts.clear();
      this.audioBuffers.length = 0;
    }

    dispose() {
      const gl = this.gl;
      this.disposeMsaaTarget();
      for (const entry of this.textures.values()) {
        if (!entry) continue;
        if (typeof entry.then === "function") {
          entry.then(function (value) { if (value && value.texture) gl.deleteTexture(value.texture); }).catch(function () {});
        } else if (entry.texture) {
          gl.deleteTexture(entry.texture);
        }
      }
      for (const state of this.textStates.values()) {
        if (state.texture) gl.deleteTexture(state.texture);
      }
      for (const fbo of this.fbos.values()) {
        gl.deleteFramebuffer(fbo.framebuffer);
        gl.deleteTexture(fbo.texture);
      }
      this.textStates.clear();
      this.fbos.clear();
      this.textures.clear();
      if (this.whiteTexture) gl.deleteTexture(this.whiteTexture);
      if (this.blackTexture) gl.deleteTexture(this.blackTexture);
      this.whiteTexture = null;
      this.blackTexture = null;
      if (gl.__wwglPrograms) {
        for (const info of gl.__wwglPrograms.values()) if (info && info.program) gl.deleteProgram(info.program);
        gl.__wwglPrograms.clear();
      }
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    }

    async createTextureBitmap(blob) {
      let bitmap = await createImageBitmap(blob);
      const longest = Math.max(bitmap.width, bitmap.height);
      if (longest <= this.maxTextureSide) return bitmap;
      try {
        const factor = this.maxTextureSide / longest;
        const scaled = await createImageBitmap(bitmap, {
          resizeWidth: Math.max(1, Math.round(bitmap.width * factor)),
          resizeHeight: Math.max(1, Math.round(bitmap.height * factor)),
          resizeQuality: 'high'
        });
        bitmap.close?.();
        return scaled;
      } catch (error) {
        // Resizing is an optimization, not a requirement: keep the original
        // when this build cannot resize an ImageBitmap in one step.
        console.warn('[webwallgl] texture resize failed', error);
        return bitmap;
      }
    }

    async texture(path) {
      const key = String(path || '');
      if (this.textures.has(key)) return this.textures.get(key);
      const promise = this.loadTexture(key);
      this.textures.set(key, promise);
      return promise;
    }

    async loadTexture(path) {
      const gl = this.gl;
      const pkg = this.pkg;
      if (!pkg || !path) return { texture: this.whiteTexture, w: 1, h: 1, placeholder: true };
      try {
        if (/\.(png|jpe?g|webp|gif)$/i.test(path)) {
          const buffer = await pkg.bytes(path);
          const mime = /\.png$/i.test(path) ? 'image/png' : /\.gif$/i.test(path) ? 'image/gif' : /\.webp$/i.test(path) ? 'image/webp' : 'image/jpeg';
          const bitmap = await this.createTextureBitmap(new Blob([buffer], { type: mime }));
          const texture = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          const size = { w: bitmap.width, h: bitmap.height };
          bitmap.close();
          return { texture: texture, w: size.w, h: size.h };
        }
        const buffer = await pkg.bytes(path);
        const tex = WWGL.parseTex(new Uint8Array(buffer));
        if (tex.width > this.maxTexture || tex.height > this.maxTexture) throw new Error('texture exceeds WebGL limits: ' + tex.width + 'x' + tex.height);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        const first = tex.mips[0];
        // Many TEX files pad a logical frame into a larger power-of-two atlas.
        // Drawing the whole atlas on a quad squeezes the artwork and leaves the
        // unused padding visible, so upload only the declared frame.
        const frameW = Math.min(tex.frameWidth || first.width, first.width);
        const frameH = Math.min(tex.frameHeight || first.height, first.height);
        let uploadW = tex.width;
        let uploadH = tex.height;
        let mappedW = frameW;
        let mappedH = frameH;
        if (!first.encoded && (frameW !== first.width || frameH !== first.height)) {
          const full = WWGL.mipToRgba(tex, first);
          const cropped = new Uint8Array(frameW * frameH * 4);
          for (let y = 0; y < frameH; y++) {
            const src = y * first.width * 4;
            cropped.set(full.subarray(src, src + frameW * 4), y * frameW * 4);
          }
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, frameW, frameH, 0, gl.RGBA, gl.UNSIGNED_BYTE, cropped);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          return { texture: texture, w: frameW, h: frameH, mappedW: frameW, mappedH: frameH, tex: tex };
        }
        if (first.encoded) {
          const blob = new Blob([first.data], { type: first.mime || 'image/png' });
          const bitmap = await this.createTextureBitmap(blob);
          const bitmapW = bitmap.width;
          const bitmapH = bitmap.height;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          bitmap.close();
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          // The decoded PNG may have been downscaled to fit the texture budget.
          // Encoded payloads contain only the logical frame (no atlas padding),
          // so the uploaded bitmap is the whole mapped image.
          uploadW = bitmapW;
          uploadH = bitmapH;
          mappedW = bitmapW;
          mappedH = bitmapH;
        } else {
          const format = tex.format;
          const compressed = !this.decodeDxt && (format === 'dxt1' || format === 'dxt3' || format === 'dxt5');
          let mipComplete = false;
          if (compressed) {
            const dxt = this.dxtFormats[format] || 0;
            try {
              for (let level = 0; level < tex.mips.length; level++) {
                const mip = tex.mips[level];
                gl.compressedTexImage2D(gl.TEXTURE_2D, level, dxt, mip.width, mip.height, 0, mip.data);
              }
              const lastMip = tex.mips[tex.mips.length - 1];
              mipComplete = tex.mips.length > 1 && lastMip.width === 1 && lastMip.height === 1;
            } catch (error) {
              console.warn('[webwallgl] S3TC upload failed; decoding in JS', path, error);
              const rgba = WWGL.mipToRgba(tex, tex.mips[0]);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tex.mips[0].width, tex.mips[0].height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            }
          } else {
            const levels = (format === 'dxt1' || format === 'dxt3' || format === 'dxt5') ? 1 : tex.mips.length;
            for (let level = 0; level < levels; level++) {
              const mip = tex.mips[level];
              if (format === 'dxt1' || format === 'dxt3' || format === 'dxt5') {
                const rgba = WWGL.mipToRgba(tex, mip);
                gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, mip.width, mip.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
              } else if (format === 'r') {
                gl.texImage2D(gl.TEXTURE_2D, level, gl.R8, mip.width, mip.height, 0, gl.RED, gl.UNSIGNED_BYTE, mip.data);
              } else if (format === 'rg') {
                gl.texImage2D(gl.TEXTURE_2D, level, gl.RG8, mip.width, mip.height, 0, gl.RG, gl.UNSIGNED_BYTE, mip.data);
              } else {
                gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, mip.width, mip.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, mip.data);
              }
            }
            const lastMip = tex.mips[levels - 1];
            mipComplete = levels > 1 && lastMip.width === 1 && lastMip.height === 1;
          }
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipComplete ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        }
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
        return { texture: texture, w: uploadW, h: uploadH, mappedW: mappedW, mappedH: mappedH, tex: tex };
      } catch (error) {
        console.warn('[webwallgl] texture failed', path, error);
        this.textures.set(path, Promise.resolve({ texture: this.whiteTexture, w: 1, h: 1, error: error }));
        return { texture: this.whiteTexture, w: 1, h: 1, error: error };
      }
    }

    textureSync(path) {
      if (!path) return { texture: this.whiteTexture, w: 1, h: 1 };
      const entry = this.textures.get(path);
      if (!entry) { this.texture(path); return { texture: this.whiteTexture, w: 1, h: 1, loading: true }; }
      if (entry.__resolved) return entry.__resolved;
      if (entry.texture) return entry;
      return { texture: this.whiteTexture, w: 1, h: 1, loading: true };
    }

    async preload(scene) {
      const paths = new Set();
      const fonts = new Set();
      const addTexture = (path) => { if (path && !/^(util\/white|util\/black|cookie\/flashlight2|effects\/.*)$/i.test(path)) paths.add(path); };
      for (const object of scene.objects) {
        if (object.material) {
          for (const pass of object.material.passes) {
            for (const name of pass.textures) {
              const path = WWGL.resolveTexturePath(scene.pkg, pass.path, name);
              if (path) addTexture(path);
            }
          }
        }
        for (const effect of object.effects) {
          for (const pass of effect.passes) {
            for (const binding of pass.bindings) {
              if (binding && binding.kind === 'texture') addTexture(binding.path);
            }
          }
        }
        if (object.text && object.text.font) fonts.add(object.text.font);
        if (object.particle && object.particle.texturePath) addTexture(object.particle.texturePath);
      }
      const list = Array.from(paths);
      let index = 0;
      const loadNext = async () => {
        while (index < list.length) {
          const path = list[index++];
          await this.texture(path);
        }
      };
      await Promise.all([loadNext(), loadNext(), loadNext(), loadNext()]);
      for (const path of fonts) {
        try {
          const name = await scene.pkg.font(path);
          for (const object of scene.objects) if (object.text && object.text.font === path) object.text.fontName = name;
        } catch (error) {
          console.warn('[webwallgl] font failed', path, error);
        }
      }
      // Mark resolved promises for synchronous lookups.
      for (const [path, promise] of this.textures) {
        const value = await promise;
        this.textures.set(path, value);
      }
    }

    getFbo(key, width, height) {
      const gl = this.gl;
      const cacheKey = key + '|' + width + 'x' + height;
      if (this.fbos.has(cacheKey)) return this.fbos.get(cacheKey);
      const prefix = key + '|';
      for (const [existingKey, fbo] of this.fbos) {
        if (existingKey.indexOf(prefix) === 0) {
          gl.deleteFramebuffer(fbo.framebuffer);
          gl.deleteTexture(fbo.texture);
          this.fbos.delete(existingKey);
        }
      }
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const value = { framebuffer: framebuffer, texture: texture, width: width, height: height };
      this.fbos.set(cacheKey, value);
      return value;
    }

    makeProgram(pass, combos) {
      const gl = this.gl;
      const shader = pass.shader || {};
      let vertexSource, fragmentSource, key;
      if (!shader.name || shader.builtin) {
        const builtin = WWGL.builtinShader(shader.name || 'genericimage4');
        vertexSource = builtin.vertex;
        fragmentSource = builtin.fragment;
        key = 'builtin:' + builtin.builtin;
      } else {
        const meta = pass.meta || { combos: {}, uniforms: {} };
        const translationCombos = Object.assign({}, combos || {});
        vertexSource = pass.vertex ? WWGL.translateShader(pass.vertex, 'vertex', translationCombos, meta) : null;
        fragmentSource = pass.fragment ? WWGL.translateShader(pass.fragment, 'fragment', translationCombos, meta) : null;
        if (!vertexSource || !fragmentSource) return null;
        key = 'shader:' + shader.name + '|' + JSON.stringify(translationCombos);
      }
      const info = WWGL.compileProgram(gl, key, vertexSource, fragmentSource);
      if (!info && !this.shaderErrors.has(key)) {
        this.shaderErrors.set(key, true);
      }
      return info;
    }

    setBlend(mode) {
      const gl = this.gl;
      gl.enable(gl.BLEND);
      const name = String(mode || 'normal').toLowerCase();
      // Fixed-function blending cannot express every Wallpaper Engine mode;
      // the common modes are mapped to their nearest WebGL equivalent, and the
      // rest fall back to straight alpha instead of disappearing.
      if (name === 'additive' || name === 'alphatoadditive') gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      else if (name === 'premultiplied' || name === 'premultipliedalpha') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else if (name === 'multiply') gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
      else if (name === 'screen') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      else if (name === 'alphatocoverage') gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    applyPassState(pass) {
      const gl = this.gl;
      if (!pass || pass.depthtest === 'disabled') gl.disable(gl.DEPTH_TEST);
      else {
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
      }
      if (pass && pass.depthwrite === 'enabled') gl.depthMask(true);
      else gl.depthMask(false);
      if (!pass || pass.cullmode === 'nocull') gl.disable(gl.CULL_FACE);
      else {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(pass.cullmode === 'front' ? gl.FRONT : gl.BACK);
      }
    }

    maxSamples() {
      const max = Number(this.gl.getParameter(this.gl.MAX_SAMPLES));
      return Number.isFinite(max) && max > 1 ? max : 1;
    }

    disposeMsaaTarget() {
      const gl = this.gl;
      if (!this.msaaTarget) return;
      gl.deleteFramebuffer(this.msaaTarget.framebuffer);
      gl.deleteRenderbuffer(this.msaaTarget.color);
      gl.deleteRenderbuffer(this.msaaTarget.depth);
      this.msaaTarget = null;
    }

    ensureMsaaTarget() {
      const gl = this.gl;
      if (this.msaaRequested <= 1) {
        this.disposeMsaaTarget();
        return null;
      }
      const width = Math.max(1, this.width || this.canvas.width);
      const height = Math.max(1, this.height || this.canvas.height);
      const samples = Math.max(1, Math.min(this.msaaRequested, this.maxSamples()));
      if (samples <= 1) {
        this.disposeMsaaTarget();
        return null;
      }
      if (this.msaaTarget && this.msaaTarget.width === width
        && this.msaaTarget.height === height && this.msaaTarget.samples === samples) {
        return this.msaaTarget;
      }
      this.disposeMsaaTarget();
      const framebuffer = gl.createFramebuffer();
      const color = gl.createRenderbuffer();
      const depth = gl.createRenderbuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      if (!complete) {
        gl.deleteFramebuffer(framebuffer);
        gl.deleteRenderbuffer(color);
        gl.deleteRenderbuffer(depth);
        return null;
      }
      this.msaaTarget = { framebuffer, color, depth, width, height, samples };
      return this.msaaTarget;
    }

    bindScreen() {
      const gl = this.gl;
      const target = this.ensureMsaaTarget();
      if (target) gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
    }

    resolveMsaa() {
      const gl = this.gl;
      const target = this.msaaTarget;
      if (!target) return;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.framebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, target.width, target.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    bindTarget(target, width, height) {
      const gl = this.gl;
      if (target) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, target.width, target.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        this.bindScreen();
      }
    }

    bindPassTextures(pass, context) {
      const gl = this.gl;
      const bound = [];
      const count = 8;
      for (let i = 0; i < count; i++) {
        let value = { texture: this.whiteTexture, w: 1, h: 1 };
        const binding = context.bindings && context.bindings[i];
        if (binding) {
          if (binding.kind === 'previous') value = context.previous || value;
          else if (binding.kind === 'fbo') value = context.fbos && context.fbos[binding.name] ? context.fbos[binding.name] : value;
          else if (binding.kind === 'texture') value = context.textureLookup(binding.path);
        } else if (pass.textures[i]) {
          const path = WWGL.resolveTexturePath(context.pkg, pass.path, pass.textures[i]);
          if (path) value = context.textureLookup(path);
        }
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, value.texture || this.whiteTexture);
        bound.push(value);
      }
      return bound;
    }

    setUniforms(info, pass, context) {
      const gl = this.gl;
      const uniforms = info.uniforms;
      const values = context.uniforms || {};
      const bound = context.boundTextures || [];
      const textureCount = 8;
      for (let i = 0; i < textureCount; i++) {
        const uniformName = 'g_Texture' + i;
        if (!uniforms[uniformName]) continue;
        gl.activeTexture(gl.TEXTURE0 + i);
        const value = bound[i] || { w: 1, h: 1 };
        gl.bindTexture(gl.TEXTURE_2D, value.texture || this.whiteTexture);
        gl.uniform1i(uniforms[uniformName].location, i);
        const resName = uniformName + 'Resolution';
        if (uniforms[resName]) {
          const w = value.w || 1, h = value.h || 1;
          // XY = physical texture size, ZW = mapped (unpadded) size.
          // Textures are uploaded cropped to their logical frame, so both are equal.
          gl.uniform4f(uniforms[resName].location, w, h, value.mappedW || w, value.mappedH || h);
        }
      }
      function set(name, value) {
        const uniform = uniforms[name];
        if (!uniform) return;
        if (uniform.type === gl.SAMPLER_2D) return;
        const location = uniform.location;
        if (value === undefined || value === null) return;
        const IsVec3 = WWGL.Vec3 && value instanceof WWGL.Vec3;
        const IsVec2 = WWGL.Vec2 && value instanceof WWGL.Vec2;
        if (Array.isArray(value) || value instanceof Float32Array || IsVec3 || IsVec2) {
          if (IsVec3) {
            if (uniform.type === gl.FLOAT_VEC4) gl.uniform4f(location, value.x, value.y, value.z, 1);
            else if (uniform.type === gl.FLOAT_VEC2) gl.uniform2f(location, value.x, value.y);
            else gl.uniform3f(location, value.x, value.y, value.z);
            return;
          }
          if (IsVec2) { gl.uniform2f(location, value.x, value.y); return; }
          const length = value.length;
          if (uniform.type === gl.FLOAT_VEC4) gl.uniform4f(location, value[0] || 0, value[1] || 0, value[2] || 0, value[3] || 0);
          else if (uniform.type === gl.FLOAT_VEC3) gl.uniform3f(location, value[0] || 0, value[1] || 0, value[2] || 0);
          else if (uniform.type === gl.FLOAT_VEC2) gl.uniform2f(location, value[0] || 0, value[1] || 0);
          else if (uniform.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(location, false, value);
          else if (uniform.type === gl.FLOAT_MAT3) gl.uniformMatrix3fv(location, false, value);
          else if (uniform.size > 1) gl.uniform1fv(location, value);
          else gl.uniform1f(location, value[0] || 0);
          return;
        }
        if (typeof value === 'string') {
          const parts = value.trim().split(/\s+/).map(Number);
          if (parts.length === 4) gl.uniform4f(location, parts[0], parts[1], parts[2], parts[3]);
          else if (parts.length === 3) gl.uniform3f(location, parts[0], parts[1], parts[2]);
          else if (parts.length === 2) gl.uniform2f(location, parts[0], parts[1]);
          else if (parts.length === 1) gl.uniform1f(location, parts[0]);
          return;
        }
        if (typeof value === 'number') {
          if (uniform.type === gl.INT || uniform.type === gl.BOOL || uniform.type === gl.SAMPLER_2D) gl.uniform1i(location, value);
          else gl.uniform1f(location, value);
          return;
        }
        if (typeof value === 'boolean') { gl.uniform1i(location, value ? 1 : 0); return; }
      }
      set('g_ModelViewProjectionMatrix', context.mvp || identity());
      set('g_Time', context.time);
      set('g_TimeDelta', context.dt);
      set('g_FrameTime', context.dt);
      set('g_ScreenResolution', [this.width, this.height]);
      set('g_PointerPosition', this.pointer);
      set('g_Color', context.color);
      set('g_Brightness', context.brightness);
      set('g_Alpha', context.alpha);
      if (uniforms.g_AudioSpectrum16Left) gl.uniform1fv(uniforms.g_AudioSpectrum16Left.location, this.audio.left.subarray(0, 16));
      if (uniforms.g_AudioSpectrum16Right) gl.uniform1fv(uniforms.g_AudioSpectrum16Right.location, this.audio.right.subarray(0, 16));
      if (uniforms.g_AudioSpectrum32Left) gl.uniform1fv(uniforms.g_AudioSpectrum32Left.location, this.audio.left.subarray(0, 32));
      if (uniforms.g_AudioSpectrum32Right) gl.uniform1fv(uniforms.g_AudioSpectrum32Right.location, this.audio.right.subarray(0, 32));
      if (uniforms.g_AudioSpectrum64Left) gl.uniform1fv(uniforms.g_AudioSpectrum64Left.location, this.audio.left);
      if (uniforms.g_AudioSpectrum64Right) gl.uniform1fv(uniforms.g_AudioSpectrum64Right.location, this.audio.right);
      for (const name in values) set(name, values[name]);
    }

    drawQuad(fullscreen, mvp, program, pass, context) {
      const gl = this.gl;
      gl.useProgram(program.program);
      gl.bindVertexArray(fullscreen ? this.fullVao : this.objectVao);
      this.bindTarget(context.target, context.targetWidth, context.targetHeight);
      if (context.clear) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      this.setBlend(pass.blending);
      this.applyPassState(pass);
      context.mvp = mvp;
      this.setUniforms(program, pass, Object.assign({ boundTextures: context.boundTextures }, context));
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }

    materialSupportPass(pass, object) {
      const combos = Object.assign({}, pass.combos);
      // A material may rely on shader defaults; translation handles those.
      const program = this.makeProgram(pass, combos);
      if (!program) return null;
      const textureLookup = (path) => this.textureSync(path);
      const boundTextures = [];
      for (let i = 0; i < 8; i++) {
        const name = pass.textures[i];
        const path = name ? WWGL.resolveTexturePath(this.pkg, pass.path, name) : null;
        boundTextures.push(path ? textureLookup(path) : { texture: this.whiteTexture, w: 1, h: 1 });
      }
      const uniforms = Object.assign({}, pass.uniformValues || {});
      return { program: program, pass: pass, boundTextures: boundTextures, uniforms: uniforms };
    }

    drawMaterial(pass, object, target, mvp, fullscreen, previous) {
      const support = this.materialSupportPass(pass, object);
      if (!support) return;
      const color = [object.color[0], object.color[1], object.color[2], object.alpha];
      const context = {
        pkg: this.pkg,
        target: target,
        targetWidth: target ? target.width : this.width,
        targetHeight: target ? target.height : this.height,
        clear: false,
        previous: previous,
        textureLookup: (path) => this.textureSync(path),
        boundTextures: support.boundTextures,
        uniforms: support.uniforms,
        color: color,
        brightness: object.brightness,
        alpha: object.alpha,
        time: this.time,
        dt: this.lastDt || 0
      };
      this.drawQuad(fullscreen, mvp, support.program, support.pass, context);
    }

    drawSolid(object, target, mvp, fullscreen, previous) {
      const gl = this.gl;
      const builtin = WWGL.builtinSolid;
      const program = WWGL.compileProgram(gl, 'builtin:solid', builtin.vertex, builtin.fragment);
      if (!program) return;
      const color = [object.color[0], object.color[1], object.color[2], object.alpha];
      this.drawQuad(fullscreen, mvp, program, { blending: 'normal' }, {
        target: target,
        targetWidth: target ? target.width : this.width,
        targetHeight: target ? target.height : this.height,
        clear: false,
        previous: previous,
        textureLookup: () => this.whiteTexture,
        boundTextures: [{ texture: this.whiteTexture, w: 1, h: 1 }],
        uniforms: {},
        color: color,
        brightness: object.brightness,
        alpha: object.alpha,
        time: this.time,
        dt: this.lastDt || 0
      });
    }

    drawObjectToScreen(object) {
      const model = objectModel(object);
      const mvp = multiply(this.projection, model);
      if (object.material && object.material.passes.length) {
        for (const pass of object.material.passes) this.drawMaterial(pass, object, null, mvp, false, null);
      } else {
        this.drawSolid(object, null, mvp, false, null);
      }
    }

    effectFbo(effect, name, layerW, layerH, owner) {
      const def = effect.fbos.find(function (item) { return item.name === name; });
      // Effect scales below 1 are used for half- and quarter-resolution blur
      // chains; clamping them to 1 made those effects render at full size.
      const scaleValue = def ? Math.max(0.05, Number(def.scale) || 1) : 1;
      const width = Math.max(1, Math.min(this.maxTexture, Math.floor(layerW / scaleValue)));
      const height = Math.max(1, Math.min(this.maxTexture, Math.floor(layerH / scaleValue)));
      return this.getFbo('fx:' + (owner || 'shared') + ':' + name, width, height);
    }

    /**
     * Paint a finished layer texture at the object's world transform. Used for
     * effects whose last pass writes to a named FBO instead of the screen.
     */
    drawTextureToScreen(texture, object) {
      if (!texture) return;
      const program = WWGL.compileProgram(this.gl, 'builtin:image', WWGL.builtinImage.vertex, WWGL.builtinImage.fragment);
      if (!program) return;
      const mvp = multiply(this.projection, objectModel(object));
      this.drawQuad(false, mvp, program, { blending: 'normal' }, {
        target: null,
        targetWidth: this.width,
        targetHeight: this.height,
        clear: false,
        previous: null,
        textureLookup: () => texture,
        boundTextures: [texture],
        uniforms: {},
        color: [object.color[0], object.color[1], object.color[2], object.alpha],
        brightness: object.brightness,
        alpha: object.alpha,
        time: this.time,
        dt: this.lastDt || 0
      });
    }

    drawObjectWithEffects(object, drawBase, options) {
      const layerOptions = options || {};
      const model = layerOptions.worldModel || objectModel(object);
      const wh = layerOptions.bounds || objectScale(object);
      const w = Math.max(1, wh[0]);
      const h = Math.max(1, wh[1]);
      const baseScale = Math.min(2, Math.max(0.05, this.height / Math.max(1, this.scene.height)));
      const desiredSize = Math.max(w, h) * baseScale;
      const layerFit = Math.min(1, this.maxLayerSize / Math.max(1, desiredSize));
      const renderScale = Math.max(0.05, baseScale * layerFit);
      const layerW = Math.max(1, Math.min(this.maxTexture, Math.round(w * renderScale)));
      const layerH = Math.max(1, Math.min(this.maxTexture, Math.round(h * renderScale)));
      const layerProj = layerProjection(w, h, true);
      const base = this.getFbo('base:' + object.id, layerW, layerH);
      const layerModel = layerOptions.layerModel || objectModel(object, true);
      const baseMvp = multiply(layerProj, layerModel);
      // Base object into a layer whose v=0 is the object's top.
      this.bindTarget(base, layerW, layerH);
      const gl = this.gl;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (drawBase) {
        drawBase(base, baseMvp, layerW, layerH);
      } else if (object.material && object.material.passes.length) {
        for (const pass of object.material.passes) {
          this.drawMaterial(pass, object, base, baseMvp, false, null);
        }
      } else {
        this.drawSolid(object, base, baseMvp, false, null);
      }
      let input = { texture: base.texture, w: layerW, h: layerH };
      let drewToScreen = false;
      const effects = object.effects;
      for (let effectIndex = 0; effectIndex < effects.length; effectIndex++) {
        const effect = effects[effectIndex];
        const isLast = effectIndex === effects.length - 1;
        const targetFbos = {};
        const named = (effect.loaded && effect.loaded.fbos) || [];
        for (const def of named) targetFbos[def.name] = this.effectFbo(effect, def.name, layerW, layerH, object.id);
        let lastTarget = null;
        for (let passIndex = 0; passIndex < effect.passes.length; passIndex++) {
          const fxPass = effect.passes[passIndex];
          const pass = fxPass.material;
          const combos = fxPass.combos;
          const program = this.makeProgram(pass, combos);
          if (!program) continue;
          const isFinal = !fxPass.target;
          let target = null;
          let targetW = this.width, targetH = this.height;
          let mvp = multiply(this.projection, model);
          let fullscreen = false;
          let clear = true;
          if (!isFinal) {
            target = targetFbos[fxPass.target] || this.effectFbo(effect, 'undeclared', layerW, layerH, object.id);
            targetW = target.width;
            targetH = target.height;
            mvp = identity();
            fullscreen = true;
          } else if (!isLast) {
            target = this.getFbo('chain:' + object.id + ':' + effectIndex, layerW, layerH);
            targetW = target.width;
            targetH = target.height;
            mvp = multiply(layerProj, layerModel);
            clear = true;
          } else {
            target = null;
            mvp = multiply(this.projection, model);
            clear = false;
          }
          const bindings = fxPass.bindings.slice();
          const boundTextures = [];
          const fboLookup = {};
          for (const name in targetFbos) fboLookup[name] = { texture: targetFbos[name].texture, w: targetFbos[name].width, h: targetFbos[name].height };
          for (let i = 0; i < 8; i++) {
            const binding = bindings[i];
            let value = { texture: this.whiteTexture, w: 1, h: 1 };
            if (binding) {
              if (binding.kind === 'previous') value = input;
              else if (binding.kind === 'fbo') value = fboLookup[binding.name] || value;
              else if (binding.kind === 'texture') value = this.textureSync(binding.path);
            } else {
              const path = pass.textures && pass.textures[i] ? WWGL.resolveTexturePath(this.pkg, pass.path, pass.textures[i]) : null;
              if (path) value = this.textureSync(path);
              else if (i === 0) value = input;
            }
            boundTextures.push(value);
          }
          const uniforms = {};
          for (const uniformName in fxPass.uniforms) {
            const descriptor = fxPass.uniforms[uniformName];
            uniforms[uniformName] = descriptor.value;
          }
          const context = {
            target: target,
            targetWidth: targetW,
            targetHeight: targetH,
            clear: clear,
            previous: input,
            textureLookup: (path) => this.textureSync(path),
            boundTextures: boundTextures,
            uniforms: uniforms,
            color: [object.color[0], object.color[1], object.color[2], object.alpha],
            brightness: object.brightness,
            alpha: object.alpha,
            time: this.time,
            dt: this.lastDt || 0
          };
          this.drawQuad(fullscreen, mvp, program, pass, context);
          if (target) {
            input = { texture: target.texture, w: target.width, h: target.height };
            lastTarget = input;
          } else if (isLast) {
            drewToScreen = true;
          }
        }
        // An effect whose passes all write to named FBOs still needs to show
        // its last result. Without this the layer stayed at the unmodified base.
        if (!isLast && lastTarget && input.texture === base.texture) input = lastTarget;
      }
      if (!drewToScreen && input.texture !== base.texture) this.drawTextureToScreen(input, object);
    }

    makeVectorProxy(object, field, count, unitScale) {
      const keys = ['x', 'y', 'z', 'w'];
      const factor = Number(unitScale) || 1;
      const readRaw = function () {
        const value = object[field];
        return Array.isArray(value) ? value : [];
      };
      const read = function () {
        const value = readRaw();
        if (factor === 1) return value;
        return value.map(function (component) { return (Number(component) || 0) * factor; });
      };
      const write = function (index, value) {
        const next = readRaw().slice(0, count);
        while (next.length < count) next.push(0);
        next[index] = (Number(value) || 0) / factor;
        object[field] = next;
      };
      const proxy = {};
      for (let i = 0; i < count; i++) {
        Object.defineProperty(proxy, keys[i], {
          enumerable: true,
          configurable: true,
          get: function () { return Number(read()[i]) || 0; },
          set: function (value) { write(i, value); }
        });
      }
      proxy.copy = function () { return new WWGL.Vec3(read()[0] || 0, read()[1] || 0, read()[2] || 0); };
      proxy.add = function (other) { return new WWGL.Vec3((read()[0] || 0) + (other.x || 0), (read()[1] || 0) + (other.y || 0), (read()[2] || 0) + (other.z || 0)); };
      proxy.subtract = function (other) { return new WWGL.Vec3((read()[0] || 0) - (other.x || 0), (read()[1] || 0) - (other.y || 0), (read()[2] || 0) - (other.z || 0)); };
      proxy.multiply = function (value) { return new WWGL.Vec3((read()[0] || 0) * value, (read()[1] || 0) * value, (read()[2] || 0) * value); };
      return proxy;
    }

    makeLayerProxy(object) {
      if (this.layerProxies.has(object)) return this.layerProxies.get(object);
      const self = this;
      const proxy = {
        get origin() { return self.makeVectorProxy(object, 'origin', 3); },
        set origin(value) { object.origin = [Number(value.x) || 0, Number(value.y) || 0, Number(value.z) || 0]; },
        get scale() { return self.makeVectorProxy(object, 'scale', 3); },
        set scale(value) { object.scale = [Number(value.x) || 0, Number(value.y) || 0, Number(value.z) || 0]; },
        get angles() { return self.makeVectorProxy(object, 'angles', 3, RAD_TO_DEG); },
        set angles(value) { object.angles = anglesFromScript(value); },
        rotateObjectSpace(value) { object.angles = anglesFromScript(value); },
        get color() { return self.makeVectorProxy(object, 'color', 3); },
        set color(value) {
          if (typeof value === 'string' || Array.isArray(value)) object.color = WWGL.parseColor(value, object.color[3]);
          else object.color = [Number(value.r) || 0, Number(value.g) || 0, Number(value.b) || 0, object.color[3]];
        },
        get size() { return self.makeVectorProxy(object, 'size', 2); },
        set size(value) { object.size = [Number(value.x) || 0, Number(value.y) || 0]; },
        get alpha() { return object.alpha; },
        set alpha(value) { object.alpha = Number(value); },
        get visible() { return object.visible; },
        set visible(value) { object.visible = !!value; },
        get brightness() { return object.brightness; },
        set brightness(value) { object.brightness = Number(value); },
        get parallaxDepth() { return object.parallaxDepth || 0; },
        set parallaxDepth(value) { object.parallaxDepth = Number(value) || 0; },
        get text() { return object.text ? object.text.value : ''; },
        set text(value) { if (object.text) object.text.value = String(value === undefined || value === null ? '' : value); },
        get alignment() { return object.alignment || 'center'; },
        set alignment(value) { object.alignment = String(value); },
        getAnimationLayer(name) { return self.makeAnimationProxy(object, name); },
        name: object.name,
        id: object.id
      };
      Object.defineProperty(proxy, '__object', { value: object, enumerable: false });
      this.layerProxies.set(object, proxy);
      return proxy;
    }

    makeAnimationProxy(object, name) {
      const key = object.id + ':' + String(name || '');
      if (this.animationProxies.has(key)) return this.animationProxies.get(key);
      const label = 'model animation "' + String(name || '') + '" on ' + String(object.name || object.id);
      this.reportUnsupported(label + ': binary model animation is not supported by the lite engine');
      // Scripts routinely guard with `if (thisLayer.getAnimationLayer(...))`.
      // Returning an object keeps them running; play/stop are explicit no-ops
      // and the unsupported list tells the user why nothing moves.
      const proxy = {
        play() { return proxy; },
        stop() { return proxy; },
        get rate() { return 1; },
        set rate(value) {}
      };
      this.animationProxies.set(key, proxy);
      return proxy;
    }

    reportUnsupported(message) {
      if (!message) return;
      this.diagnostics.unsupported.add(String(message));
    }

    makeScriptContext(object) {
      let context = this.scriptContexts.get(object);
      if (!context) {
        context = {
          engine: this.engine || (this.engine = this.makeEngine()),
          thisLayer: this.makeLayerProxy(object),
          thisScene: this.sceneProxy || (this.sceneProxy = this.makeSceneProxy()),
          shared: this.shared || (this.shared = {})
        };
        this.scriptContexts.set(object, context);
      }
      return context;
    }

    startScript(entry, context) {
      if (entry.instance) return entry.instance;
      entry.instance = WWGL.instantiateScript(entry.compiled, context, entry.properties);
      if (!entry.instance) {
        this.reportScriptError(entry, (entry.compiled && entry.compiled.error) || new Error('script did not instantiate'));
        return null;
      }
      try { if (typeof entry.instance.init === 'function') entry.instance.init(); } catch (error) { entry.error = error; this.reportScriptError(entry, error); }
      this.applyPropertiesToInstance(entry.instance, null);
      return entry.instance;
    }

    reportScriptError(entry, error) {
      if (!entry || entry.errorReported) return;
      entry.errorReported = true;
      this.diagnostics.errors.push({ type: 'script', message: String((error && error.message) || error) });
      if (this.diagnostics.errors.length > 32) this.diagnostics.errors.shift();
    }

    applyPropertiesToInstance(instance, changed) {
      if (!instance) return;
      try {
        if (typeof instance.applyUserProperties === 'function') instance.applyUserProperties(this.userProperties || {}, changed || null);
      } catch (error) {
        // A property script throwing must not stop the scene.
      }
    }

    setUserProperties(properties) {
      const next = properties && typeof properties === 'object' ? properties : {};
      const previous = this.userProperties || {};
      const changed = Object.create(null);
      let anyChanged = false;
      for (const key in next) {
        if (!Object.prototype.hasOwnProperty.call(previous, key) || previous[key] !== next[key]) {
          changed[key] = next[key];
          anyChanged = true;
        }
      }
      for (const key in previous) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) {
          changed[key] = null;
          anyChanged = true;
        }
      }
      this.userProperties = next;
      if (this.engine) this.engine.userProperties = next;
      if (!this.scene || !anyChanged) return;
      // A later setUserProperties call reuses the running instances and passes
      // only the keys that actually changed. This matches the property-script
      // contract closely enough for lite scenes without rebuilding state.
      for (const object of this.scene.objects) {
        if (object.scripted) {
          for (const field in object.scripted) this.applyPropertiesToInstance(object.scripted[field].instance, changed);
        }
        if (object.text && object.text.textScript) this.applyPropertiesToInstance(object.text.textScript.instance, changed);
      }
    }

    updateScriptedFields(object) {
      if (!this.scriptsEnabled || !object.scripted || !Object.keys(object.scripted).length) return;
      const context = this.makeScriptContext(object);
      for (const field in object.scripted) {
        const entry = object.scripted[field];
        const instance = this.startScript(entry, context);
        if (!instance) continue;
        try {
          const current = field === 'origin' ? [object.origin[0], object.origin[1], object.origin[2]] : field === 'scale' ? object.scale : field === 'angles' ? anglesToScript(object.angles) : field === 'color' ? object.color : field === 'size' ? object.size : object[field];
          const result = instance.update ? instance.update(current) : undefined;
          if (result === undefined || result === null) continue;
          if (field === 'origin') object.origin = [Number(result.x) || 0, Number(result.y) || 0, Number(result.z) || 0];
          else if (field === 'scale') object.scale = [Number(result.x) || 0, Number(result.y) || 0, Number(result.z) || 0];
          else if (field === 'angles') object.angles = anglesFromScript(result);
          else if (field === 'size') object.size = [Number(result.x) || 0, Number(result.y) || 0];
          else if (field === 'color') {
            if (typeof result === 'string' || Array.isArray(result)) object.color = WWGL.parseColor(result, object.color[3]);
            else object.color = [Number(result.r) || 0, Number(result.g) || 0, Number(result.b) || 0, object.color[3]];
          } else if (field === 'visible') object.visible = !!result;
          else if (field === 'alpha') object.alpha = Number(result);
          else if (field === 'brightness') object.brightness = Number(result);
          else if (field === 'parallaxDepth') object.parallaxDepth = Number(result) || 0;
        } catch (error) {
          entry.error = error;
          delete object.scripted[field];
        }
      }
    }

    dispatchCursor(kind, x, y) {
      if (!this.scriptsEnabled || !this.scene) return;
      const call = function (instance) {
        if (!instance || typeof instance[kind] !== 'function') return;
        try { instance[kind](x, y); } catch (error) {}
      };
      for (const object of this.scene.objects) {
        const context = this.scriptContexts.get(object);
        if (context) {
          for (const field in object.scripted) call(object.scripted[field].instance);
        }
        if (object.text && object.text.textScript) call(object.text.textScript.instance);
      }
    }

    setPointer(x, y, buttons) {
      this.pointer[0] = Math.min(1, Math.max(0, Number(x) || 0));
      this.pointer[1] = Math.min(1, Math.max(0, Number(y) || 0));
      this.pointerButtons = Number(buttons) || 0;
    }

    registerAudioBuffers(count) {
      const size = Math.max(1, Math.min(64, Math.floor(Number(count) || 64)));
      const buffers = { average: new Float32Array(size), left: new Float32Array(size), right: new Float32Array(size) };
      this.audioBuffers.push(buffers);
      this.syncAudioBuffers();
      return buffers;
    }

    syncAudioBuffers() {
      for (const buffers of this.audioBuffers) {
        const size = buffers.average.length;
        for (let i = 0; i < size; i++) {
          const left = this.audio.left[i] || 0;
          const right = this.audio.right[i] || 0;
          buffers.left[i] = left;
          buffers.right[i] = right;
          buffers.average[i] = (left + right) * 0.5;
        }
      }
    }

    makeEngine() {
      const self = this;
      return {
        time: 0,
        timeOfDay: 0,
        frametime: 0,
        get runtime() { return self.time; },
        get screenResolution() { return new WWGL.Vec2(self.width, self.height); },
        get canvasSize() { return new WWGL.Vec2(self.width, self.height); },
        userProperties: this.userProperties,
        registerAudioBuffers(count) { return self.registerAudioBuffers(count); },
        setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
        setInterval: function (fn, ms) { return setInterval(fn, ms); },
        clearTimeout: function (id) { return clearTimeout(id); },
        clearInterval: function (id) { return clearInterval(id); }
      };
    }

    makeSceneProxy() {
      const self = this;
      return {
        getLayer(name) {
          const object = self.scene && self.scene.objects.find(function (item) { return item.name === name; });
          return object ? self.makeLayerProxy(object) : null;
        },
        getLayerById(id) {
          const object = self.scene && self.scene.objects.find(function (item) { return item.id === id; });
          return object ? self.makeLayerProxy(object) : null;
        },
        createLayer(path) {
          if (!self.scene) return null;
          const objects = self.scene.objects;
          let nextId = 1;
          for (const item of objects) {
            const id = Number(item.id);
            if (Number.isFinite(id) && id >= nextId) nextId = id + 1;
          }
          const object = {
            raw: {},
            id: nextId,
            name: String(path || ''),
            origin: [0, 0, 0],
            size: [4, 4],
            scale: [1, 1, 1],
            angles: [0, 0, 0],
            alpha: 1,
            brightness: 1,
            color: [1, 1, 1, 1],
            visible: true,
            parent: undefined,
            parallaxDepth: 0,
            alignment: 'center',
            modelPath: String(path || ''),
            model: null,
            material: null,
            effects: [],
            text: null,
            particle: null,
            scripted: Object.create(null)
          };
          objects.push(object);
          if (self.scene.byId) self.scene.byId.set(object.id, object);
          const proxy = self.makeLayerProxy(object);
          const pkg = self.scene.pkg;
          if (pkg && path) {
            pkg.model(object.modelPath).then(function (model) {
              object.model = model;
              if (model && model.material) object.material = model.material;
            }).catch(function (error) {
              self.diagnostics.unsupported.add('dynamic layer ' + object.modelPath + ': ' + String((error && error.message) || error));
            });
          }
          return proxy;
        },
        removeLayer(layer) {
          if (!self.scene) return;
          const index = this.getLayerIndex(layer);
          if (index < 0) return;
          const object = self.scene.objects[index];
          self.scene.objects.splice(index, 1);
          if (self.scene.byId) self.scene.byId.delete(object.id);
          self.layerProxies.delete(object);
          self.textStates.delete(object);
        },
        getLayerIndex(name) {
          if (!self.scene) return -1;
          const objects = self.scene.objects;
          const target = name && name.__object ? name.__object : name;
          for (let index = 0; index < objects.length; index++) {
            if (objects[index] === target || objects[index].name === target || objects[index].id === target) return index;
          }
          return -1;
        },
        getLayerCount() { return self.scene ? self.scene.objects.length : 0; },
        enumerateLayers(callback) {
          if (!self.scene || typeof callback !== 'function') return;
          const objects = self.scene.objects;
          for (let index = 0; index < objects.length; index++) {
            callback(objects[index].name, index, self.makeLayerProxy(objects[index]));
          }
        },
        sortLayer(layer, index) {
          if (!self.scene) return;
          const objects = self.scene.objects;
          let from = typeof layer === 'string' ? this.getLayerIndex(layer) : objects.indexOf(layer.object || layer);
          if (from < 0) {
            const proxy = layer && layer.id !== undefined ? objects.find(function (item) { return item.id === layer.id; }) : null;
            from = proxy ? objects.indexOf(proxy) : -1;
          }
          const target = Math.max(0, Math.min(objects.length - 1, Number(index) || 0));
          if (from < 0 || from === target) return;
          const moved = objects.splice(from, 1)[0];
          objects.splice(target, 0, moved);
        },
        play() { self.reportUnsupported('scene.play(): scene animation playback is not supported by the lite engine'); return this; },
        stop() { self.reportUnsupported('scene.stop(): scene animation playback is not supported by the lite engine'); return this; },
        registerAudioBuffers(count) { return self.registerAudioBuffers(count); },
        get width() { return self.scene ? self.scene.width : 1920; },
        get height() { return self.scene ? self.scene.height : 1080; }
      };
    }

    wrapText(ctx, text, maxWidth, maxRows, ellipsis) {
      const paragraphs = String(text).split('\n');
      const lines = [];
      for (const paragraph of paragraphs) {
        if (!maxWidth || paragraph.length === 0) { lines.push(paragraph); continue; }
        let line = '';
        for (const word of paragraph.split(/(\s+)/)) {
          const candidate = line + word;
          if (line && ctx.measureText(candidate).width > maxWidth) {
            lines.push(line.trimEnd());
            line = word.trimStart();
          } else {
            line = candidate;
          }
        }
        lines.push(line.trimEnd());
      }
      if (maxRows > 0 && lines.length > maxRows) {
        lines.length = maxRows;
        if (ellipsis && lines.length) {
          let last = lines[lines.length - 1];
          while (last.length && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
          lines[lines.length - 1] = last + '…';
        }
      }
      return lines;
    }

    updateText(object) {
      const text = object.text;
      if (!text) return null;
      const now = performance.now();
      if (!this.textStates.has(object)) {
        const state = { canvas: document.createElement('canvas'), texture: null, value: text.value, lastUpdate: 0, lastScript: 0, width: 0, height: 0, fontName: text.fontName || 'sans-serif' };
        state.ctx = state.canvas.getContext('2d');
        this.textStates.set(object, state);
      }
      const state = this.textStates.get(object);
      if (text.fontName && state.fontName !== text.fontName) {
        state.fontName = text.fontName;
        state.lastUpdate = 0;
      }
      if (text.textScript && this.scriptsEnabled) {
        if (!text.textScript.instance) {
          const context = this.makeScriptContext(object);
          text.textScript.instance = WWGL.instantiateScript(text.textScript.compiled, context, text.textScript.properties);
          text.textScript.thisLayer = context.thisLayer;
          text.textScript.context = context;
          try { if (text.textScript.instance && typeof text.textScript.instance.init === 'function') text.textScript.instance.init(); } catch (error) {}
          this.applyPropertiesToInstance(text.textScript.instance, null);
        }
        // Clocks and similar scripts only need to produce a new string a few
        // times a second; 500 ms made second hand updates visibly late.
        if (text.textScript.instance && now - state.lastScript > 50) {
          state.lastScript = now;
          try {
            const instance = text.textScript.instance;
            const current = text.textScript.thisLayer.text;
            const result = instance.update ? instance.update(current) : undefined;
            const value = typeof result === 'string' ? result : text.textScript.thisLayer.text;
            if (typeof value === 'string') text.value = value;
          } catch (error) {
            text.textScript.instance = null;
          }
        }
      }
      const worldW = Math.max(1, Math.abs(object.size[0] * object.scale[0]));
      const worldH = Math.max(1, Math.abs(object.size[1] * object.scale[1]));
      const renderScale = Math.min(2, Math.max(0.5, this.height / Math.max(1, this.scene.height)));
      const width = Math.max(1, Math.min(this.maxTexture, Math.round(worldW * renderScale)));
      const height = Math.max(1, Math.min(this.maxTexture, Math.round(worldH * renderScale)));
      state.width = width;
      state.height = height;
      if (state.canvas.width !== width || state.canvas.height !== height) {
        state.canvas.width = width;
        state.canvas.height = height;
        state.lastUpdate = 0;
        state.lastWidth = -1;
        state.lastHeight = -1;
      }
      if (state.value === text.value && state.texture && state.lastRender === text.value && state.fontName === (text.fontName || 'sans-serif') && state.lastWidth === width && state.lastHeight === height) {
        return { texture: state.texture, w: width, h: height };
      }
      state.value = text.value;
      state.lastRender = text.value;
      state.lastWidth = width;
      state.lastHeight = height;
      const ctx = state.ctx;
      ctx.clearRect(0, 0, width, height);
      if (text.opaquebackground) {
        ctx.fillStyle = 'rgba(' + Math.round(text.backgroundcolor[0] * 255) + ',' + Math.round(text.backgroundcolor[1] * 255) + ',' + Math.round(text.backgroundcolor[2] * 255) + ',' + text.backgroundcolor[3] + ')';
        ctx.fillRect(0, 0, width, height);
      }
      const fontPx = Math.max(1, text.pointsize * Math.abs(object.scale[1]) * renderScale);
      ctx.font = fontPx + 'px "' + state.fontName + '", sans-serif';
      ctx.textBaseline = text.verticalalign === 'top' ? 'top' : text.verticalalign === 'bottom' ? 'bottom' : 'middle';
      ctx.textAlign = text.horizontalalign === 'left' ? 'left' : text.horizontalalign === 'right' ? 'right' : 'center';
      ctx.fillStyle = '#fff';
      const padding = text.padding * renderScale;
      const x = text.horizontalalign === 'left' ? padding : text.horizontalalign === 'right' ? width - padding : width / 2;
      const maxWidthPx = text.limitwidth ? Math.max(1, (text.maxwidth > 0 ? text.maxwidth : worldW) * renderScale - padding * 2) : 0;
      const lines = this.wrapText(ctx, text.value === undefined || text.value === null ? '' : text.value, maxWidthPx, text.limitrows ? Math.max(1, text.maxrows) : 0, text.limituseellipsis);
      const lineHeight = fontPx * 1.2;
      const totalHeight = lineHeight * lines.length;
      let y = text.verticalalign === 'top' ? padding + fontPx / 2 : text.verticalalign === 'bottom' ? height - padding - totalHeight + fontPx / 2 : (height - totalHeight) / 2 + fontPx / 2;
      for (const line of lines) {
        ctx.fillText(line, x, y);
        y += lineHeight;
      }
      if (!state.texture) {
        state.texture = this.gl.createTexture();
        this.gl.bindTexture(this.gl.TEXTURE_2D, state.texture);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
      }
      this.gl.bindTexture(this.gl.TEXTURE_2D, state.texture);
      this.gl.pixelStorei(this.gl.UNPACK_ALIGNMENT, 1);
      this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, state.canvas);
      return { texture: state.texture, w: width, h: height };
    }

    drawTextQuad(object, texture, target, mvp, fullscreen) {
      const program = WWGL.compileProgram(this.gl, 'builtin:image', WWGL.builtinImage.vertex, WWGL.builtinImage.fragment);
      if (!program || !texture) return;
      this.drawQuad(fullscreen === true, mvp, program, { blending: 'normal' }, {
        target: target || null,
        targetWidth: target ? target.width : this.width,
        targetHeight: target ? target.height : this.height,
        clear: false,
        previous: null,
        textureLookup: () => texture,
        boundTextures: [texture],
        uniforms: {},
        color: [object.color[0], object.color[1], object.color[2], object.alpha],
        brightness: object.brightness,
        alpha: object.alpha,
        time: this.time,
        dt: this.lastDt || 0
      });
    }

    ensureParticleGeometry() {
      const gl = this.gl;
      if (this.particleVao) return;
      this.particleVao = gl.createVertexArray();
      this.particleBuffer = gl.createBuffer();
      gl.bindVertexArray(this.particleVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
      const stride = 9 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 3 * 4);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 5 * 4);
      gl.bindVertexArray(null);
    }

    updateCameraParallax(scene, dt) {
      const general = (scene && scene.general) || {};
      if (!settingValue(general.cameraparallax, false)) {
        this.parallaxFactor = 0;
        this.parallaxOffset[0] = 0;
        this.parallaxOffset[1] = 0;
        return;
      }
      const amount = settingNumber(general.cameraparallaxamount, 1);
      // Wallpaper Engine names this cameraparallaxmouseinfluence; keep the old
      // alias for scenes produced by early preview builds.
      const influence = settingNumber(
        general.cameraparallaxmouseinfluence !== undefined ? general.cameraparallaxmouseinfluence : general.mouseinfluence,
        1
      );
      const delay = Math.max(0.001, settingNumber(general.cameraparallaxdelay, 0.1));
      this.parallaxFactor = 25 * amount * influence;
      const targetX = (this.pointer[0] - 0.5) * 2;
      const targetY = (this.pointer[1] - 0.5) * 2;
      const smoothing = Math.min(1, Math.max(0, (Number(dt) || 0) / delay));
      this.parallaxOffset[0] += (targetX - this.parallaxOffset[0]) * smoothing;
      this.parallaxOffset[1] += (targetY - this.parallaxOffset[1]) * smoothing;
    }

    updateCamera(scene, dt) {
      const general = (scene && scene.general) || {};
      let centerX = 0;
      let centerY = 0;
      if (general.orthogonalprojection && scene.camera && scene.camera.center) {
        const center = parseArray(scene.camera.center, 3, [0, 0, 0]);
        centerX = center[0];
        centerY = center[1];
      }
      const layer = scene && scene.cameraLayer;
      if (layer) {
        // The camera is an ordinary scene object, so its origin may be animated
        // by a SceneScript. Evaluate it before building the projection.
        if (layer.scripted && layer.scripted.origin) this.updateScriptedFields(layer);
        centerX = layer.origin[0];
        centerY = layer.origin[1];
      }
      const zoom = Math.max(0.01, (Number(scene && scene.zoom) || 1) * (layer ? Math.max(0.01, Number(layer.zoom) || 1) : 1));
      this.cameraShakeOffset[0] = 0;
      this.cameraShakeOffset[1] = 0;
      if (settingValue(general.camerashake, false)) {
        const amplitude = settingNumber(general.camerashakeamplitude, 0.5);
        const speed = settingNumber(general.camerashakespeed, 3);
        const roughness = settingNumber(general.camerashakeroughness, 1);
        this.cameraShakeTime += (Number(dt) || 0) * speed;
        const t = this.cameraShakeTime;
        // Sum a few incommensurate sines instead of sampling random numbers:
        // this gives a smooth, deterministic shake with no per-frame allocation.
        const scale = Math.max(1, Number(scene && scene.width) || 1920) * 0.01 * amplitude;
        this.cameraShakeOffset[0] = (Math.sin(t * 2.1) + 0.5 * Math.sin(t * 5.3 + 1.7) + roughness * 0.25 * Math.sin(t * 11.7 + 0.3)) * scale * 0.5;
        this.cameraShakeOffset[1] = (Math.cos(t * 1.7 + 0.5) + 0.5 * Math.cos(t * 4.7 + 2.1) + roughness * 0.25 * Math.cos(t * 9.3 + 1.1)) * scale * 0.5;
      }
      return [centerX + this.cameraShakeOffset[0], centerY + this.cameraShakeOffset[1], zoom];
    }

    applyParallax(object) {
      const depth = Number(object.parallaxDepth) || 0;
      if (!depth || !this.parallaxFactor) {
        object.__parallax = [0, 0];
        return;
      }
      object.__parallax = [
        this.parallaxOffset[0] * depth * this.parallaxFactor,
        -this.parallaxOffset[1] * depth * this.parallaxFactor
      ];
    }

    updateParticleSystem(object) {
      if (!WWGL.ParticleSystem) return null;
      if (!object.particle.system) {
        try {
          object.particle.system = new WWGL.ParticleSystem(object.particle);
          for (const item of object.particle.system.unsupported) {
            this.diagnostics.unsupported.add('particle ' + (object.name || object.id) + ': ' + item);
          }
        } catch (error) {
          this.diagnostics.unsupported.add('particle ' + (object.name || object.id) + ': ' + String((error && error.message) || error));
          object.particle.failed = true;
          return null;
        }
      }
      const system = object.particle.system;
      system.update(this.lastDt || 0);
      return system;
    }

    particleLayerBounds(system) {
      // Effects need a finite layer to ping-pong through. Center the square on
      // the object origin and cover the whole visible cloud; a per-axis bbox
      // would need an offset projection, which costs more than it saves here.
      let extent = 16;
      for (const particle of system.particles) {
        extent = Math.max(extent, Math.abs(particle.renderX) + particle.renderSize, Math.abs(particle.renderY) + particle.renderSize);
      }
      const side = Math.min(this.maxLayerSize, Math.max(32, Math.ceil(extent * 2)));
      return [side, side];
    }

    drawParticles(object) {
      const system = this.updateParticleSystem(object);
      if (!system || !system.particles.length) return;
      const effects = object.effects || [];
      if (effects.length) {
        const bounds = this.particleLayerBounds(system);
        const worldModel = particleModel(object);
        const self = this;
        this.drawObjectWithEffects(object, function (target, mvp, width, height) {
          self.drawParticleGeometry(object, target, mvp, width, height);
        }, { bounds: bounds, worldModel: worldModel });
        return;
      }
      this.drawParticleGeometry(object, null, multiply(this.projection, particleModel(object)), this.width, this.height);
    }

    drawParticleGeometry(object, target, mvp, targetWidth, targetHeight) {
      const gl = this.gl;
      const system = object && object.particle && object.particle.system;
      if (!system || !system.particles.length) return;
      const pass = (object.particle.material && object.particle.material.passes && object.particle.material.passes[0]) || {
        blending: 'normal', cullmode: 'nocull', depthtest: 'disabled', depthwrite: 'disabled'
      };
      const texture = this.textureSync(object.particle.texturePath);
      const program = WWGL.compileProgram(gl, 'builtin:particle', WWGL.builtinParticle.vertex, WWGL.builtinParticle.fragment);
      if (!program) return;
      this.ensureParticleGeometry();
      const needed = system.particles.length * 54;
      if (!this.particleData || this.particleData.length < needed) {
        this.particleData = new Float32Array(Math.max(needed, 4096));
      }
      const data = this.particleData;
      const corners = [-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5];
      const trail = system.rendererType === 'spritetrail';
      const trailScale = trail ? Math.max(0, Number(system.trailLength) || 0) * 0.5 : 0;
      let offset = 0;
      for (const particle of system.particles) {
        const size = particle.renderSize;
        if (!(size > 0.0001)) continue;
        const alpha = particle.renderAlpha;
        if (!(alpha > 0.001)) continue;
        const cos = Math.cos(particle.rotation), sin = Math.sin(particle.rotation);
        const px = particle.renderX, py = particle.renderY;
        const r = particle.color[0], g = particle.color[1], b = particle.color[2];
        let stretch = 1;
        let ux = 1, uy = 0;
        if (trail) {
          const speed = Math.sqrt(particle.vx * particle.vx + particle.vy * particle.vy);
          stretch = Math.min(4, 1 + speed * trailScale / Math.max(size, 0.001));
          if (speed > 0.0001) { ux = particle.vx / speed; uy = particle.vy / speed; }
        }
        for (let v = 0; v < 6; v++) {
          const cx = corners[v * 2], cy = corners[v * 2 + 1];
          let lx, ly;
          if (trail) {
            // One cheap elongated quad along the velocity reads as a trail at
            // normal wallpaper distances without a history buffer.
            const along = cx * size * stretch;
            const across = cy * size;
            lx = ux * along - uy * across;
            ly = uy * along + ux * across;
          } else {
            lx = cx * size;
            ly = cy * size;
          }
          data[offset++] = px + lx * cos - ly * sin;
          data[offset++] = py + lx * sin + ly * cos;
          // The lite orthographic projection has no usable depth range; keeping
          // particles on the scene plane is intentional (reported in README).
          data[offset++] = 0;
          data[offset++] = cx < 0 ? 0 : 1;
          data[offset++] = cy < 0 ? 0 : 1;
          data[offset++] = r;
          data[offset++] = g;
          data[offset++] = b;
          data[offset++] = trail && cx < 0 ? alpha * 0.15 : alpha;
        }
      }
      if (!offset) return;
      gl.bindVertexArray(this.particleVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, offset), gl.DYNAMIC_DRAW);
      gl.useProgram(program.program);
      this.bindTarget(target, targetWidth, targetHeight);
      this.applyPassState(pass);
      this.setBlend(pass.blending);
      this.setUniforms(program, pass, {
        mvp: mvp,
        boundTextures: [texture],
        uniforms: {},
        color: [object.color[0], object.color[1], object.color[2], object.alpha],
        brightness: object.brightness,
        alpha: object.alpha,
        time: this.time,
        dt: this.lastDt || 0,
        target: target
      });
      gl.drawArrays(gl.TRIANGLES, 0, offset / 9);
    }

    drawText(object) {
      const texture = this.updateText(object);
      if (!texture) return;
      if (object.effects && object.effects.length) {
        const self = this;
        this.drawObjectWithEffects(object, function (target, mvp) {
          self.drawTextQuad(object, texture, target, mvp, false);
        });
        return;
      }
      this.drawTextQuad(object, texture, null, multiply(this.projection, objectModel(object)), false);
    }


    render(scene, time, dt) {
      const gl = this.gl;
      this.scene = scene;
      this.pkg = scene.pkg;
      this.time = time;
      this.lastDt = dt;
      this.width = this.canvas.width;
      this.height = this.canvas.height;
      this.engine = this.engine || this.makeEngine();
      this.engine.time = time;
      this.engine.frametime = dt;
      this.engine.timeOfDay = (time % 86400) / 86400;
      const camera = this.updateCamera(scene, dt);
      this.projection = projection(scene.width, scene.height, camera[0], camera[1], camera[2]);
      this.updateCameraParallax(scene, dt);
      this.bindScreen();
      if (scene.clearEnabled) {
        gl.clearColor(scene.clearColor[0], scene.clearColor[1], scene.clearColor[2], scene.clearColor[3] === undefined ? 1 : scene.clearColor[3]);
      } else {
        gl.clearColor(0, 0, 0, 0);
      }
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.CULL_FACE);
      for (const object of scene.objects) {
        try {
          this.updateScriptedFields(object);
          this.applyParallax(object);
          if (!object.visible || object.alpha <= 0.001) continue;
          if (object.unsupported) continue;
          // Empty helper objects (no drawable source and zero size) would
          // otherwise fall through to drawSolid and paint a stray square.
          if (!object.image && !object.model && !object.material && !object.text && !object.particle && object.size[0] === 0 && object.size[1] === 0) continue;
          if (object.particle && object.particle.json) { this.drawParticles(object); continue; }
          if (object.text && object.text.value !== undefined) { this.drawText(object); continue; }
          if (object.effects && object.effects.length) this.drawObjectWithEffects(object);
          else if (object.material || object.model) this.drawObjectToScreen(object);
          else this.drawSolid(object, null, multiply(this.projection, objectModel(object)), false, null);
        } catch (error) {
          if (!object.__renderError) { object.__renderError = error; console.warn('[webwallgl] object render failed', object.name, error); }
        }
      }
      gl.bindVertexArray(null);
      this.resolveMsaa();
    }

    resize(width, height) {
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
        this.width = width;
        this.height = height;
        this.disposeMsaaTarget();
      }
    }
  }

  WWGL.Renderer = Renderer;
  WWGL.mat4 = { identity: identity, multiply: multiply, translate: translate, scale: scale, rotateZ: rotateZ, projection: projection };
})();