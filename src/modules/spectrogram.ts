import { ModuleGL, type RenderCtx } from "./base";
import { SpectrumShaper } from "../audio/spectrum-dsp";
import { compile, QUAD_VS, quadVAO } from "../gl/context";
import { lutTexture } from "../gl/colormaps";
import type { ColormapName } from "../gl/colormaps";
import { MAJOR_FREQS, MINOR_FREQS, fmtHz, hzAtX, noteName, xOfHz } from "../ui/hz";

const POINTS = 512; // log-frequency bins (texture height)
const HISTORY = 1024; // time columns (texture width, ring)

const FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 frag;
uniform sampler2D uSpec; // r = normalized level, ring along x
uniform sampler2D uLut;
uniform float uHead;     // write head column (0..1)
uniform float uMode;     // 0 flow, 1 crisp, 2 vertical
uniform vec2 uTexel;
uniform float uSpan;     // visible fraction of history (zoom while frozen)
uniform float uOff;      // window start within history

vec3 lut(float v) { return texture(uLut, vec2(clamp(v, 0.0, 1.0), 0.5)).rgb; }

float level(vec2 uv) {
  float t = uOff + uv.x * uSpan; // uv.x: 0 = oldest, 1 = newest
  float x = fract(uHead + t);
  return texture(uSpec, vec2(x, uv.y)).r;
}

