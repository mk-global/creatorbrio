/**
 * The one rule a treated picture is drawn by (#615), in the preview and in the
 * export alike: two fragment shaders. `LAYER` treats one picture, `MIX` puts
 * the outgoing and the incoming one together. Sizes are shares of the frame's
 * height, so a small preview and a full export show the same thing, and every
 * random number comes from the frame's own number, so a frame is always drawn
 * the same way.
 */
import { MIX_SHAPES } from "@/types/picture";
import { LAYER_ORDER, MIX_ORDER } from "./channels";

/** Samples a softened or smeared picture is made of. */
export const SAMPLES = 40;

const names = (order: readonly string[]) => order.map((n, i) => `#define ${n.toUpperCase()} c[${i}]`).join("\n");

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 size;
uniform float flip;
uniform vec2 point;
uniform int seed;
uniform int tick;
out vec4 o;
uint mixed(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float rnd(ivec2 p, int s) { return float(mixed(uint(p.x) + mixed(uint(p.y) + mixed(uint(s)))) & 0xffffffu) / 16777215.0; }
float smoothNoise(vec2 p, int s) {
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rnd(i, s), rnd(i + ivec2(1, 0), s), f.x), mix(rnd(i + ivec2(0, 1), s), rnd(i + ivec2(1, 1), s), f.x), f.y);
}
vec2 here() { vec2 u = gl_FragCoord.xy / size; return flip > 0.5 ? vec2(u.x, 1.0 - u.y) : u; }
`;

export const VERTEX = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

export const LAYER = `${HEAD}
uniform sampler2D tex;
uniform vec4 win;
uniform float c[${LAYER_ORDER.length}];
uniform float to[4];
uniform int edge;
uniform int box;
uniform vec3 tintDark;
uniform vec3 tintLight;
uniform vec3 ringColor;
${names(LAYER_ORDER)}
const float GOLDEN = 2.39996323;
vec4 fetch(vec2 u, float lod) {
  float seen = 1.0;
  if (edge == 0) u = 1.0 - abs(1.0 - mod(u, 2.0));
  else if (edge == 1) u = fract(u);
  else { vec2 d = min(u, 1.0 - u) * size; seen = clamp(min(d.x, d.y) + 0.5, 0.0, 1.0); }
  vec2 half_ = 0.5 / size;
  vec3 rgb = textureLod(tex, win.xy + clamp(u, half_, 1.0 - half_) * win.zw, lod).rgb;
  return edge == 3 ? vec4(rgb * seen, seen) : vec4(rgb * seen, 1.0);
}
vec2 placed(vec2 p, float asp, float k) {
  float z = mix(ZOOM, to[0], k); vec2 t = vec2(mix(X, to[1], k) * asp, mix(Y, to[2], k)); float r = radians(mix(ROTATE, to[3], k));
  vec2 q = p - t; float s = sin(r), n = cos(r);
  return vec2(n * q.x + s * q.y, n * q.y - s * q.x) / z;
}
void main() {
  float asp = size.x / size.y;
  vec2 u = here();
  if (PIXELATE > 0.0) { float cells = mix(size.y / 2.0, 14.0, pow(PIXELATE, 0.35)); vec2 g = vec2(cells * asp, cells); u = (floor(u * g) + 0.5) / g; }
  vec2 p = vec2((u.x - 0.5) * asp, u.y - 0.5);
  vec2 centre = vec2((point.x - 0.5) * asp, point.y - 0.5);
  vec2 away = p - centre;
  float far = (box == 1 ? max(abs(away.x) / 1.6, abs(away.y)) : length(away)) / max(REGION, 0.001);
  float inside = 1.0 - smoothstep(1.0 - FEATHER, 1.0 + 2.0 / (size.y * max(REGION, 0.001)), far);
  float outside = 1.0 - inside;
  if (LIFT > 1.0) p = centre + away / mix(1.0, LIFT, inside);
  if (BEND != 0.0) p *= 1.0 + BEND * (dot(p, p) - 0.25) * (BEND > 0.0 ? -0.9 : -1.6);
  if (RIPPLE > 0.0) p += RIPPLE * 0.03 * vec2(sin(p.y * 23.0 + float(seed) * 0.21), cos(p.x * 19.0 + float(seed) * 0.17));
  float tear = 0.0;
  if (GLITCH > 0.0) {
    int row = int(floor(u.y * 26.0)); float chance = rnd(ivec2(row, 7), tick);
    if (chance < GLITCH * 0.7) tear = (rnd(ivec2(row, 3), tick) - 0.5) * GLITCH * 0.35;
    p.x += tear;
  }
  float soft = BLUR * BLUR * 0.5 + BLUR * 0.06;
  float around = SOFTEN * outside; soft = max(soft, around * around * 0.12 + around * 0.02);
  bool moves = abs(to[0] - ZOOM) + abs(to[1] - X) + abs(to[2] - Y) + abs(to[3] - ROTATE) > 0.00005;
  int n = soft > 0.0004 || moves ? ${SAMPLES} : 1;
  float split = FRINGE * 0.045 + abs(tear) * 0.12;
  // Each sample reads the picture as coarse as the samples lie apart, or its fine detail would show as noise.
  float smear = moves ? length(placed(p, asp, 1.0) - placed(p, asp, 0.0)) : 0.0;
  float lod = n == 1 ? 0.0 : log2(max(1.0, max(soft * 2.0 / sqrt(float(n)), smear / float(n)) * size.y));
  float jitter = n == 1 ? 0.5 : rnd(ivec2(gl_FragCoord.xy), 11);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < n; i++) {
    float k = n == 1 ? 0.5 : (float(i) + jitter) / float(n);
    vec2 disc = soft > 0.0 && n > 1 ? soft * sqrt((float(i) + 0.5) / float(n)) * vec2(cos(float(i) * GOLDEN), sin(float(i) * GOLDEN)) : vec2(0.0);
    vec2 q = placed(p + disc, asp, k);
    vec2 v = vec2(q.x / asp + 0.5, q.y + 0.5);
    if (split > 0.0) {
      vec2 apart = (q * dot(q, q) * 1.6 + vec2(sign(tear) * 0.15, 0.0)) * split; apart.x /= asp;
      vec4 g = fetch(v, lod);
      sum += vec4(fetch(v - apart, lod).r, g.g, fetch(v + apart, lod).b, g.a);
    } else sum += fetch(v, lod);
  }
  sum /= float(n);
  float a = sum.a;
  vec3 rgb = a > 0.0 ? sum.rgb / a : vec3(0.0);
  rgb *= exp2(EXPOSURE);
  rgb = clamp((rgb - 0.5) * CONTRAST + 0.5, 0.0, 1.0);
  float grey = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = clamp(mix(vec3(grey), rgb, SATURATION * (1.0 - DRAIN * outside)), 0.0, 1.0);
  rgb = mix(rgb, mix(tintDark, tintLight, grey), TINT);
  rgb *= 1.0 - DIM * outside * 0.85;
  vec2 s = vec2((u.x - 0.5) * asp, u.y - 0.5);
  if (VIGNETTE > 0.0) rgb *= 1.0 - VIGNETTE * 0.9 * smoothstep(0.25, 1.05, length(s / vec2(max(asp, 1.0), max(1.0, 1.0 / asp))) * 1.5);
  if (DUST > 0.0) {
    for (int i = 0; i < 7; i++) {
      if (rnd(ivec2(i, 1), tick) > DUST * 0.6) continue;
      vec2 at = vec2((rnd(ivec2(i, 2), tick) - 0.5) * asp, rnd(ivec2(i, 3), tick) - 0.5);
      float r = 0.0012 + 0.004 * rnd(ivec2(i, 4), tick) * rnd(ivec2(i, 5), tick);
      vec2 d = s - at; d += 0.6 * r * (vec2(smoothNoise(s * 300.0, i), smoothNoise(s * 300.0, i + 9)) - 0.5);
      rgb = mix(rgb, vec3(rnd(ivec2(i, 6), tick) > 0.45 ? 0.92 : 0.05), 0.75 * (1.0 - smoothstep(r * 0.6, r, length(d * vec2(1.0, 0.4 + rnd(ivec2(i, 8), tick))))));
    }
    if (rnd(ivec2(1, 40), tick / 3) < DUST * 0.5) {
      float x = (rnd(ivec2(2, 40), tick / 9) - 0.5) * asp + 0.004 * sin(s.y * 9.0);
      rgb = mix(rgb, vec3(0.9), 0.35 * (1.0 - smoothstep(0.0004, 0.0013, abs(s.x - x))) * smoothNoise(vec2(s.y * 14.0, 1.0), tick));
    }
  }
  if (GRAIN > 0.0) {
    vec2 g = u * vec2(asp, 1.0) * 720.0;
    float light_ = smoothNoise(g, seed * 2 + 1) + smoothNoise(g * 0.5, seed * 2 + 2) - 1.0;
    rgb += light_ * GRAIN * 0.42 * (0.35 + 0.65 * (1.0 - abs(2.0 * grey - 1.0)));
  }
  if (RING > 0.0) { float w = 0.0035 / max(REGION, 0.001); rgb = mix(rgb, ringColor, RING * (1.0 - smoothstep(w, w * 1.6, abs(far - 1.0)))); }
  if (BARS > 0.0) rgb *= step(BARS, u.y) * step(BARS, 1.0 - u.y);
  o = vec4(clamp(rgb, 0.0, 1.0) * a, a);
}`;

const shape = (name: (typeof MIX_SHAPES)[number]) => MIX_SHAPES.indexOf(name);

export const MIX = `${HEAD}
uniform sampler2D from;
uniform sampler2D into;
uniform float c[${MIX_ORDER.length}];
uniform int shape;
uniform float angle;
uniform float count;
uniform float feather;
uniform vec3 light;
${names(MIX_ORDER)}
float come(float at) { float f = max(feather, 0.002); return 1.0 - smoothstep(MIX * (1.0 + f) - f, MIX * (1.0 + f), at); }
void main() {
  vec2 u = here();
  float asp = size.x / size.y;
  vec4 a = texture(from, u), b = texture(into, u);
  vec2 p = vec2((u.x - 0.5) * asp, u.y - 0.5);
  vec2 dir = vec2(cos(radians(angle)), sin(radians(angle)));
  float along = dot(p, dir) / (abs(dir.x) * asp + abs(dir.y)) + 0.5;
  vec3 rgb;
  if (shape == ${shape("over")}) rgb = b.rgb + a.rgb * (1.0 - b.a);
  else if (shape == ${shape("under")}) rgb = a.rgb + b.rgb * (1.0 - a.a);
  else {
    float w = MIX;
    if (shape == ${shape("cut")}) w = step(0.5, MIX);
    else if (shape == ${shape("linear")}) w = come(along);
    else if (shape == ${shape("radial")}) { vec2 q = vec2((u.x - point.x) * asp, u.y - point.y); vec2 far = vec2(max(point.x, 1.0 - point.x) * asp, max(point.y, 1.0 - point.y)); w = come(length(q) / length(far)); }
    else if (shape == ${shape("blinds")}) w = come(fract(along * count * 0.9999));
    else if (shape == ${shape("noise")}) { float n = 0.55 * smoothNoise(p * 4.0, 3) + 0.3 * smoothNoise(p * 9.0, 5) + 0.15 * smoothNoise(p * 24.0, 7); w = come(clamp((n - 0.2) / 0.6, 0.0, 1.0)); }
    else if (shape == ${shape("luma")}) w = come(1.0 - dot(a.rgb, vec3(0.2126, 0.7152, 0.0722)));
    if (MIX <= 0.0) w = 0.0;
    if (MIX >= 1.0) w = 1.0;
    rgb = mix(a.rgb, b.rgb, w);
  }
  rgb *= 1.0 - DARK;
  if (LEAK > 0.0) {
    float t = float(seed) * 0.045;
    float glow = smoothNoise(vec2(p.x * 1.3 - t * 1.7, p.y * 0.9 + t * 0.4), 21) * 0.7 + smoothNoise(vec2(p.x * 2.4 + t, p.y * 1.6), 22) * 0.45;
    float k = clamp(LEAK * (glow * 1.6 - 0.25 + LEAK * 0.5), 0.0, 1.0);
    rgb = 1.0 - (1.0 - rgb) * (1.0 - mix(light, vec3(1.0), k * k * 0.6) * k);
  }
  rgb = mix(rgb, light, FLASH);
  o = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;
