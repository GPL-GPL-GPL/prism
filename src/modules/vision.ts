import { ModuleGL, type RenderCtx } from "./base";
import { SpectrumShaper } from "../audio/spectrum-dsp";
import { compile } from "../gl/context";
import { lutTexture } from "../gl/colormaps";
import type { ColormapName } from "../gl/colormaps";
import { fmtHz } from "../ui/hz";

const RULER_FREQS = [40, 100, 250, 500, 1000, 2500, 5000, 10000];

// Vision: 3D spectrum landscape — the spectrogram history extruded as a
// heightfield flowing away from the camera. Newest audio at the front.

const GX = 160; // frequency columns
const GZ = 120; // time rows
const HISTORY = 256;
const POINTS = 256;

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aGrid; // x: freq 0..1, y: depth 0..1 (0 = front)
uniform sampler2D uSpec;
uniform float uHead;   // ring head 0..1
uniform vec3 uEye;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform float uAspect;
out float vH;
out float vB;

mat4 perspective(float fovy, float aspect, float near, float far) {
  float f = 1.0 / tan(fovy * 0.5);
  return mat4(
    f / aspect, 0.0, 0.0, 0.0,
    0.0, f, 0.0, 0.0,
    0.0, 0.0, (far + near) / (near - far), -1.0,
    0.0, 0.0, (2.0 * far * near) / (near - far), 0.0
  );
}

