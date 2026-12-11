// Fragment shader for the hero (GLSL ES 1.0, WebGL 1). Kept in its own file so
// it can be rendered offline to check frames.
export const HERO_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 res;
uniform float t;
uniform vec2 mouse;     // 0..1; (-1,-1) when away
uniform float hover;    // 0..1
uniform vec3 crash;     // x, y, age; age < 0: none

float fall(float a, float b, float x){ return 1.0 - smoothstep(b, a, x); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(float x){ float i = floor(x), f = fract(x); return mix(hash(vec2(i, 0.0)), hash(vec2(i + 1.0, 0.0)), f * f * (3.0 - 2.0 * f)); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise2(p); p = p * 2.03 + 11.7; a *= 0.5; } return v; }

// Path of thread "seed" at horizontal position x, converging on the sink.
float pathY(float x, float seed, float spread, float sinkX, float sinkY, float wobble, float fi){
  float k = clamp(x / sinkX, 0.0, 1.0);
  float ease = 1.0 - pow(1.0 - k, 2.2);
  float start = (seed - 0.5) * spread + 0.5;
  float y = mix(start, sinkY, ease);
  return y + (vnoise(x * 2.2 + fi * 7.1 + t * 0.22) - 0.5) * wobble * (1.0 - ease);
}

void main(){
  vec2 uv = gl_FragCoord.xy / res;
  float aspect = res.x / res.y;
  vec2 q = vec2(uv.x * aspect, uv.y);
  vec2 sink = vec2(0.80 * aspect, 0.50);
  vec2 m = vec2(mouse.x * aspect, mouse.y);
  vec3 ember = vec3(1.0, 0.50, 0.18);
  vec3 steel = vec3(0.50, 0.56, 0.66);

  // crash ripple
  float shock = 0.0, ringD = 1e3;
  if (crash.z >= 0.0) {
    ringD = length(q - vec2(crash.x * aspect, crash.y)) - crash.z * 0.85;
    shock = exp(-ringD * ringD * 70.0) * exp(-crash.z * 1.4);
  }

  // background: deep fog and a dot grid that brightens toward the sink
  float fog = fbm(q * 2.2 + vec2(t * 0.02, -t * 0.015));
  vec3 col = mix(vec3(0.020, 0.022, 0.028), vec3(0.040, 0.046, 0.060), fog);
  vec2 cell = fract(q * 34.0) - 0.5;
  float dotMask = fall(0.09, 0.05, length(cell));
  col += vec3(0.07, 0.075, 0.09) * dotMask * fall(1.1, 0.0, length(q - sink)) * (0.4 + 0.6 * fog);

  // far threads: thin, dim, slight parallax from the pointer
  float far = 0.0;
  vec2 par = hover * (vec2(mouse.x, mouse.y) - 0.5) * 0.02;
  for (int i = 0; i < 26; i++) {
    float fi = float(i);
    float seed = hash(vec2(fi, 9.1));
    float y = pathY(q.x + par.x, seed, 1.9, sink.x, sink.y, 0.10, fi + 40.0) + par.y;
    float d = abs(q.y - y);
    far += fall(0.0022, 0.0, d) * step(q.x, sink.x);
  }
  col += steel * far * 0.05;

  // near threads with events
  float glow = 0.0, pulse = 0.0, bloom = 0.0, hot = 0.0;
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    float seed = hash(vec2(fi, 3.7));
    float y = pathY(q.x, seed, 1.5, sink.x, sink.y, 0.16, fi);
    float k = clamp(q.x / sink.x, 0.0, 1.0);
    float ease = 1.0 - pow(1.0 - k, 2.2);
    // the pointer parts threads around it
    float dy = y - m.y;
    float md = length(vec2(q.x, y) - m);
    y += hover * dy / (abs(dy) + 0.035) * 0.11 * exp(-md * md * 18.0) * (1.0 - ease * 0.6);
    y += shock * (seed - 0.5) * 0.3;
    md = length(vec2(q.x, y) - m);
    float lit = 1.0 + 4.0 * hover * exp(-md * md * 30.0);
    float d = abs(q.y - y);
    float w = mix(0.0015, 0.0032, ease);
    float on = step(q.x, sink.x);
    float line = fall(w * 3.0, 0.0, d) * on;
    glow += line * (0.03 + 0.10 * ease) * lit;
    glow += exp(-d * d * 6000.0) * 0.010 * on * lit;
    // an event: bright head moving toward the sink with a fading tail
    float speed = 0.09 + seed * 0.10;
    float ph = fract(k * 1.15 - t * speed - seed * 5.0);
    float head = fall(0.006, 0.0, ph) * smoothstep(-0.001, 0.0, ph);
    float tail = exp(-ph * 22.0) * step(0.0, ph);
    float near = exp(-d * d * 22000.0) * on;
    pulse += near * (tail * 0.55 + head * 1.6) * lit;
    bloom += exp(-d * d * 900.0) * exp(-ph * 60.0) * on * 0.10;
    hot += line * exp(-ringD * ringD * 120.0);
  }

  // the durable log leaving the sink: record blocks flowing right
  float right = step(sink.x, q.x);
  float dl = abs(q.y - sink.y);
  float x2 = (q.x - sink.x) * 26.0 - t * 0.55;
  float block = step(0.18, fract(x2)) * fall(0.0075, 0.0055, dl) * right;
  float seam = fall(0.0012, 0.0, dl) * right;
  float fadeR = fall(aspect, sink.x, q.x);
  float rec = hash(vec2(floor(x2), 2.0));
  vec3 logCol = mix(steel, ember, step(0.72, rec)) * block * (0.18 + 0.3 * rec) * fadeR + ember * seam * 0.25 * fadeR;

  // commits: rings leaving the sink
  float r = length((q - sink) * vec2(1.0, 1.25));
  float rings = 0.0;
  for (int j = 0; j < 3; j++) {
    float age = fract(t * 0.35 + float(j) / 3.0);
    float rr = r - age * 0.22;
    rings += exp(-rr * rr * 4000.0) * (1.0 - age) * 0.10;
  }
  float core = exp(-length(q - sink) * 26.0);

  col += steel * glow;
  col += mix(ember, vec3(1.0, 0.85, 0.7), 0.25) * pulse;
  col += ember * bloom;
  col += logCol;
  col += ember * (rings + core * 0.5);
  col += vec3(1.0, 0.25, 0.2) * (hot * 0.6 + shock * 0.12);
  col += ember * hover * 0.05 * exp(-dot(q - m, q - m) * 60.0);

  col = 1.0 - exp(-col * 1.15);
  col *= fall(1.4, 0.35, length((uv - vec2(0.56, 0.5)) * vec2(1.25, 1.0)));
  col *= 0.42 + 0.58 * smoothstep(0.12, 0.72, uv.x);
  col += (hash(gl_FragCoord.xy + fract(t) * 7.0) - 0.5) * 0.014;
  gl_FragColor = vec4(col, 1.0);
}`;
