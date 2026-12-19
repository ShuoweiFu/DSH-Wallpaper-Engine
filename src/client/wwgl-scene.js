/* WebWallGL scene loader: package access, asset graph, SceneScript evaluation. */
(function () {
  const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});

  function parseNumber(value, fallback) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseVec(value, count, fallback) {
    const out = fallback.slice();
    if (Array.isArray(value)) {
      for (let i = 0; i < count; i++) out[i] = parseNumber(value[i], out[i]);
      return out;
    }
    if (typeof value === 'string') {
      const parts = value.trim().split(/\s+/);
      for (let i = 0; i < count; i++) out[i] = parseNumber(parts[i], out[i]);
    }
    return out;
  }

  function vec2(value) { return parseVec(value, 2, [0, 0]); }
  function vec3(value) { return parseVec(value, 3, [0, 0, 0]); }

  function propValue(raw, fallback) {
    if (raw === undefined || raw === null) return fallback;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      if (raw.value !== undefined) return raw.value;
      return fallback;
    }
    return raw;
  }

  function isScripted(raw) {
    return raw && typeof raw === 'object' && typeof raw.script === 'string';
  }

  function settingFlag(raw, fallback) {
    if (raw === undefined || raw === null) return fallback;
    if (typeof raw === 'object' && !Array.isArray(raw) && raw.value !== undefined) raw = raw.value;
    if (raw === undefined || raw === null) return fallback;
    return raw === true || raw === 'true' || raw === 1 || raw === '1';
  }

  function stripImports(source) {
    return String(source || '')
      .replace(/^\s*import\s+[^;]*;?[ \t]*$/gm, '')
      .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"][^'"]+['"];?[ \t]*$/gm, '')
      .replace(/^\s*export\s+default\s+/m, '')
      .replace(/\bexport\s+(?=(?:async\s+)?(?:function|class|let|var|const))/g, '');
  }

  const SCRIPT_EXPORTS = ['update', 'init', 'applyUserProperties', 'propertiesChanged', 'mediaThumbnailChanged', 'mediaPlaybackChanged', 'mediaPropertiesChanged', 'mediaTimelineChanged', 'animationEvent', 'cursorClick', 'cursorDown', 'cursorEnter', 'cursorMove', 'cursorUp', 'cursorLeave', 'resetPosition', 'scriptProperties'];

  function makeScriptPropertyBuilder() {
    const values = Object.create(null);
    const builder = {
      addSlider(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addCheckbox(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addText(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addCombo(descriptor) {
        let value = descriptor.value;
        if (value === undefined && Array.isArray(descriptor.options) && descriptor.options.length) value = descriptor.options[0].value;
        values[descriptor.name] = value;
        return builder;
      },
      addColor(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addVec2(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addVec3(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      addFile(descriptor) { values[descriptor.name] = descriptor.value; return builder; },
      finish() { return values; }
    };
    return builder;
  }

  class Vec2 {
    constructor(x, y) { this.x = Number(x) || 0; this.y = Number(y) || 0; }
    get length() { return Math.hypot(this.x, this.y); }
    add(other) { return new Vec2(this.x + (other.x || 0), this.y + (other.y || 0)); }
    subtract(other) { return new Vec2(this.x - (other.x || 0), this.y - (other.y || 0)); }
    multiply(value) { return new Vec2(this.x * value, this.y * value); }
    copy() { return new Vec2(this.x, this.y); }
    static get zero() { return new Vec2(0, 0); }
  }
  class Vec3 {
    constructor(x, y, z) { this.x = Number(x) || 0; this.y = Number(y) || 0; this.z = Number(z) || 0; }
    get length() { return Math.hypot(this.x, this.y, this.z); }
    add(other) { return new Vec3(this.x + (other.x || 0), this.y + (other.y || 0), this.z + (other.z || 0)); }
    subtract(other) { return new Vec3(this.x - (other.x || 0), this.y - (other.y || 0), this.z - (other.z || 0)); }
    multiply(value) { return new Vec3(this.x * value, this.y * value, this.z * value); }
    copy() { return new Vec3(this.x, this.y, this.z); }
    static get zero() { return new Vec3(0, 0, 0); }
  }
  class Vec4 {
    constructor(x, y, z, w) { this.x = Number(x) || 0; this.y = Number(y) || 0; this.z = Number(z) || 0; this.w = Number(w) || 0; }
    get length() { return Math.hypot(this.x, this.y, this.z, this.w); }
    copy() { return new Vec4(this.x, this.y, this.z, this.w); }
  }

  const WEMath = {
    PI: Math.PI,
    TWO_PI: Math.PI * 2,
    DEG2RAD: Math.PI / 180,
    RAD2DEG: 180 / Math.PI,
    deg2rad: Math.PI / 180,
    rad2deg: 180 / Math.PI,
    clamp(value, low, high) { return Math.min(high, Math.max(low, value)); },
    lerp(a, b, t) { return a + (b - a) * t; },
    mix: function (a, b, t) { return a + (b - a) * t; },
    smoothStep(edge0, edge1, x) {
      const t = WEMath.clamp((x - edge0) / (edge1 - edge0 || 1e-9), 0, 1);
      return t * t * (3 - 2 * t);
    },
    smoothstep(edge0, edge1, x) { return WEMath.smoothStep(edge0, edge1, x); },
    fract(value) { return value - Math.floor(value); },
    saturate(value) { return WEMath.clamp(value, 0, 1); },
    mod(a, b) { return a - b * Math.floor(a / b); },
    sign(value) { return Math.sign(value); },
    abs(value) { return Math.abs(value); },
    min: Math.min,
    max: Math.max,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    sqrt: Math.sqrt,
    pow: Math.pow,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    atan2: Math.atan2,
    random() { return Math.random(); }
  };
  const WEColor = {
    hsv2rgb(h, s, v) {
      const c = v * s;
      const hh = (h % 1) * 6;
      const x = c * (1 - Math.abs((hh % 2) - 1));
      let r = 0, g = 0, b = 0;
      if (hh < 1) { r = c; g = x; }
      else if (hh < 2) { r = x; g = c; }
      else if (hh < 3) { g = c; b = x; }
      else if (hh < 4) { g = x; b = c; }
      else if (hh < 5) { r = x; b = c; }
      else { r = c; b = x; }
      const m = v - c;
      return new Vec3(r + m, g + m, b + m);
    },
    rgb2hsv(r, g, b) {
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
        if (h < 0) h += 1;
      }
      return new Vec3(h, max === 0 ? 0 : d / max, max);
    }
  };

  function makeLocalStorage() {
    const data = Object.create(null);
    return {
      getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
      setItem(key, value) { data[key] = String(value); },
      removeItem(key) { delete data[key]; },
      clear() { for (const key in data) delete data[key]; }
    };
  }

  WWGL.compileScript = function compileScript(source, sceneOverrides) {
    const code = stripImports(source);
    const factoryBody = code + '\nreturn {' + SCRIPT_EXPORTS.map(function (name) {
      return name + ': (typeof ' + name + ' !== "undefined" ? ' + name + ' : undefined)';
    }).join(', ') + '};';
    let factory;
    try {
      factory = new Function('engine', 'thisLayer', 'thisScene', 'thisObject', 'WEMath', 'WEColor', 'shared', 'createScriptProperties', 'Vec2', 'Vec3', 'Vec4', factoryBody);
    } catch (error) {
      return { error: error, exports: null };
    }
    return { factory: factory };
  };

  function instantiateScript(compiled, context, overrides) {
    if (!compiled || !compiled.factory) return null;
    let exports;
    try {
      exports = compiled.factory(context.engine, context.thisLayer, context.thisScene, context.thisLayer, WEMath, WEColor, context.shared, makeScriptPropertyBuilder, Vec2, Vec3, Vec4);
    } catch (error) {
      compiled.error = error;
      return null;
    }
    if (!exports) return null;
    if (exports.scriptProperties && overrides) {
      for (const key in overrides) {
        const value = propValue(overrides[key], undefined);
        if (value !== undefined) exports.scriptProperties[key] = value;
      }
    }
    return exports;
  }

  function parseColor(value, alpha) {
    if (typeof value === 'string') {
      const parts = value.trim().split(/\s+/).map(Number);
      if (parts.length >= 3) return [parts[0], parts[1], parts[2], alpha === undefined ? 1 : alpha];
      if (parts.length === 1) return [parts[0], parts[0], parts[0], alpha === undefined ? 1 : alpha];
    }
    if (Array.isArray(value)) return [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0, alpha === undefined ? 1 : alpha];
    return [1, 1, 1, alpha === undefined ? 1 : alpha];
  }

  class ScenePackage {
    constructor(id, manifest, baseUrl) {
      this.id = String(id);
      this.baseUrl = baseUrl || '/wallpaper-engine';
      this.manifest = manifest;
      this.title = manifest.title || '';
      this.scene = manifest.scene || {};
      this.entries = new Map();
      for (const entry of manifest.entries || []) this.entries.set(String(entry.path).toLowerCase(), entry);
      this.textCache = new Map();
      this.jsonCache = new Map();
      this.bytesCache = new Map();
      this.headCache = new Map();
      this.materialCache = new Map();
      this.modelCache = new Map();
      this.effectCache = new Map();
      this.shaderCache = new Map();
      this.fontCache = new Map();
    }

    has(path) { return this.entries.has(String(path).replace(/^\/+/, '').toLowerCase()); }

    entry(path) {
      return this.entries.get(String(path).replace(/^\/+/, '').toLowerCase()) || null;
    }

    url(path) {
      return this.baseUrl + '/wwgl/entry?id=' + encodeURIComponent(this.id) + '&path=' + encodeURIComponent(path);
    }

    async bytes(path) {
      const key = String(path).replace(/^\/+/, '');
      if (this.bytesCache.has(key)) return this.bytesCache.get(key);
      const promise = fetch(this.url(key)).then(function (response) {
        if (!response.ok) throw new Error('package entry not found: ' + key);
        return response.arrayBuffer();
      });
      this.bytesCache.set(key, promise);
      return promise;
    }

    /**
     * Fetch only the first bytes of an entry. Binary models can be dozens of
     * megabytes; probing them for a magic string must not download the model.
     */
    async head(path, length) {
      const key = String(path).replace(/^\/+/, '');
      const size = Math.max(1, Math.min(64, Math.floor(Number(length) || 16)));
      const cacheKey = key + '#' + size;
      if (this.headCache.has(cacheKey)) return this.headCache.get(cacheKey);
      const promise = fetch(this.url(key) + '&offset=0&length=' + size).then(function (response) {
        if (!response.ok) throw new Error('package entry not found: ' + key);
        return response.arrayBuffer();
      });
      this.headCache.set(cacheKey, promise);
      return promise;
    }

    async text(path) {
      const key = String(path).replace(/^\/+/, '');
      if (this.textCache.has(key)) return this.textCache.get(key);
      const promise = this.bytes(key).then(function (buffer) { return new TextDecoder('utf-8').decode(buffer); });
      this.textCache.set(key, promise);
      return promise;
    }

    async json(path) {
      const key = String(path).replace(/^\/+/, '');
      if (this.jsonCache.has(key)) return this.jsonCache.get(key);
      const promise = this.text(key).then(JSON.parse);
      this.jsonCache.set(key, promise);
      return promise;
    }

    async shader(name, stage) {
      const key = name + '.' + stage;
      if (this.shaderCache.has(key)) return this.shaderCache.get(key);
      const promise = this.text('shaders/' + name + '.' + stage).catch(function () { return null; });
      this.shaderCache.set(key, promise);
      return promise;
    }

    async font(path) {
      const key = String(path);
      if (this.fontCache.has(key)) return this.fontCache.get(key);
      const promise = this.bytes(key).then(async (buffer) => {
        const name = 'wwgl_' + this.id + '_' + key.replace(/[^a-z0-9]+/gi, '_');
        const blob = new Blob([buffer], { type: 'font/otf' });
        const url = URL.createObjectURL(blob);
        try {
          const face = new FontFace(name, 'url(' + url + ')');
          await face.load();
          document.fonts.add(face);
          return name;
        } finally {
          setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
        }
      });
      this.fontCache.set(key, promise);
      return promise;
    }

    async material(path) {
      const key = String(path);
      if (this.materialCache.has(key)) return this.materialCache.get(key);
      const promise = (async () => {
        const json = await this.json(key);
        const passes = [];
        for (const rawPass of json.passes || []) {
          const shaderName = rawPass.shader || '';
          const builtin = !this.has('shaders/' + shaderName + '.vert');
          const shader = { name: shaderName, builtin: builtin };
          let vertex = null, fragment = null, meta = { combos: {}, uniforms: {} };
          if (!builtin) {
            vertex = await this.shader(shaderName, 'vert');
            fragment = await this.shader(shaderName, 'frag');
            if (vertex) meta = WWGL.shaderMeta(vertex);
            if (fragment) {
              const fragmentMeta = WWGL.shaderMeta(fragment);
              for (const name in fragmentMeta.combos) meta.combos[name] = fragmentMeta.combos[name];
              for (const name in fragmentMeta.uniforms) meta.uniforms[name] = fragmentMeta.uniforms[name];
            }
          }
          const pass = {
            path: key,
            raw: rawPass,
            shader: shader,
            vertex: vertex,
            fragment: fragment,
            meta: meta,
            blending: rawPass.blending || 'normal',
            cullmode: rawPass.cullmode || 'normal',
            depthtest: rawPass.depthtest || 'enabled',
            depthwrite: rawPass.depthwrite || 'enabled',
            textures: Array.isArray(rawPass.textures) ? rawPass.textures.slice() : [],
            combos: rawPass.combos && typeof rawPass.combos === 'object' ? rawPass.combos : {},
            uniformValues: Object.create(null)
          };
          if (rawPass.constantshadervalues && typeof rawPass.constantshadervalues === 'object') {
            pass.uniformValues = makeUniformValues(pass, rawPass.constantshadervalues);
          } else if (meta.uniforms) {
            pass.uniformValues = makeUniformValues(pass, null);
          }
          passes.push(pass);
        }
        return { path: key, json: json, passes: passes };
      })();
      this.materialCache.set(key, promise);
      return promise;
    }

    async model(path) {
      const key = String(path);
      if (this.modelCache.has(key)) return this.modelCache.get(key);
      const promise = (async () => {
        if (!this.has(key)) return { builtin: true, json: {}, material: null };
        const entry = this.entry(key);
        let magic = '';
        try {
          const bytes = new Uint8Array(await this.head(key, 16));
          magic = String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, 0, 8))
            .replace(/[^\x20-\x7e]/g, '.')
            .replace(/\.+$/, '');
        } catch (error) {
          magic = '';
        }
        // Wallpaper Engine meshes/puppets are binary MDLV files. They are not
        // JSON models and must not be fed to JSON.parse (or downloaded whole).
        if (magic.indexOf('MDLV') === 0) {
          return { builtin: false, binary: true, magic: magic, path: key, size: entry ? entry.size : 0, json: null, material: null };
        }
        let json;
        try {
          json = await this.json(key);
        } catch (error) {
          return {
            builtin: false, binary: true, magic: magic, path: key, size: entry ? entry.size : 0,
            json: null, material: null, error: error
          };
        }
        let material = null;
        let materialError = null;
        if (json.material && this.has(json.material)) {
          try { material = await this.material(json.material); } catch (error) { materialError = error; }
        }
        return { builtin: false, json: json, material: material, materialError: materialError };
      })();
      this.modelCache.set(key, promise);
      return promise;
    }

    async effect(path) {
      const key = String(path);
      if (this.effectCache.has(key)) return this.effectCache.get(key);
      const promise = (async () => {
        const json = await this.json(key);
        const passes = [];
        for (const rawPass of json.passes || []) {
          let material = null;
          if (rawPass.material && this.has(rawPass.material)) {
            try { material = await this.material(rawPass.material); } catch (error) { material = null; }
          }
          passes.push({ raw: rawPass, material: material, target: rawPass.target || null, bind: Array.isArray(rawPass.bind) ? rawPass.bind : [] });
        }
        return { path: key, json: json, passes: passes, fbos: Array.isArray(json.fbos) ? json.fbos : [] };
      })();
      this.effectCache.set(key, promise);
      return promise;
    }
  }

  WWGL.ScenePackage = ScenePackage;

  WWGL.openPackage = async function openPackage(id, baseUrl) {
    const base = baseUrl || '/wallpaper-engine';
    const response = await fetch(base + '/wwgl/manifest?id=' + encodeURIComponent(id));
    if (!response.ok) throw new Error('manifest request failed: ' + response.status);
    const manifest = await response.json();
    if (!manifest.ok) throw new Error(manifest.error || 'scene not found');
    return new ScenePackage(id, manifest, base);
  };

  function resolveTexturePath(pkg, materialPath, name) {
    if (!name) return null;
    let clean = String(name).trim();
    if (!clean) return null;
    if (!/\.tex$/i.test(clean)) clean += '.tex';
    const candidates = [];
    candidates.push('materials/' + clean);
    const dir = materialPath.replace(/[^\/]+$/, '');
    candidates.push(dir + clean);
    candidates.push(clean);
    if (/^materials\//i.test(clean)) candidates.push(clean);
    for (const candidate of candidates) if (pkg.has(candidate)) return candidate;
    return null;
  }

  WWGL.resolveTexturePath = resolveTexturePath;

  function makeUniformValues(pass, overrides) {
    const values = Object.create(null);
    for (const uniformName in pass.meta.uniforms) {
      const descriptor = pass.meta.uniforms[uniformName];
      const meta = descriptor.meta || {};
      const materialName = meta.material;
      let value = materialName && overrides && Object.prototype.hasOwnProperty.call(overrides, materialName) ? overrides[materialName] : meta.default;
      if (value !== undefined) values[uniformName] = { value: value, type: descriptor.type, meta: meta };
    }
    return values;
  }

  function buildEffectChain(rawEffect, loaded, pkg) {
    const passes = [];
    const overrides = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
    for (let i = 0; i < loaded.passes.length; i++) {
      const effectPass = loaded.passes[i];
      if (!effectPass.material || !effectPass.material.passes.length) continue;
      const materialPass = effectPass.material.passes[0];
      const override = overrides[i] || {};
      const combos = Object.assign({}, materialPass.combos, override.combos || {});
      const constants = override.constantshadervalues || {};
      const uniformValues = makeUniformValues(materialPass, constants);
      // Override values whose material name is declared in either shader stage.
      for (const uniformName in uniformValues) {
        const descriptor = uniformValues[uniformName];
        if (descriptor.meta && descriptor.meta.material && Object.prototype.hasOwnProperty.call(constants, descriptor.meta.material)) {
          descriptor.value = constants[descriptor.meta.material];
        }
      }
      const bindings = [];
      for (const bind of effectPass.bind) {
        const index = Number(bind.index);
        if (!Number.isFinite(index)) continue;
        bindings[index] = { kind: bind.name === 'previous' ? 'previous' : 'fbo', name: bind.name };
      }
      for (let t = 0; t < materialPass.textures.length; t++) {
        const texName = materialPass.textures[t];
        if (!texName) continue;
        if (bindings[t]) continue;
        bindings[t] = { kind: 'texture', path: resolveTexturePath(pkg, materialPass.path, texName), name: texName };
      }
      passes.push({
        material: materialPass,
        combos: combos,
        uniforms: uniformValues,
        bindings: bindings,
        target: effectPass.target,
        index: i
      });
    }
    return { raw: rawEffect, loaded: loaded, passes: passes, fbos: loaded.fbos };
  }

  async function buildObject(pkg, raw, sceneState) {
    const modelPath = raw.image ? String(raw.image) : '';
    const object = {
      raw: raw,
      id: raw.id,
      name: raw.name || '',
      origin: vec3(propValue(raw.origin, '0 0 0')),
      size: vec2(propValue(raw.size, '0 0')),
      scale: vec3(propValue(raw.scale, '1 1 1')),
      angles: vec3(propValue(raw.angles, '0 0 0')),
      alpha: parseNumber(propValue(raw.alpha, 1), 1),
      brightness: parseNumber(propValue(raw.brightness, 1), 1),
      color: parseColor(propValue(raw.color, '1 1 1'), 1),
      visible: propValue(raw.visible, true) !== false,
      parent: raw.parent,
      camera: raw.camera || null,
      fov: parseNumber(propValue(raw.fov, 50), 50),
      cameraPath: raw.path ? String(raw.path) : null,
      queuemode: raw.queuemode || 'random',
      zoom: parseNumber(propValue(raw.zoom, 1), 1),
      parallaxDepth: parseNumber(raw.parallaxDepth, 0),
      modelPath: modelPath,
      model: null,
      material: null,
      effects: [],
      text: null,
      particle: null,
      scripted: Object.create(null)
    };
    if (raw.text && typeof raw.text === 'object') {
      object.text = {
        value: propValue(raw.text.value, ''),
        script: typeof raw.text.script === 'string' ? raw.text.script : null,
        scriptproperties: raw.text.scriptproperties || {},
        font: raw.font || '',
        pointsize: parseNumber(raw.pointsize, 32),
        horizontalalign: raw.horizontalalign || 'center',
        verticalalign: raw.verticalalign || 'center',
        padding: parseNumber(raw.padding, 0),
        maxwidth: parseNumber(raw.maxwidth, 0),
        limitwidth: !!raw.limitwidth,
        limitrows: !!raw.limitrows,
        maxrows: parseNumber(raw.maxrows, 1),
        limituseellipsis: !!raw.limituseellipsis,
        opaquebackground: !!raw.opaquebackground,
        backgroundcolor: parseColor(raw.backgroundcolor, 1),
        backgroundbrightness: parseNumber(raw.backgroundbrightness, 1),
        blockalign: !!raw.blockalign,
        textScript: null
      };
      if (object.text.script) {
        const compiled = WWGL.compileScript(object.text.script);
        object.text.textScript = { compiled: compiled, properties: object.text.scriptproperties, value: object.text.value, instance: null };
      }
    }
    if (raw.model) {
      object.modelPath = String(raw.model);
      object.model = await pkg.model(object.modelPath);
    } else if (modelPath) {
      object.model = await pkg.model(modelPath);
      if (object.model.material) object.material = object.model.material;
    }
    if (object.model && object.model.binary) {
      // A binary MDLV layer is kept in the scene graph so scripts and layer
      // lookups still see it, but it cannot be drawn as a textured quad.
      object.unsupported = object.model.magic && object.model.magic.indexOf('MDLV') === 0
        ? 'binary model format (MDLV) is not supported'
        : 'model format is not supported';
    }
    if (!object.material) {
      // Built-in models (solidlayer, fullscreenlayer, ...) are not shipped. They
      // are plain coloured quads with a material-less pass in practice.
      object.material = null;
    }
    if (raw.particle) {
      object.particle = { path: String(raw.particle), json: null, material: null, texturePath: null };
      if (pkg.has(object.particle.path)) {
        try {
          object.particle.json = await pkg.json(object.particle.path);
          const materialPath = object.particle.json && object.particle.json.material;
          if (materialPath && pkg.has(materialPath)) {
            object.particle.material = await pkg.material(materialPath);
            const pass = object.particle.material.passes[0];
            if (pass && pass.textures.length) {
              object.particle.texturePath = resolveTexturePath(pkg, pass.path, pass.textures[0]);
            }
          }
        } catch (error) {
          object.particle.error = error;
          object.unsupported = 'particle could not be loaded: ' + String((error && error.message) || error);
        }
      } else {
        object.unsupported = 'particle definition is missing';
      }
      if (object.particle.json === null && !object.unsupported) object.unsupported = 'particle definition could not be read';
    }
    const effectList = Array.isArray(raw.effects) ? raw.effects : [];
    for (const rawEffect of effectList) {
      if (rawEffect.visible === false || !rawEffect.file) continue;
      if (!pkg.has(rawEffect.file)) continue;
      try {
        const loaded = await pkg.effect(rawEffect.file);
        object.effects.push(buildEffectChain(rawEffect, loaded, pkg));
      } catch (error) {
        // A broken effect must not take the whole scene down.
      }
    }
    // Compile scripted properties in one pass. The renderer evaluates these.
    const fields = ['origin', 'scale', 'angles', 'alpha', 'color', 'visible', 'brightness', 'parallaxDepth', 'size'];
    for (const field of fields) {
      const rawValue = raw[field];
      if (!isScripted(rawValue)) continue;
      const compiled = WWGL.compileScript(rawValue.script);
      object.scripted[field] = { compiled: compiled, properties: rawValue.scriptproperties || {}, instance: null };
    }
    return object;
  }

  WWGL.buildScene = async function buildScene(pkg) {
    const scene = pkg.scene;
    const general = scene.general || {};
    const ortho = general.orthogonalprojection || {};
    const width = parseNumber(ortho.width, 1920);
    const height = parseNumber(ortho.height, 1080);
    const clear = parseColor(general.clearcolor || '0 0 0', 1);
    const sceneState = { width: width, height: height };
    const objects = [];
    const skipped = [];
    const rawObjects = Array.isArray(scene.objects) ? scene.objects : [];
    for (const raw of rawObjects) {
      try { objects.push(await buildObject(pkg, raw, sceneState)); }
      catch (error) {
        const label = String((raw && (raw.name || raw.id)) || 'object');
        skipped.push({ name: label, message: String((error && error.message) || error) });
        console.warn('[webwallgl] object skipped', label, error);
      }
    }
    const byId = new Map();
    for (const object of objects) if (object.id !== undefined) byId.set(object.id, object);
    for (const object of objects) {
      if (object.parent !== undefined && byId.has(object.parent)) object.parentObject = byId.get(object.parent);
    }
    const unsupported = [];
    for (const object of objects) {
      if (object.unsupported) unsupported.push({ name: object.name || String(object.id), message: object.unsupported });
    }
    const cameraLayers = objects.filter((object) => object.camera);
    const cameraLayer = cameraLayers.length ? cameraLayers[0] : null;
    const perspective = !general.orthogonalprojection;
    if (perspective) {
      unsupported.push({ name: 'camera', message: '3D perspective camera is not implemented; the scene uses a 2D orthographic fallback' });
    } else if (cameraLayer && cameraLayer.cameraPath) {
      unsupported.push({ name: 'camera', message: 'camera path animation is not supported; the camera layer origin is used as a static centre' });
    }
    if (settingFlag(general.bloom, false)) {
      unsupported.push({ name: 'bloom', message: 'scene bloom is not implemented; effect shaders are rendered directly' });
    }
    const hdr = settingFlag(general.hdr, false);
    if (hdr) unsupported.push({ name: 'hdr', message: 'HDR tone mapping is not implemented; textures are composited in LDR' });
    return {
      pkg: pkg,
      title: pkg.title,
      width: width,
      height: height,
      clearColor: clear,
      clearEnabled: general.clearenabled !== false,
      zoom: parseNumber(general.zoom, 1),
      camera: scene.camera || {},
      cameraLayers: cameraLayers,
      cameraLayer: cameraLayer,
      perspective: perspective,
      general: general,
      objects: objects,
      skipped: skipped,
      unsupported: unsupported,
      byId: byId
    };
  };

  WWGL.propValue = propValue;
  WWGL.parseColor = parseColor;
  WWGL.parseVec2 = vec2;
  WWGL.parseVec3 = vec3;
  WWGL.Vec2 = Vec2;
  WWGL.Vec3 = Vec3;
  WWGL.Vec4 = Vec4;
  WWGL.WEMath = WEMath;
  WWGL.WEColor = WEColor;
  WWGL.instantiateScript = instantiateScript;
})();