void main() {
  vec2 uv = vUv;
  if (uMode > 1.5) uv = vec2(uv.y, uv.x); // vertical: freq → x (low left), time ↑

  float v = level(uv);

  if (uMode < 0.5) {
    // "flow": loudness controls blur + saturation (VISION-style fluidity)
    float soft = 0.0;
    float wsum = 0.0;
    for (int i = -3; i <= 3; i++) {
      for (int j = -1; j <= 1; j++) {
        float wgt = 1.0 / (1.0 + float(i*i) * 0.6 + float(j*j) * 1.2);
        soft += level(uv + vec2(float(i) * uTexel.x * 2.0, float(j) * uTexel.y * 1.5)) * wgt;
        wsum += wgt;
      }
    }
    soft /= wsum;
    float lv = mix(soft, v, 0.55);
    lv = pow(lv, 1.25);
    vec3 c = lut(lv);
    // saturation follows loudness
    float g = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(g), c, 0.55 + lv * 0.6);
    c += c * lv * 0.35; // bloom lift
    frag = vec4(c, 1.0);
  } else {
    float lv = pow(v, 1.35);
    frag = vec4(lut(lv), 1.0);
  }
}`;

export class SpectrogramModule extends ModuleGL {
  readonly title = "spectrogram";
  readonly variants = ["flow", "crisp", "vertical"];
  private shaper = new SpectrumShaper({
    points: POINTS,
    attack: 0.9,
    release: 0.55,
    tiltDbPerOct: 3.0,
  });
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private specTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private lutName: ColormapName | null = null;
  private head = 0;
  private colWait = 0;
  private column = new Uint8Array(POINTS);
  private uHead: WebGLUniformLocation;
  private uMode: WebGLUniformLocation;
  private uTexel: WebGLUniformLocation;
  private uSpan: WebGLUniformLocation;
  private uOff: WebGLUniformLocation;
  private span = 1; // zoom window while frozen
  private off = 0;
  private wasFrozen = false;
  private frozenRef = false;
  private dragX: number | null = null;

  constructor() {
    super();
    const gl = this.gl;
    this.prog = compile(gl, QUAD_VS, FS);
    this.vao = quadVAO(gl);

    this.specTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, HISTORY, POINTS, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.lutTex = gl.createTexture()!; // placeholder, replaced on first render
    gl.useProgram(this.prog);
    this.uHead = gl.getUniformLocation(this.prog, "uHead")!;
    this.uMode = gl.getUniformLocation(this.prog, "uMode")!;
    this.uTexel = gl.getUniformLocation(this.prog, "uTexel")!;
    this.uSpan = gl.getUniformLocation(this.prog, "uSpan")!;
    this.uOff = gl.getUniformLocation(this.prog, "uOff")!;
    gl.uniform1i(gl.getUniformLocation(this.prog, "uSpec"), 0);
    gl.uniform1i(gl.getUniformLocation(this.prog, "uLut"), 1);

    // zoom & pan into the frozen image (scroll = zoom at cursor, drag = pan)
    this.el.addEventListener(
      "wheel",
      (e) => {
        if (!this.frozenRef || this.variant === 2) return;
        e.preventDefault();
        const t = Math.max(0, Math.min(1, this.mouse.x / Math.max(1, this.width)));
        const prev = this.span;
        this.span = Math.max(0.04, Math.min(1, this.span * (e.deltaY > 0 ? 1.18 : 1 / 1.18)));
        this.off = Math.max(0, Math.min(1 - this.span, this.off + t * (prev - this.span)));
      },
      { passive: false }
    );
    this.el.addEventListener("pointerdown", (e) => {
      if (this.frozenRef) {
        this.dragX = e.clientX;
        this.el.setPointerCapture(e.pointerId);
      }
    });
    this.el.addEventListener("pointermove", (e) => {
      if (this.dragX !== null && this.frozenRef) {
        const dx = e.clientX - this.dragX;
        this.dragX = e.clientX;
        this.off = Math.max(
          0,
          Math.min(1 - this.span, this.off - (dx / Math.max(1, this.width)) * this.span)
        );
      }
    });
    this.el.addEventListener("pointerup", () => (this.dragX = null));
    this.finalize();
  }

  render({ engine, theme, dt }: RenderCtx): void {
    const gl = this.gl;
    this.frozenRef = engine.frozen;
    if (engine.frozen && !this.wasFrozen) {
      this.span = 1;
      this.off = 0;
    }
    this.wasFrozen = engine.frozen;
    if (!engine.frozen) {
      this.shaper.update(engine.binsDb, engine.binHz, dt);
      this.span = 1;
      this.off = 0;
    }

    if (this.lutName !== theme.colormap) {
      gl.deleteTexture(this.lutTex);
      this.lutTex = lutTexture(gl, theme.colormap);
      this.lutName = theme.colormap;
    }

    // advance the ring at a fixed column rate
    const colsPerSec = 140;
    if (!engine.frozen) this.colWait += dt * colsPerSec;
    let cols = Math.min(8, Math.floor(this.colWait));
    this.colWait -= cols;
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    while (cols-- > 0) {
      for (let i = 0; i < POINTS; i++) {
        this.column[i] = Math.max(0, Math.min(255, this.shaper.values[i] * 255));
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        this.head,
        0,
        1,
        POINTS,
        gl.RED,
        gl.UNSIGNED_BYTE,
        this.column
      );
      this.head = (this.head + 1) % HISTORY;
    }

    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1f(this.uHead, this.head / HISTORY);
    gl.uniform1f(this.uMode, this.variant);
    gl.uniform2f(this.uTexel, 1 / HISTORY, 1 / POINTS);
    gl.uniform1f(this.uSpan, this.span);
    gl.uniform1f(this.uOff, this.off);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    this.drawAxis(theme);
  }

  /** Frequency ruler + hover readout on the 2D overlay. */
  private drawAxis(theme: import("../ui/themes").Theme): void {
    const og = this.og;
    const w = this.width;
    const h = this.height;
    const vertical = this.variant === 2; // freq → horizontal axis
    this.beginOverlay();
    this.drawZoomBadge(theme);

    og.font = "9px system-ui";
    og.lineWidth = 1;
    if (!vertical) {
      // freq on the y axis (low at bottom); labels hug the right edge
      og.textAlign = "right";
      for (const f of MAJOR_FREQS) {
        const y = (1 - xOfHz(f)) * h;
        if (y < 8 || y > h - 4) continue;
        og.strokeStyle = theme.text;
        og.globalAlpha = 0.14;
        og.beginPath();
        og.moveTo(w - 26, y);
        og.lineTo(w - 20, y);
        og.stroke();
        og.globalAlpha = 0.65;
        og.fillStyle = theme.text;
        og.fillText(fmtHz(f), w - 5, y + 3);
      }
      og.globalAlpha = 0.28;
      for (const f of MINOR_FREQS) {
        const y = (1 - xOfHz(f)) * h;
        if (y < 8 || y > h - 4) continue;
        og.strokeStyle = theme.text;
        og.beginPath();
        og.moveTo(w - 24, y);
        og.lineTo(w - 20, y);
        og.stroke();
      }
      og.globalAlpha = 1;
      og.textAlign = "left";

      if (this.mouse.inside) {
        const t = 1 - Math.max(0, Math.min(1, this.mouse.y / h));
        const f = hzAtX(t);
        og.strokeStyle = theme.text;
        og.globalAlpha = 0.3;
        og.beginPath();
        og.moveTo(0, this.mouse.y);
        og.lineTo(w, this.mouse.y);
        og.stroke();
        og.globalAlpha = 1;
        this.hoverChip(og, `${f < 100 ? f.toFixed(1) : Math.round(f)} Hz · ${noteName(f)}`, theme);
      }
    } else {
      // freq on the x axis (low at left), labels along the bottom
      og.textAlign = "center";
      for (const f of MAJOR_FREQS) {
        const x = xOfHz(f) * w;
        og.strokeStyle = theme.text;
        og.globalAlpha = 0.14;
        og.beginPath();
        og.moveTo(x, h - 18);
        og.lineTo(x, h - 12);
        og.stroke();
        og.globalAlpha = 0.65;
        og.fillStyle = theme.text;
        og.fillText(fmtHz(f), Math.min(w - 12, Math.max(12, x)), h - 3);
      }
      og.globalAlpha = 1;
      og.textAlign = "left";

      if (this.mouse.inside) {
        const t = Math.max(0, Math.min(1, this.mouse.x / w));
        const f = hzAtX(t);
        og.strokeStyle = theme.text;
        og.globalAlpha = 0.3;
        og.beginPath();
        og.moveTo(this.mouse.x, 0);
        og.lineTo(this.mouse.x, h);
        og.stroke();
        og.globalAlpha = 1;
        this.hoverChip(og, `${f < 100 ? f.toFixed(1) : Math.round(f)} Hz · ${noteName(f)}`, theme);
      }
    }
  }

  private drawZoomBadge(theme: import("../ui/themes").Theme): void {
    if (!this.frozenRef || this.span >= 1) return;
    const og = this.og;
    og.font = "600 10px system-ui";
    og.fillStyle = "rgba(0,0,0,0.6)";
    og.beginPath();
    og.roundRect(8, 26, 46, 18, 4);
    og.fill();
    og.fillStyle = theme.text;
    og.fillText(`× ${(1 / this.span).toFixed(1)}`, 14, 39);
  }

  private hoverChip(
    og: CanvasRenderingContext2D,
    label: string,
    theme: import("../ui/themes").Theme
  ): void {
    og.font = "600 11px system-ui";
    const tw = og.measureText(label).width + 14;
    const bx = Math.min(this.width - tw - 4, Math.max(4, this.mouse.x + 10));
    const by = Math.max(6, Math.min(this.height - 30, this.mouse.y - 26));
    og.fillStyle = "rgba(0,0,0,0.72)";
    og.beginPath();
    og.roundRect(bx, by, tw, 20, 5);
    og.fill();
    og.fillStyle = theme.text;
    og.fillText(label, bx + 7, by + 14);
  }
}
