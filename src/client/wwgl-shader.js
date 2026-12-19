/* WebWallGL shader layer: HLSL/Cg -> GLSL ES 3.00 translation and support library. */
(function () {
  const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});

  const HLSL_TYPES = [
    ['float2x2', 'mat2'], ['float3x3', 'mat3'], ['float4x4', 'mat4'],
    ['float2', 'vec2'], ['float3', 'vec3'], ['float4', 'vec4'],
    ['half2', 'vec2'], ['half3', 'vec3'], ['half4', 'vec4'],
    ['int2', 'ivec2'], ['int3', 'ivec3'], ['int4', 'ivec4'],
    ['uint2', 'uvec2'], ['uint3', 'uvec3'], ['uint4', 'uvec4']
  ];

  const BLEND_CONSTANTS = {
    BlendNormal: 0, BlendMultiply: 1, BlendAdditive: 2, BlendSubtractive: 3,
    BlendLinearDodge: 4, BlendScreen: 5, BlendOverlay: 6, BlendDarken: 7,
    BlendLighten: 8, BlendColorDodge: 9, BlendColorBurn: 10, BlendHardLight: 11,
    BlendSoftLight: 12, BlendDifference: 13, BlendExclusion: 14, BlendHue: 15,
    BlendSaturation: 16, BlendColor: 17, BlendLuminosity: 18
  };

  const CORE_MACROS = [
    '#define M_PI 3.14159265358979323846',
    '#define M_PI_2 1.57079632679489661923',
    '#define M_PI_F 3.14159265358979323846',
    '#define CAST2(x) vec2(x)',
    '#define CAST3(x) vec3(x)',
    '#define CAST4(x) vec4(x)',
    '#define CAST2x2(x) mat2(x)',
    '#define CAST3x3(x) mat3(x)',
    '#define CAST4x4(x) mat4(x)',
    '#define CAST2X2(x) mat2(x)',
    '#define CAST3X3(x) mat3(x)',
    '#define CAST4X4(x) mat4(x)',
    // HLSL matrix uniforms are uploaded transposed relative to GLSL column-vector math.
    // Reversing operands keeps mul(vec, matrix) and mul(matrix, vec) equivalent.
    '#define mul(a,b) ((b) * (a))',
    '#define lerp(a,b,t) mix(a,b,t)',
    '#define frac(x) fract(x)',
    '#define saturate(x) clamp(x, 0.0, 1.0)',
    '#define atan2(y,x) atan(y,x)',
    '#define ddx(x) dFdx(x)',
    '#define ddy(x) dFdy(x)',
    '#define rcp(x) (1.0 / (x))',
    '#define texSample2D(t,uv) texture(t,uv)',
    '#define texSample2DLod(t,uv,l) textureLod(t,uv,l)',
    '#define tex2D(t,uv) texture(t,uv)',
    '#define fmod(a,b) ((a) - (b) * floor((a) / (b)))'
  ];

  const H = {};
  H.rotateVec2 = 'vec2 rotateVec2(vec2 value, float angle) {\n  float s = sin(angle);\n  float c = cos(angle);\n  return vec2(value.x * c - value.y * s, value.x * s + value.y * c);\n}';
  H.greyscale = 'float greyscale(vec3 value) { return dot(value, vec3(0.299, 0.587, 0.114)); }';
  H.rgb2hsv = 'vec3 rgb2hsv(vec3 c) {\n  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);\n  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));\n  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));\n  float d = q.x - min(q.w, q.y);\n  float e = 1.0e-10;\n  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);\n}';
  H.hsv2rgb = 'vec3 hsv2rgb(vec3 c) {\n  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);\n  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);\n  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);\n}';
  H.BlendSoftLight = 'vec3 wwgl_BlendSoftLight(vec3 base, vec3 blend) {\n  vec3 d = mix(sqrt(max(base, vec3(0.0))), ((16.0 * base - 12.0) * base + 4.0) * base, step(base, vec3(0.25)));\n  return mix(2.0 * base * blend + base * base * (1.0 - 2.0 * blend), base + (2.0 * blend - 1.0) * (d - base), step(vec3(0.5), blend));\n}';
  H.BlendTransparency = 'float BlendTransparency(float base, float blend, float opacity) {\n  float a = clamp(blend * opacity, 0.0, 1.0);\n  return a + base * (1.0 - a);\n}';
  H.ApplyBlending = 'vec3 ApplyBlending(int mode, vec3 base, vec3 blend, float opacity) {\n  vec3 result;\n  if (mode == 1) result = base * blend;\n  else if (mode == 2 || mode == 4) result = min(base + blend, vec3(1.0));\n  else if (mode == 3) result = max(base - blend, vec3(0.0));\n  else if (mode == 5) result = 1.0 - (1.0 - base) * (1.0 - blend);\n  else if (mode == 6) result = mix(2.0 * base * blend, 1.0 - 2.0 * (1.0 - base) * (1.0 - blend), step(vec3(0.5), base));\n  else if (mode == 7) result = min(base, blend);\n  else if (mode == 8) result = max(base, blend);\n  else if (mode == 9) result = min(base / max(1.0 - blend, vec3(1.0e-5)), vec3(1.0));\n  else if (mode == 10) result = 1.0 - min((1.0 - base) / max(blend, vec3(1.0e-5)), vec3(1.0));\n  else if (mode == 11) result = mix(2.0 * base * blend, 1.0 - 2.0 * (1.0 - base) * (1.0 - blend), step(vec3(0.5), blend));\n  else if (mode == 12) result = wwgl_BlendSoftLight(base, blend);\n  else if (mode == 13) result = abs(base - blend);\n  else if (mode == 14) result = base + blend - 2.0 * base * blend;\n  else result = blend;\n  return mix(base, result, clamp(opacity, 0.0, 1.0));\n}';
  H.BlendOpacity = 'vec3 BlendOpacity(vec3 base, vec3 blend, int mode, float opacity) { return ApplyBlending(mode, base, blend, opacity); }';
  H.ApplyComposite = 'vec4 ApplyComposite(vec4 oldColor, vec4 blurred) {\n#if COMPOSITE == 0\n  return blurred;\n#elif COMPOSITE == 1\n  return vec4(mix(oldColor.rgb, blurred.rgb, blurred.a), max(oldColor.a, blurred.a));\n#elif COMPOSITE == 2\n  return vec4(oldColor.rgb + blurred.rgb, max(oldColor.a, blurred.a));\n#else\n  return blurred;\n#endif\n}';
  H.ApplyCompositeOffset = 'vec2 ApplyCompositeOffset(vec2 uv, vec2 resolution) { return uv; }';
  H.squareToQuad = 'mat3 squareToQuad(vec2 p0, vec2 p1, vec2 p2, vec2 p3) {\n  float dx1 = p1.x - p2.x;\n  float dx2 = p3.x - p2.x;\n  float dy1 = p1.y - p2.y;\n  float dy2 = p3.y - p2.y;\n  float sx = p0.x - p1.x + p2.x - p3.x;\n  float sy = p0.y - p1.y + p2.y - p3.y;\n  float den = dx1 * dy2 - dx2 * dy1;\n  float g = (sx * dy2 - dx2 * sy) / (abs(den) < 1.0e-6 ? 1.0 : den);\n  float h = (dx1 * sy - sx * dy1) / (abs(den) < 1.0e-6 ? 1.0 : den);\n  return mat3(p1.x - p0.x + g * p1.x, p1.y - p0.y + g * p1.y, g,\n              p3.x - p0.x + h * p3.x, p3.y - p0.y + h * p3.y, h,\n              p0.x, p0.y, 1.0);\n}';
  H.blur13a = 'vec4 blur13a(vec2 uv, vec2 offset) {\n  vec4 c = texture(g_Texture0, uv) * 0.006299;\n  c += texture(g_Texture0, uv + offset * -6.0) * 0.006299;\n  c += texture(g_Texture0, uv + offset * -5.0) * 0.017298;\n  c += texture(g_Texture0, uv + offset * -4.0) * 0.039533;\n  c += texture(g_Texture0, uv + offset * -3.0) * 0.075189;\n  c += texture(g_Texture0, uv + offset * -2.0) * 0.119007;\n  c += texture(g_Texture0, uv + offset * -1.0) * 0.156756;\n  c += texture(g_Texture0, uv + offset) * 0.171834;\n  c += texture(g_Texture0, uv + offset * 2.0) * 0.156756;\n  c += texture(g_Texture0, uv + offset * 3.0) * 0.119007;\n  c += texture(g_Texture0, uv + offset * 4.0) * 0.075189;\n  c += texture(g_Texture0, uv + offset * 5.0) * 0.039533;\n  c += texture(g_Texture0, uv + offset * 6.0) * 0.017298;\n  return c;\n}';
  H.blur7a = 'vec4 blur7a(vec2 uv, vec2 offset) {\n  vec4 c = texture(g_Texture0, uv + offset * -3.0) * 0.071303;\n  c += texture(g_Texture0, uv + offset * -2.0) * 0.131514;\n  c += texture(g_Texture0, uv + offset * -1.0) * 0.189879;\n  c += texture(g_Texture0, uv) * 0.214607;\n  c += texture(g_Texture0, uv + offset) * 0.189879;\n  c += texture(g_Texture0, uv + offset * 2.0) * 0.131514;\n  c += texture(g_Texture0, uv + offset * 3.0) * 0.071303;\n  return c;\n}';
  H.blur3a = 'vec4 blur3a(vec2 uv, vec2 offset) { return texture(g_Texture0, uv + offset * -1.0) * 0.25 + texture(g_Texture0, uv) * 0.5 + texture(g_Texture0, uv + offset) * 0.25; }';
  H.remapVolume = 'float remapVolume(float value) { return clamp(value, 0.0, 1.0); }';
  H.DecompressNormal = 'vec3 DecompressNormal(vec4 normal) { return normalize(normal.xyz * 2.0 - 1.0); }';
  H.sineStep = 'float sineStep(float x) { return 0.5 - 0.5 * cos(x * M_PI); }';
  H.cubicStep = 'float cubicStep(float x) { return x * x * (3.0 - 2.0 * x); }';
  H.quartStep = 'float quartStep(float x) { return x * x * x * (4.0 - 3.0 * x); }';
  H.quintStep = 'float quintStep(float x) { return x * x * x * x * (5.0 - 4.0 * x); }';
  H.circStep = 'float circStep(float x) { return sqrt(max(0.0, 1.0 - (x - 1.0) * (x - 1.0))); }';
  H.__intOverloads = [
    'float wwgl_step(float edge, float x) { return step(edge, x); }',
    'float wwgl_step(float edge, int x) { return step(edge, float(x)); }',
    'vec2 wwgl_step(vec2 edge, vec2 x) { return step(edge, x); }',
    'vec3 wwgl_step(vec3 edge, vec3 x) { return step(edge, x); }',
    'vec4 wwgl_step(vec4 edge, vec4 x) { return step(edge, x); }',
    'vec2 wwgl_step(float edge, vec2 x) { return step(vec2(edge), x); }',
    'vec3 wwgl_step(float edge, vec3 x) { return step(vec3(edge), x); }',
    'vec4 wwgl_step(float edge, vec4 x) { return step(vec4(edge), x); }',
    'vec2 wwgl_step(vec2 edge, float x) { return step(edge, vec2(x)); }',
    'vec3 wwgl_step(vec3 edge, float x) { return step(edge, vec3(x)); }',
    'vec4 wwgl_step(vec4 edge, float x) { return step(edge, vec4(x)); }',
    'float wwgl_mix(float a, float b, float t) { return mix(a, b, t); }',
    'float wwgl_mix(float a, float b, int t) { return mix(a, b, float(t)); }',
    'float wwgl_mix(float a, int b, float t) { return mix(a, float(b), t); }',
    'float wwgl_mix(int a, float b, float t) { return mix(float(a), b, t); }',
    'float wwgl_mix(int a, int b, float t) { return mix(float(a), float(b), t); }',
    'float wwgl_mix(float a, int b, int t) { return mix(a, float(b), float(t)); }',
    'float wwgl_mix(int a, float b, int t) { return mix(float(a), b, float(t)); }',
    'float wwgl_mix(int a, int b, int t) { return mix(float(a), float(b), float(t)); }',
    'vec2 wwgl_mix(vec2 a, vec2 b, vec2 t) { return mix(a, b, t); }',
    'vec3 wwgl_mix(vec3 a, vec3 b, vec3 t) { return mix(a, b, t); }',
    'vec4 wwgl_mix(vec4 a, vec4 b, vec4 t) { return mix(a, b, t); }',
    'vec2 wwgl_mix(vec2 a, vec2 b, float t) { return mix(a, b, t); }',
    'vec3 wwgl_mix(vec3 a, vec3 b, float t) { return mix(a, b, t); }',
    'vec4 wwgl_mix(vec4 a, vec4 b, float t) { return mix(a, b, t); }',
    'vec2 wwgl_mix(vec2 a, vec2 b, int t) { return mix(a, b, float(t)); }',
    'vec3 wwgl_mix(vec3 a, vec3 b, int t) { return mix(a, b, float(t)); }',
    'vec4 wwgl_mix(vec4 a, vec4 b, int t) { return mix(a, b, float(t)); }'
  ].join('\n');
  H.CreateAudioResponse = 'float CreateAudioResponse16(float l[16], float r[16]) {\n  float total = 0.0;\n  for (int i = 0; i < 16; i++) total += (l[i] + r[i]) * 0.5;\n  return total / 16.0;\n}\nfloat CreateAudioResponse32(float l[32], float r[32]) {\n  float total = 0.0;\n  for (int i = 0; i < 32; i++) total += (l[i] + r[i]) * 0.5;\n  return total / 32.0;\n}\nfloat CreateAudioResponse64(float l[64], float r[64]) {\n  float total = 0.0;\n  for (int i = 0; i < 64; i++) total += (l[i] + r[i]) * 0.5;\n  return total / 64.0;\n}';

  function parseJsonComment(line) {
    const at = line.indexOf('{');
    if (at < 0) return null;
    try { return JSON.parse(line.slice(at)); } catch (error) { return null; }
  }

  WWGL.shaderMeta = function shaderMeta(source) {
    const combos = Object.create(null);
    const uniforms = Object.create(null);
    const lines = String(source || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const comboAt = line.indexOf('[COMBO]');
      if (comboAt >= 0) {
        const meta = parseJsonComment(line.slice(comboAt));
        if (meta && meta.combo) {
          combos[meta.combo] = { name: meta.combo, defaultValue: meta.default, type: meta.type, material: meta.material, options: meta.options };
        }
      }
      const match = /^\s*uniform\s+(?:lowp |mediump |highp )?(sampler2D|vec2|vec3|vec4|mat2|mat3|mat4|float|int|bool|uint)\s+([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*;/.exec(line);
      if (!match) continue;
      const uniformMeta = parseJsonComment(line) || {};
      uniforms[match[2]] = { type: match[1], array: match[3] || '', meta: uniformMeta };
      if (uniformMeta.combo && !combos[uniformMeta.combo]) {
        combos[uniformMeta.combo] = { name: uniformMeta.combo, defaultValue: uniformMeta.default !== undefined ? uniformMeta.default : 0, type: 'options', material: uniformMeta.material };
      }
    }
    return { combos: combos, uniforms: uniforms };
  };

  function numericValue(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  }

  function hasDefinition(source, name) {
    return new RegExp('\\b(?:void|float|vec[234]|ivec[234]|mat[234]|int|bool|uint)\\s+' + name + '\\s*\\(').test(source);
  }

  // Helpers must be visible regardless of which #if branch defines the shader's
  // own functions. A blind first-function search can land inside #if MODE == 3.
  function topLevelFunctionIndex(source) {
    const pattern = /\b(?:void|float|vec[234]|ivec[234]|mat[234]|int|bool|uint)\s+[A-Za-z_]\w*\s*\([^;{}]*\)\s*\{/;
    let depth = 0;
    let offset = 0;
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (depth === 0) {
        const match = pattern.exec(line);
        if (match) return offset + match.index;
      }
      if (/^\s*#\s*(?:if|ifdef|ifndef)\b/.test(line)) depth++;
      else if (/^\s*#\s*endif\b/.test(line)) depth = Math.max(0, depth - 1);
      offset += line.length + 1;
    }
    return -1;
  }

  function helperBlock(source) {
    const out = [H.__intOverloads];
    const skip = { CreateAudioResponse: true, BlendSoftLight: true, ApplyBlending: true, BlendOpacity: true };
    for (const name of Object.keys(H)) {
      if (skip[name]) continue;
      if (!new RegExp('\\b' + name + '\\s*\\(').test(source)) continue;
      if (hasDefinition(source, name)) continue;
      out.push(H[name]);
    }
    if (new RegExp('\\bCreateAudioResponse\\s*\\(').test(source) && !hasDefinition(source, 'CreateAudioResponse')) out.push(H.CreateAudioResponse);
    const usesApply = new RegExp('\\bApplyBlending\\s*\\(').test(source) && !hasDefinition(source, 'ApplyBlending');
    const usesOpacity = new RegExp('\\bBlendOpacity\\s*\\(').test(source) && !hasDefinition(source, 'BlendOpacity');
    if (usesApply || usesOpacity) {
      if (!hasDefinition(source, 'BlendSoftLight')) out.push(H.BlendSoftLight);
      if (usesApply) out.push(H.ApplyBlending);
      if (usesOpacity) out.push(H.BlendOpacity);
    }
    return out.join('\n');
  }

  // Cg promotes integer literals to float inside float expressions, but GLSL ES
  // 3.00 has no implicit int-to-float conversion. Promote literals only on lines
  // that clearly operate on floats, and leave integer declarations, array
  // subscripts, bit operations and texelFetch alone.
  function promoteFloatLiterals(text) {
    return text.split('\n').map(function (line) {
      if (/^\s*#/.test(line)) return line;
      if (/\b(?:u?int|ivec[234]|uvec[234])\b/.test(line)) return line;
      const floatCall = /\b(?:smoothstep|mix|clamp|step)\s*\(/.test(line);
      if (!floatCall && !/\b(?:float|vec[234]|mat[234])\b/.test(line) && !/\bv_[A-Za-z_]\w*\s*\./.test(line) && !/\.(?:x|y|z|w|r|g|b|a)\s*=/.test(line)) return line;
      if (/[\[\]%&|^]|<<|>>|texelFetch/.test(line)) return line;
      return line.replace(/(^|[^\w.])(\d+)(?![\w.])/g, '$1$2.0');
    }).join('\n');
  }

  WWGL.translateShader = function translateShader(source, stage, combos, meta) {
    meta = meta || WWGL.shaderMeta(source);
    let text = String(source || '').replace(/^\uFEFF/, '');
    text = text.replace(/^[ \t]*#include[^\n]*$/gm, '');
    text = text.replace(/^\s*#version[^\n]*$/gm, '');
    text = text.replace(/\b(\d+(?:\.\d*)?)[fF]\b/g, '$1');
    // Cg promotes integer literals in float expressions; GLSL ES 3.00 does not.
    // Trig/math lines with M_PI are a common source of float * int errors.
    text = text.split('\n').map(function (line) {
      if (/^\s*#/.test(line) || !/\bM_PI(?:_2|_F)?\b/.test(line)) return line;
      return line.replace(/(^|[^\w.])(\d+)(?![\w.])/g, '$1$2.0');
    }).join('\n');
    text = promoteFloatLiterals(text);
    for (let i = 0; i < HLSL_TYPES.length; i++) {
      text = text.replace(new RegExp('\\b' + HLSL_TYPES[i][0] + '\\b', 'g'), HLSL_TYPES[i][1]);
    }
    // HLSL allows identifiers that are reserved words in GLSL ES 3.00.
    text = text.replace(/\b(sample|input|output|filter|active|common|partition|resource|superp)\b/g, 'wwgl_$1');
    // GLSL ES 3.00 does not promote int literals to float in function calls.
    // Route the two commonly affected built-ins through permissive wrappers.
    text = text.replace(/\bstep\s*\(/g, 'wwgl_step(');
    text = text.replace(/\bmix\s*\(/g, 'wwgl_mix(');
    text = text.replace(/\battribute\b/g, 'in');
    text = text.replace(/\bvarying\b/g, stage === 'vertex' ? 'out' : 'in');
    text = text.replace(/\bstatic\s+const\b/g, 'const');
    if (stage === 'fragment') text = text.replace(/\bgl_FragColor\b/g, 'fragColor');

    const defines = [];
    const defined = Object.create(null);
    // Cg treats an undefined name in #if as zero. Some shaders rely on that for
    // combos that have no [COMBO] declaration, so make the zero explicit.
    const implicitCombos = new Set();
    const ifPattern = /^\s*#\s*(?:if|elif)\s+([A-Za-z_]\w*)/gm;
    let ifMatch;
    while ((ifMatch = ifPattern.exec(text))) {
      if (ifMatch[1] !== 'HLSL_SM30' && !defined[ifMatch[1]] && !meta.combos[ifMatch[1]]) implicitCombos.add(ifMatch[1]);
    }
    for (const name of implicitCombos) {
      defines.push('#define ' + name + ' 0');
      defined[name] = true;
    }
    for (const name in meta.combos) {
      let value;
      if (combos && Object.prototype.hasOwnProperty.call(combos, name)) value = combos[name];
      else value = meta.combos[name].defaultValue;
      if (value === undefined || value === null) continue;
      defines.push('#define ' + name + ' ' + numericValue(value));
      defined[name] = true;
    }
    for (const macro of CORE_MACROS) {
      const name = macro.slice(8).split(/\s+/)[0];
      if (defined[name]) continue;
      if (new RegExp('^\\s*#define\\s+' + name + '\\b', 'm').test(text)) continue;
      defines.push(macro);
      defined[name] = true;
    }
    defines.push('#define WWGL 1');
    for (const name in BLEND_CONSTANTS) defines.push('const int ' + name + ' = ' + BLEND_CONSTANTS[name] + ';');

    // Helper functions reference uniform globals (for example g_Texture0 in the
    // blur taps), so they must come after the shader's global declarations and
    // before its first function body.
    const topFunctionAt = topLevelFunctionIndex(text);
    const functionAt = topFunctionAt >= 0 ? topFunctionAt : text.search(/\b(?:void|float|vec[234]|ivec[234]|mat[234]|int|bool|uint)\s+[A-Za-z_]\w*\s*\([^;{}]*\)\s*\{/);
    const helperAt = functionAt < 0 ? text.length : functionAt;
    const geometry = [
      '#version 300 es',
      'precision highp float;',
      'precision highp int;',
      stage === 'fragment' ? 'precision highp sampler2D;' : '',
      defines.join('\n'),
      stage === 'fragment' ? 'out vec4 fragColor;' : '',
      text.slice(0, helperAt),
      helperBlock(text)
    ].filter(Boolean).join('\n');
    return geometry + '\n' + text.slice(helperAt);
  };

  const IMAGE_VERT = [
    '#version 300 es', 'precision highp float;', 'in vec3 a_Position;', 'in vec2 a_TexCoord;',
    'uniform mat4 g_ModelViewProjectionMatrix;', 'out vec2 v_TexCoord;', 'void main() {',
    '  gl_Position = g_ModelViewProjectionMatrix * vec4(a_Position, 1.0);',
    '  v_TexCoord = a_TexCoord;', '}'
  ].join('\n');
  const IMAGE_FRAG = [
    '#version 300 es', 'precision highp float;', 'in vec2 v_TexCoord;',
    'uniform sampler2D g_Texture0;', 'uniform vec4 g_Color;', 'uniform float g_Brightness;',
    'out vec4 fragColor;', 'void main() {', '  vec4 albedo = texture(g_Texture0, v_TexCoord);',
    '  albedo.rgb *= g_Color.rgb * g_Brightness;', '  albedo.a *= g_Color.a;', '  fragColor = albedo;', '}'
  ].join('\n');
  const SOLID_FRAG = [
    '#version 300 es', 'precision highp float;', 'uniform vec4 g_Color;', 'out vec4 fragColor;',
    'void main() { fragColor = g_Color; }'
  ].join('\n');
  // Wallpaper Engine's genericparticle shader is an engine built-in, not a file
  // in the package. Particles carry their own per-vertex tint and alpha.
  const PARTICLE_VERT = [
    '#version 300 es', 'precision highp float;', 'in vec3 a_Position;', 'in vec2 a_TexCoord;', 'in vec4 a_Color;',
    'uniform mat4 g_ModelViewProjectionMatrix;', 'out vec2 v_TexCoord;', 'out vec4 v_Color;', 'void main() {',
    '  gl_Position = g_ModelViewProjectionMatrix * vec4(a_Position, 1.0);',
    '  v_TexCoord = a_TexCoord;', '  v_Color = a_Color;', '}'
  ].join('\n');
  const PARTICLE_FRAG = [
    '#version 300 es', 'precision highp float;', 'in vec2 v_TexCoord;', 'in vec4 v_Color;',
    'uniform sampler2D g_Texture0;', 'uniform vec4 g_Color;', 'uniform float g_Brightness;',
    'out vec4 fragColor;', 'void main() {', '  vec4 albedo = texture(g_Texture0, v_TexCoord);',
    '  albedo.rgb *= v_Color.rgb * g_Color.rgb * g_Brightness;', '  albedo.a *= v_Color.a * g_Color.a;',
    '  if (albedo.a < 0.003) discard;', '  fragColor = albedo;', '}'
  ].join('\n');

  WWGL.builtinShader = function builtinShader(name) {
    if (name === 'genericparticle') return { vertex: PARTICLE_VERT, fragment: PARTICLE_FRAG, builtin: 'particle' };
    return { vertex: IMAGE_VERT, fragment: IMAGE_FRAG, builtin: 'image' };
  };
  WWGL.builtinParticle = { vertex: PARTICLE_VERT, fragment: PARTICLE_FRAG, builtin: 'particle' };
  WWGL.builtinImage = { vertex: IMAGE_VERT, fragment: IMAGE_FRAG, builtin: 'image' };
  WWGL.builtinSolid = { vertex: IMAGE_VERT, fragment: SOLID_FRAG, builtin: 'solid' };

  WWGL.compileProgram = function compileProgram(gl, key, vertexSource, fragmentSource) {
    const cache = gl.__wwglPrograms || (gl.__wwglPrograms = new Map());
    if (cache.has(key)) return cache.get(key);
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(String(log));
      }
      return shader;
    }
    let program = null;
    try {
      const vs = compile(gl.VERTEX_SHADER, vertexSource);
      const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
      program = gl.createProgram();
      gl.bindAttribLocation(program, 0, 'a_Position');
      gl.bindAttribLocation(program, 1, 'a_TexCoord');
      gl.bindAttribLocation(program, 2, 'a_Color');
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(String(gl.getProgramInfoLog(program)));
    } catch (error) {
      if (program) gl.deleteProgram(program);
      if (WWGL.onShaderError) WWGL.onShaderError(key, error);
      else console.warn('[webwallgl] ' + key + ': ' + error.message);
      cache.set(key, null);
      return null;
    }
    const info = { program: program, uniforms: Object.create(null), attributes: Object.create(null) };
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const uniform = gl.getActiveUniform(program, i);
      if (!uniform) continue;
      const name = uniform.name.replace(/\[0\]$/, '');
      info.uniforms[name] = { location: gl.getUniformLocation(program, uniform.name), type: uniform.type, size: uniform.size };
    }
    const attrCount = gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < attrCount; i++) {
      const attribute = gl.getActiveAttrib(program, i);
      if (attribute) info.attributes[attribute.name] = gl.getAttribLocation(program, attribute.name);
    }
    cache.set(key, info);
    return info;
  };

  WWGL.blendConstants = BLEND_CONSTANTS;
  WWGL.glslHelpers = H;
})();