/**
 * Draws treated pictures with WebGL (#615), from a `Drawing` alone. The page
 * runs it on the preview's own canvas; the export sends its source text to a
 * browser of its own (`render/treated.ts`), so both run this very
 * function. It therefore uses nothing from outside itself: no imports but
 * types, no module constants.
 */
import type { Drawing, LayerPass } from "./drawing";

export interface EngineShaders {
  vertex: string;
  layer: string;
  mix: string;
}

/** A picture as it comes: its pixels, and the part of it that fills the frame, in shares of it from its top left. */
export interface EngineSource {
  pixels: Uint8Array | TexImageSource;
  width: number;
  height: number;
  window: readonly [number, number, number, number];
}

export interface PictureEngine {
  /** Draws a frame. A source that is null is black. */
  draw(drawing: Drawing, sources: readonly [EngineSource | null, EngineSource | null], onScreen: boolean): void;
  /** Reads what was drawn, from the top left, four bytes a pixel. */
  read(into: Uint8Array): void;
  readonly renderer: string;
}

export function pictureEngine(canvas: HTMLCanvasElement | OffscreenCanvas, shaders: EngineShaders, width: number, height: number): PictureEngine | null {
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: "high-performance" }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const program = (fragment: string) => {
    const p = gl.createProgram()!;
    for (const [type, text] of [[gl.VERTEX_SHADER, shaders.vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error("a picture shader does not compile: " + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    // Unnoticed, every frame it draws would be black.
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error("a picture shader does not link: " + gl.getProgramInfoLog(p));
    const places = new Map<string, WebGLUniformLocation | null>();
    return { p, at: (name: string) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(p, name)); return places.get(name)!; } };
  };
  const layer = program(shaders.layer);
  const mix = program(shaders.mix);
  gl.bindVertexArray(gl.createVertexArray());
  const texture = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    return t;
  };
  const target = () => {
    const t = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const f = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f };
  };
  const inputs = [texture(), texture()];
  const steps = [[target(), target()], [target(), target()]];
  const result = target();
  const black = texture();
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);

  // Read through a buffer: from a texture directly it takes some fifteen times as long.
  const held = gl.createBuffer();
  const paint = (f: WebGLFramebuffer | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const pass = (t: WebGLTexture, w: readonly number[], s: LayerPass, f: WebGLFramebuffer | null) => {
    gl.useProgram(layer.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(layer.at("tex"), 0);
    gl.uniform2f(layer.at("size"), width, height);
    gl.uniform1f(layer.at("flip"), f ? 0 : 1);
    gl.uniform4f(layer.at("win"), w[0], w[1], w[2], w[3]);
    gl.uniform1fv(layer.at("c"), s.c);
    gl.uniform1fv(layer.at("to"), s.to);
    gl.uniform1i(layer.at("edge"), s.edge);
    gl.uniform1i(layer.at("box"), s.box);
    gl.uniform2f(layer.at("point"), s.point[0], s.point[1]);
    gl.uniform3fv(layer.at("tintDark"), s.dark);
    gl.uniform3fv(layer.at("tintLight"), s.light);
    gl.uniform3fv(layer.at("ringColor"), s.ring);
    gl.uniform1i(layer.at("seed"), s.seed);
    gl.uniform1i(layer.at("tick"), s.tick);
    paint(f);
  };
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    draw(drawing, sources, onScreen) {
      const end = onScreen ? null : result.f;
      const drawn = drawing.layers.map((l, i) => {
        const source = sources[i];
        if (!l || !source) return null;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, inputs[i]);
        if (source.pixels instanceof Uint8Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.pixels);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source.pixels);
        let t = inputs[i];
        l.passes.forEach((s, k) => {
          const last = !drawing.mix && k === l.passes.length - 1;
          pass(t, k === 0 ? source.window : [0, 0, 1, 1], s, last ? end : steps[i][k % 2].f);
          t = steps[i][k % 2].t;
        });
        return t;
      });
      const m = drawing.mix;
      if (!m) return;
      gl.useProgram(mix.p);
      [drawn[0] ?? black, drawn[1] ?? black].forEach((t, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.generateMipmap(gl.TEXTURE_2D);
      });
      gl.uniform1i(mix.at("from"), 0);
      gl.uniform1i(mix.at("into"), 1);
      gl.uniform2f(mix.at("size"), width, height);
      gl.uniform1f(mix.at("flip"), end ? 0 : 1);
      gl.uniform1fv(mix.at("c"), m.c);
      gl.uniform1i(mix.at("shape"), m.shape);
      gl.uniform1f(mix.at("angle"), m.angle);
      gl.uniform1f(mix.at("count"), m.count);
      gl.uniform1f(mix.at("feather"), m.feather);
      gl.uniform3fv(mix.at("light"), m.light);
      gl.uniform2f(mix.at("point"), m.point[0], m.point[1]);
      gl.uniform1i(mix.at("seed"), m.seed);
      gl.uniform1i(mix.at("tick"), 0);
      paint(end);
    },
    read(into) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, result.f);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, held);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, into.length, gl.STREAM_READ);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, into);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (gl.isContextLost()) throw new Error("the graphics context was lost");
    },
  };
}
