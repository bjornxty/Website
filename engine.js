(() => {
'use strict';
const P = 44, STARS = 5000, FOCAL = 1.7;
const TYPES = { blackhole: 1, magnetar: 2, twinstars: 3, ringedplanet: 4, crystal: 5, nebula: 6, comet: 7 };

const HEAD = `#version 300 es
precision highp float;
uniform float t, dist, asp, warp;
uniform vec2 ang;
uniform vec3 tgt;
mat3 rot() {
  float cy = cos(ang.x), sy = sin(ang.x), cp = cos(ang.y), sp = sin(ang.y);
  return mat3(1,0,0, 0,cp,sp, 0,-sp,cp) * mat3(cy,0,-sy, 0,1,0, sy,0,cy);
}
vec3 wrap(vec3 p) { vec3 d = p - tgt; d.xz = mod(d.xz + ${P / 2}.0, ${P}.0) - ${P / 2}.0; return d; }
vec4 proj(vec3 v) { return vec4(v.x * ${FOCAL} / asp, v.y * ${FOCAL}, 0.0, -v.z); }
`;

const SKY_VS = HEAD + `
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
  gl_Position = vec4(uv, 0, 1);
}`;

const SKY_FS = HEAD + `
in vec2 uv;
out vec4 o;
float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i+vec3(1,0,0)), f.x), mix(h(i+vec3(0,1,0)), h(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(h(i+vec3(0,0,1)), h(i+vec3(1,0,1)), f.x), mix(h(i+vec3(0,1,1)), h(i+vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  vec3 d = transpose(rot()) * normalize(vec3(uv.x * asp, uv.y, -${FOCAL}));
  float y = d.y + d.x * 0.18;
  float band = exp(-y * y * 14.0);
  float n = noise(d * 4.0) * 0.6 + noise(d * 11.0) * 0.4;
  float lane = exp(-pow((y + (n - 0.5) * 0.25) * 16.0, 2.0)) * smoothstep(0.35, 0.65, n);
  vec3 c = vec3(0.012, 0.012, 0.028) + band * mix(vec3(0.07, 0.08, 0.17), vec3(0.2, 0.15, 0.16), n) * (0.5 + n);
  o = vec4(c * (1.0 - lane * 0.7), 1);
}`;

const STAR_VS = HEAD + `
layout(location=0) in vec4 p;
layout(location=1) in vec3 col;
out vec4 c;
void main() {
  vec3 w = wrap(p.xyz);
  vec3 v = rot() * w - vec3(0, 0, dist);
  gl_Position = proj(v);
  gl_Position.xy *= 1.0 + p.w * warp * 0.3;
  gl_PointSize = clamp(28.0 / -v.z, 1.0, 5.0);
  float tw = 0.75 + 0.25 * sin(t * 2.0 + p.x * 17.0);
  float fade = 1.0 - smoothstep(${P * 0.32}, ${P * 0.5}.0, length(w.xz));
  c = vec4(col, 1) * tw * fade;
}`;

const STAR_FS = HEAD + `
in vec4 c;
out vec4 o;
void main() { o = c; }`;

const OBJ_VS = HEAD + `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 info;
out vec2 q;
out vec3 k;
out float fade;
void main() {
  q = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * 1.6;
  vec3 w = wrap(pos);
  vec3 v = rot() * w - vec3(0, 0, dist);
  v.xy += q * info.y;
  k = info;
  fade = 1.0 - smoothstep(${P * 0.32}, ${P * 0.5}.0, length(w.xz));
  gl_Position = proj(v);
}`;

const OBJ_FS = HEAD + `
in vec2 q;
in vec3 k;
in float fade;
out vec4 o;
float glow(vec2 p, float s) { return exp(-dot(p, p) * s); }
float ring(float r, float at, float w) { return exp(-pow((r - at) / w, 2.0)); }
mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
void main() {
  float type = k.x, r = length(q), a = 0.0;
  vec3 c = vec3(0);
  if (type == 1.0) {
    vec2 d = turn(0.35) * q;
    float e = length(d * vec2(1.0, 3.4));
    float disk = smoothstep(0.55, 0.75, e) * smoothstep(1.55, 0.9, e);
    disk *= 0.8 + 0.2 * sin(atan(d.y * 3.4, d.x) * 5.0 - t * 3.0);
    float hole = smoothstep(0.52, 0.47, r);
    float front = step(d.y, 0.0);
    c = vec3(1.0, 0.65, 0.2) * (disk * max(front, 1.0 - hole) + ring(r, 0.53, 0.04));
    a = hole;
  } else if (type == 2.0) {
    vec2 b = turn(t * 2.5) * q;
    float beam = exp(-abs(b.x) * 14.0) * smoothstep(1.5, 0.2, abs(b.y));
    float wave = ring(r, fract(t * 0.6) * 1.4, 0.04) * (1.0 - fract(t * 0.6));
    c = vec3(0.25, 0.65, 1.0) * (beam + wave + glow(q, 6.0)) + glow(q, 30.0);
  } else if (type == 3.0) {
    vec2 s = vec2(sin(t * 1.4) * 0.65, sin(t * 2.8) * 0.3);
    c = vec3(0.2, 1.0, 0.6) * glow(q - s, 18.0) + vec3(0.65, 0.35, 1.0) * glow(q + s, 18.0);
    c += vec3(0.4, 0.7, 0.8) * glow(q * vec2(1.0, 2.5), 2.0) * 0.3;
  } else if (type == 4.0) {
    float an = atan(q.y, q.x);
    float oct = r * cos(mod(an, 0.7854) - 0.3927);
    float body = smoothstep(0.6, 0.57, oct);
    vec2 d = turn(-0.4) * q * vec2(1.0, 3.0);
    float band = ring(length(d), 1.15, 0.07) * max(1.0 - body, step(d.y, 0.0));
    float packet = pow(0.5 + 0.5 * sin(atan(d.y, d.x) * 6.0 - t * 4.0), 8.0);
    c = vec3(0.28, 0.3, 0.75) * body * (0.5 + 0.5 * clamp(q.y - q.x + 0.5, 0.0, 1.0));
    c += band * (vec3(0.45, 0.5, 0.9) + packet);
    a = body;
  } else if (type == 5.0) {
    float m = abs(q.x) * 1.5 + abs(q.y);
    c = vec3(0.4, 0.9, 1.0) * (ring(m, 0.8, 0.05) + smoothstep(0.8, 0.0, m) * 0.6);
  } else if (type == 6.0) {
    float sw = sin(atan(q.y, q.x) * 2.0 + r * 7.0 - t);
    c = vec3(0.7, 0.35, 0.9) * glow(q, 2.5) * (0.7 + 0.5 * sw);
  } else if (type == 7.0) {
    vec2 d = turn(-0.6) * q;
    c = vec3(0.6, 0.85, 1.0) * (glow(d, 20.0) + exp(-abs(d.y) * 9.0) * smoothstep(1.4, 0.0, -d.x) * step(d.x, 0.0));
  } else {
    c = vec3(0.8, 0.85, 1.0) * glow(q, 8.0);
  }
  c += vec3(1.0, 0.8, 0.3) * ring(r, 1.42, 0.025) * k.z * 0.8;
  o = vec4(c, a) * fade;
}`;

let gl, cv, items = [], sky, star, obj, starBuf, objBuf;
let yaw = 0.6, pitch = 0.3, dist = 11, tgt = [0, 0, 0], anim = null, time = 0, last = 0, warp = 0;
const listeners = [], pointers = new Map();
let moved = 0;

const wrapDelta = d => ((d + P / 2) % P + P) % P - P / 2;

function program(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  const u = {};
  for (const n of ['t', 'dist', 'asp', 'warp', 'ang', 'tgt']) u[n] = gl.getUniformLocation(p, n);
  return { p, u };
}

function vao(data, sizes, divisor) {
  const v = gl.createVertexArray();
  gl.bindVertexArray(v);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  const stride = sizes.reduce((a, b) => a + b) * 4;
  let off = 0;
  sizes.forEach((n, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, off);
    gl.vertexAttribDivisor(i, divisor);
    off += n * 4;
  });
  return v;
}

function build() {
  sky = program(SKY_VS, SKY_FS);
  star = program(STAR_VS, STAR_FS);
  obj = program(OBJ_VS, OBJ_FS);
  const s = [], colors = [[.9, .92, 1], [.7, .77, 1], [.77, .67, 1], [1, .89, .75]];
  for (let i = 0; i < STARS; i++) {
    const x = (Math.random() - .5) * P, z = (Math.random() - .5) * P;
    const y = (Math.random() - .5) * (Math.random() < .7 ? 5 : 26) * Math.random();
    const c = colors[Math.random() * 4 | 0];
    s.push(x, y, z, 0, ...c, x, y, z, 1, ...c);
  }
  starBuf = vao(s, [4, 3], 0);
  objBuf = vao(items.flatMap(d => [...d.pos, TYPES[d.type] || 0, d.size || .7, d.native ? 1 : 0]), [3, 3], 1);
}

function use(prog) {
  gl.useProgram(prog.p);
  const u = prog.u;
  gl.uniform1f(u.t, time);
  gl.uniform1f(u.dist, dist);
  gl.uniform1f(u.asp, cv.width / cv.height);
  gl.uniform1f(u.warp, warp);
  gl.uniform2f(u.ang, yaw, pitch);
  gl.uniform3fv(u.tgt, tgt);
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000 || 0, .05);
  last = now;
  time = (time + dt) % 3600;
  warp = 0;
  if (anim) {
    anim.k = Math.min(1, anim.k + dt / anim.dur);
    const e = anim.k * anim.k * (3 - 2 * anim.k);
    tgt = anim.from.map((v, i) => v + anim.move[i] * e);
    dist = anim.d0 + (5 - anim.d0) * e;
    if (anim.fast) warp = Math.sin(anim.k * Math.PI);
    if (anim.k === 1) anim = null;
  } else if (!pointers.size) yaw += dt * .015;
  if (gl.isContextLost()) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  gl.viewport(0, 0, w, h);
  gl.disable(gl.BLEND);
  use(sky);
  gl.bindVertexArray(null);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  use(star);
  gl.bindVertexArray(starBuf);
  gl.drawArrays(gl.POINTS, 0, STARS * 2);
  if (warp > .01) gl.drawArrays(gl.LINES, 0, STARS * 2);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  use(obj);
  gl.bindVertexArray(objBuf);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, items.length);
}

