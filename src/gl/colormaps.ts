// Colormap LUTs (256 × RGB) for spectrogram / vision shaders, plus CSS
// gradient stops for 2D modules. Polynomial fits for inferno/viridis/magma
// (Ana Vidovic / matplotlib approximations), custom neon maps for the rest.

export type ColormapName = "inferno" | "viridis" | "magma" | "neon" | "ice" | "acid";

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

type RGB = [number, number, number];

function lerpStops(stops: [number, RGB][], t: number): RGB {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const f = (t - t0) / (t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

const STOPS: Record<ColormapName, [number, RGB][]> = {
  inferno: [
    [0, [0, 0, 4]],
    [0.2, [40, 11, 84]],
    [0.4, [101, 21, 110]],
    [0.6, [187, 55, 84]],
    [0.8, [249, 142, 8]],
    [1, [252, 255, 164]],
  ],
  viridis: [
    [0, [68, 1, 84]],
    [0.25, [59, 82, 139]],
    [0.5, [33, 145, 140]],
    [0.75, [94, 201, 98]],
    [1, [253, 231, 37]],
  ],
  magma: [
    [0, [0, 0, 4]],
    [0.25, [59, 15, 112]],
    [0.5, [140, 41, 129]],
    [0.75, [222, 73, 104]],
    [1, [252, 253, 191]],
  ],
  neon: [
    [0, [4, 2, 14]],
    [0.25, [28, 8, 84]],
    [0.5, [128, 20, 190]],
    [0.72, [255, 46, 170]],
    [0.9, [255, 160, 90]],
    [1, [255, 250, 220]],
  ],
  ice: [
    [0, [2, 6, 16]],
    [0.3, [10, 44, 95]],
    [0.55, [20, 110, 175]],
    [0.78, [80, 200, 235]],
    [1, [235, 255, 255]],
  ],
  acid: [
    [0, [2, 10, 4]],
    [0.3, [8, 60, 22]],
    [0.55, [20, 140, 40]],
    [0.78, [130, 235, 60]],
    [1, [245, 255, 200]],
  ],
};

export function colormapLUT(name: ColormapName): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = lerpStops(STOPS[name], i / 255);
    lut[i * 3] = clamp01(r / 255) * 255;
    lut[i * 3 + 1] = clamp01(g / 255) * 255;
    lut[i * 3 + 2] = clamp01(b / 255) * 255;
  }
  return lut;
}

export function colormapCss(name: ColormapName, t: number): string {
  const [r, g, b] = lerpStops(STOPS[name], clamp01(t));
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

export function lutTexture(gl: WebGL2RenderingContext, name: ColormapName): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, colormapLUT(name));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}