void main() {
  float fx = aGrid.x;
  float b = aGrid.y;
  float texX = fract(uHead - b * 0.96 - 0.004);
  float hgt = texture(uSpec, vec2(texX, fx)).r;
  hgt = pow(hgt, 1.2);
  vH = hgt;
  vB = b;

  vec3 pos = vec3((fx * 2.0 - 1.0) * 2.6, hgt * 1.15, -b * 5.5);
  vec3 p = pos - uEye;
  vec3 v = vec3(dot(p, uRight), dot(p, uUp), dot(p, uFwd));
  gl_Position = perspective(1.05, uAspect, 0.05, 30.0) * vec4(v.xy, -v.z, 1.0);
  gl_PointSize = 2.0;
}`;

const FS = `#version 300 es
precision highp float;
in float vH;
in float vB;
uniform sampler2D uLut;
uniform vec3 uBg;
uniform float uWire;  // 0 fill, 1 additive lines
uniform float uBoost; // projector mode exposure lift
out vec4 frag;
void main() {
  float fog = pow(vB, 1.35);
  if (uWire > 0.5) {
    vec3 c = texture(uLut, vec2(clamp(vH * 1.35 + 0.12, 0.0, 1.0), 0.5)).rgb;
    float a = (0.4 + vH * 1.8) * (1.0 - fog * 0.85);
    frag = vec4(c * a * (1.0 + uBoost * 0.5), 1.0);
  } else {
    vec3 c = texture(uLut, vec2(clamp(vH * 1.3 + 0.06, 0.0, 1.0), 0.5)).rgb;
    c *= 0.85 + vH * 1.6;
    c += c * vH * 0.5; // emissive lift on peaks
    c = mix(c, uBg, fog * 0.9);
    frag = vec4(c * (1.0 + uBoost * 0.45), 1.0);
  }
}`;

export class VisionModule extends ModuleGL {
  readonly title = "vision";
  readonly variants = ["landscape", "wire", "silk", "points"];
  private shaper = new SpectrumShaper({
    points: POINTS,
    attack: 0.85,
    release: 0.35,
    tiltDbPerOct: 3.5,
    dbFloor: -78,
  });
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private triIbo: WebGLBuffer;
  private rowIbo: WebGLBuffer;
  private colIbo: WebGLBuffer;
  private triCount = 0;
  private rowCount = 0;
  private colCount = 0;
  private vertCount = GX * GZ;
  private specTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private lutName: ColormapName | null = null;
  private head = 0;
  private colWait = 0;
  private column = new Uint8Array(POINTS);
  private u: Record<string, WebGLUniformLocation> = {};
  private bgRgb: [number, number, number] = [0, 0, 0];
  private bgHex = "";

  // orbit / dolly / projector state
  private az = 0;
  private dolly = 1;
  private boost = false;
  private prevLow = 0;
  private flash = 0;
  private orbitFrom: { x: number; y: number } | null = null;
  private cam = {
    eye: [0, 1, 1] as number[],
    right: [1, 0, 0] as number[],
    up: [0, 1, 0] as number[],
    fwd: [0, 0, -1] as number[],
  };

  setBoost(b: boolean): void {
    this.boost = b;
    this.flash = 0;
  }

  constructor() {
    super();
    const gl = this.gl;
    this.prog = compile(gl, VS, FS);

    // grid vertices
    const verts = new Float32Array(GX * GZ * 2);
    let k = 0;
    for (let z = 0; z < GZ; z++) {
      for (let x = 0; x < GX; x++) {
        verts[k++] = x / (GX - 1);
        verts[k++] = z / (GZ - 1);
      }
    }
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // triangle indices
    const tris = new Uint32Array((GX - 1) * (GZ - 1) * 6);
    k = 0;
    for (let z = 0; z < GZ - 1; z++) {
      for (let x = 0; x < GX - 1; x++) {
        const a = z * GX + x;
        tris[k++] = a;
        tris[k++] = a + 1;
        tris[k++] = a + GX;
        tris[k++] = a + 1;
        tris[k++] = a + GX + 1;
        tris[k++] = a + GX;
      }
    }
    this.triCount = k;
    this.triIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tris, gl.STATIC_DRAW);

    // row lines (constant depth — classic landscape wire)
    const rows = new Uint32Array(GZ * (GX - 1) * 2);
    k = 0;
    for (let z = 0; z < GZ; z++) {
      for (let x = 0; x < GX - 1; x++) {
        rows[k++] = z * GX + x;
        rows[k++] = z * GX + x + 1;
      }
    }
    this.rowCount = k;
    this.rowIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.rowIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, rows, gl.STATIC_DRAW);

    // column lines (constant frequency — "silk" threads flowing back)
    const cols = new Uint32Array(GX * (GZ - 1) * 2);
    k = 0;
    for (let x = 0; x < GX; x++) {
      for (let z = 0; z < GZ - 1; z++) {
        cols[k++] = z * GX + x;
        cols[k++] = (z + 1) * GX + x;
      }
    }
    this.colCount = k;
    this.colIbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.colIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cols, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    this.specTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, HISTORY, POINTS, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.lutTex = gl.createTexture()!;

    gl.useProgram(this.prog);
    for (const name of [
      "uSpec",
      "uLut",
      "uHead",
      "uEye",
      "uRight",
      "uUp",
      "uFwd",
      "uAspect",
      "uBg",
      "uWire",
      "uBoost",
    ]) {
      this.u[name] = gl.getUniformLocation(this.prog, name)!;
    }
    gl.uniform1i(this.u.uSpec as WebGLUniformLocation, 0);
    gl.uniform1i(this.u.uLut as WebGLUniformLocation, 1);

    // drag to orbit, wheel to dolly
    this.el.addEventListener("pointerdown", (e) => {
      this.orbitFrom = { x: e.clientX, y: e.clientY };
      this.el.setPointerCapture(e.pointerId);
    });
    this.el.addEventListener("pointermove", (e) => {
      if (!this.orbitFrom) return;
      this.az -= (e.clientX - this.orbitFrom.x) * 0.005;
      this.el2 = Math.max(-0.45, Math.min(0.6, this.el2 + (e.clientY - this.orbitFrom.y) * 0.004));
      this.orbitFrom = { x: e.clientX, y: e.clientY };
    });
    this.el.addEventListener("pointerup", () => (this.orbitFrom = null));
    this.el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.dolly = Math.max(0.45, Math.min(2.4, this.dolly * (e.deltaY > 0 ? 1.08 : 1 / 1.08)));
      },
      { passive: false }
    );
    this.finalize();
  }

  private el2 = 0; // pitch offset ("el" name is taken by the DOM element)

  private computeCamera(time: number, low: number): void {
    const sway = Math.sin(time * 0.22) * (this.boost ? 0.3 : 0.14);
    const camY = 0.85 + low * 0.08;
    const at = [0, 0.12, -2.4];
    const eye0 = [sway, camY + 0.25, 0.85 - low * 0.08];
    let vx = eye0[0] - at[0];
    let vy = eye0[1] - at[1];
    let vz = eye0[2] - at[2];
    let r = Math.hypot(vx, vy, vz);
    let theta = Math.atan2(vx, vz);
    let phi = Math.asin(vy / r);
    theta += this.az;
    phi = Math.max(0.06, Math.min(1.25, phi + this.el2));
    r *= this.dolly;
    vx = r * Math.cos(phi) * Math.sin(theta);
    vy = r * Math.sin(phi);
    vz = r * Math.cos(phi) * Math.cos(theta);
    const eye = [at[0] + vx, at[1] + vy, at[2] + vz];
    let fwd = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
    const fl = Math.hypot(fwd[0], fwd[1], fwd[2]);
    fwd = [fwd[0] / fl, fwd[1] / fl, fwd[2] / fl];
    let right = [-fwd[2], 0, fwd[0]];
    const rl = Math.hypot(right[0], right[1], right[2]) || 1;
    right = [right[0] / rl, right[1] / rl, right[2] / rl];
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    this.cam = { eye, right, up, fwd };
  }

  render({ engine, theme, dt, time }: RenderCtx): void {
    const gl = this.gl;
    if (!engine.frozen) this.shaper.update(engine.binsDb, engine.binHz, dt);

    if (this.lutName !== theme.colormap) {
      gl.deleteTexture(this.lutTex);
      this.lutTex = lutTexture(gl, theme.colormap);
      this.lutName = theme.colormap;
    }
    if (this.bgHex !== theme.bg) {
      this.bgHex = theme.bg;
      this.bgRgb = [
        parseInt(theme.bg.slice(1, 3), 16) / 255,
        parseInt(theme.bg.slice(3, 5), 16) / 255,
        parseInt(theme.bg.slice(5, 7), 16) / 255,
      ];
    }

    // feed the ring
    const colsPerSec = 55;
    if (!engine.frozen) this.colWait += dt * colsPerSec;
    let cols = Math.min(4, Math.floor(this.colWait));
    this.colWait -= cols;
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    while (cols-- > 0) {
      for (let i = 0; i < POINTS; i++) {
        this.column[i] = Math.max(0, Math.min(255, this.shaper.values[i] * 255));
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, this.head, 0, 1, POINTS, gl.RED, gl.UNSIGNED_BYTE, this.column);
      this.head = (this.head + 1) % HISTORY;
    }

    let low = 0;
    for (let i = 0; i < 30; i++) low = Math.max(low, this.shaper.values[i]);

    gl.clearColor(this.bgRgb[0], this.bgRgb[1], this.bgRgb[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    // camera + transient flash
    this.computeCamera(time, low);
    if (this.boost && low > this.prevLow + 0.16) this.flash = 0.55;
    this.prevLow = this.prevLow * 0.8 + low * 0.2;
    this.flash *= Math.exp(-5 * dt);

    gl.uniform1f(this.u.uHead as WebGLUniformLocation, (this.head - 1 + HISTORY) / HISTORY % 1);
    gl.uniform3fv(this.u.uEye as WebGLUniformLocation, this.cam.eye);
    gl.uniform3fv(this.u.uRight as WebGLUniformLocation, this.cam.right);
    gl.uniform3fv(this.u.uUp as WebGLUniformLocation, this.cam.up);
    gl.uniform3fv(this.u.uFwd as WebGLUniformLocation, this.cam.fwd);
    gl.uniform1f(this.u.uBoost as WebGLUniformLocation, this.boost ? 1 : 0);
    gl.uniform1f(this.u.uAspect as WebGLUniformLocation, this.canvas.width / Math.max(1, this.canvas.height));
    gl.uniform3f(this.u.uBg as WebGLUniformLocation, this.bgRgb[0], this.bgRgb[1], this.bgRgb[2]);

    gl.bindVertexArray(this.vao);
    const wire = this.variant !== 0;
    gl.uniform1f(this.u.uWire as WebGLUniformLocation, wire ? 1 : 0);

    if (wire) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.disable(gl.DEPTH_TEST);
      if (this.variant === 1) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.rowIbo);
        gl.drawElements(gl.LINES, this.rowCount, gl.UNSIGNED_INT, 0);
      } else if (this.variant === 2) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.colIbo);
        gl.drawElements(gl.LINES, this.colCount, gl.UNSIGNED_INT, 0);
      } else {
        gl.drawArrays(gl.POINTS, 0, this.vertCount);
      }
      gl.disable(gl.BLEND);
    } else {
      gl.enable(gl.DEPTH_TEST);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triIbo);
      gl.drawElements(gl.TRIANGLES, this.triCount, gl.UNSIGNED_INT, 0);
      gl.disable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);

    this.drawOverlayFx(theme);
  }

  /**
   * Frequency ticks projected onto a mid-depth ground line, using the same
   * camera the vertex shader gets — plus the projector-mode transient flash.
   */
  private drawOverlayFx(theme: import("../ui/themes").Theme): void {
    const og = this.og;
    this.beginOverlay();

    if (this.flash > 0.02) {
      og.fillStyle = theme.accent;
      og.globalAlpha = this.flash * 0.13;
      og.fillRect(0, 0, this.width, this.height);
      og.globalAlpha = 1;
    }

    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const fovF = 1 / Math.tan(1.05 / 2);
    const { eye, right, up, fwd } = this.cam;

    const project = (wx: number, wy: number, wz: number): [number, number] | null => {
      const p = [wx - eye[0], wy - eye[1], wz - eye[2]];
      const vx = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
      const vy = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
      const vz = p[0] * fwd[0] + p[1] * fwd[1] + p[2] * fwd[2];
      if (vz <= 0.05) return null;
      const ndcX = (fovF / aspect) * (vx / vz);
      const ndcY = fovF * (vy / vz);
      return [(ndcX * 0.5 + 0.5) * this.width, (1 - (ndcY * 0.5 + 0.5)) * this.height];
    };

    // Ruler on a mid-depth ground line: far enough back that the whole
    // 40 Hz – 10 kHz span fits on screen despite the close front edge.
    const RULER_Z = -1.75;

    // baseline
    const first = project((this.shaper.xOf(RULER_FREQS[0]) * 2 - 1) * 2.6, 0, RULER_Z);
    const last = project(
      (this.shaper.xOf(RULER_FREQS[RULER_FREQS.length - 1]) * 2 - 1) * 2.6,
      0,
      RULER_Z
    );
    if (first && last) {
      og.strokeStyle = theme.text;
      og.globalAlpha = 0.12;
      og.beginPath();
      og.moveTo(first[0], first[1]);
      og.lineTo(last[0], last[1]);
      og.stroke();
    }

    og.font = "9px system-ui";
    og.textAlign = "center";
    for (const f of RULER_FREQS) {
      const fx = this.shaper.xOf(f);
      const wx = (fx * 2 - 1) * 2.6;
      const a = project(wx, 0, RULER_Z);
      if (!a) continue;
      if (a[0] < 10 || a[0] > this.width - 10) continue;
      og.strokeStyle = theme.text;
      og.globalAlpha = 0.3;
      og.beginPath();
      og.moveTo(a[0], a[1] - 4);
      og.lineTo(a[0], a[1] + 4);
      og.stroke();
      og.globalAlpha = 0.85;
      og.fillStyle = theme.text;
      og.shadowColor = "rgba(0,0,0,0.9)";
      og.shadowBlur = 4;
      og.fillText(fmtHz(f), a[0], Math.min(this.height - 4, a[1] + 15));
      og.shadowBlur = 0;
    }
    og.textAlign = "left";
    og.globalAlpha = 1;
  }
}