function position(id) {
  const d = items.find(i => i.id === id);
  if (!d) return null;
  const x = wrapDelta(d.pos[0] - tgt[0]), y = d.pos[1] - tgt[1], z = wrapDelta(d.pos[2] - tgt[2]);
  const rx = Math.cos(yaw) * x + Math.sin(yaw) * z, rz = Math.cos(yaw) * z - Math.sin(yaw) * x;
  const ry = Math.cos(pitch) * y - Math.sin(pitch) * rz;
  const depth = dist - (Math.sin(pitch) * y + Math.cos(pitch) * rz);
  if (depth <= .1) return null;
  const s = FOCAL * cv.clientHeight / 2 / depth;
  return { x: cv.clientWidth / 2 + rx * s, y: cv.clientHeight / 2 - ry * s, r: (d.size || .7) * s };
}

function travel(id, fast) {
  const d = items.find(i => i.id === id);
  if (!d) return;
  const move = [wrapDelta(d.pos[0] - tgt[0]), d.pos[1] - tgt[1], wrapDelta(d.pos[2] - tgt[2])];
  anim = { from: tgt.slice(), move, d0: dist, k: 0, dur: fast ? 1.2 : .8, fast };
  listeners.forEach(cb => cb(d));
}

function tap(x, y) {
  const rect = cv.getBoundingClientRect();
  let best = null, near = Infinity;
  for (const d of items) {
    const p = position(d.id);
    if (!p) continue;
    const gap = Math.hypot(p.x - x + rect.left, p.y - y + rect.top);
    if (gap < Math.max(p.r, 24) && gap < near) { near = gap; best = d; }
  }
  if (best) travel(best.id, true);
  else listeners.forEach(cb => cb(null));
}

const zoom = f => { anim = null; dist = Math.min(20, Math.max(3, dist * f)); };
const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

function bind() {
  cv.style.touchAction = 'none';
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    if (!pointers.size) moved = 0;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  cv.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    const before = pointers.size === 2 ? spread() : 0;
    p.x = e.clientX;
    p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (before) { moved = 99; zoom(before / (spread() || 1)); }
    else if (moved > 6) {
      anim = null;
      yaw += dx * .005;
      pitch = Math.min(1.3, Math.max(-1.3, pitch + dy * .005));
    }
  });
  const up = e => {
    if (!pointers.delete(e.pointerId)) return;
    if (e.type === 'pointerup' && !pointers.size && moved <= 6) tap(e.clientX, e.clientY);
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .001)); }, { passive: false });
  cv.addEventListener('webglcontextlost', e => e.preventDefault());
  cv.addEventListener('webglcontextrestored', build);
}

window.Galaxy = {
  init(canvas, data) {
    cv = canvas;
    items = data;
    gl = cv.getContext('webgl2', { alpha: false });
    if (!gl) return false;
    build();
    bind();
    requestAnimationFrame(frame);
    return true;
  },
  focus: id => travel(id, false),
  warpTo: id => travel(id, true),
  onSelect: cb => listeners.push(cb),
  position
};
})();
