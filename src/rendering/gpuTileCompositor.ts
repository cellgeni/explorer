import type { DisplayWindow } from '../codecs/jpeg2000'
import {
  isAxisAlignedPlacement,
  scaleFromZoom,
  type ImageFramePlacement,
} from '../data/coords'
import { registerMemoryReporter } from '../data/memoryTelemetry'
import {
  isTileRasterReleased,
  onTileRasterRelease,
  type TileBitmapRaster,
  type TileRaster,
  type TileSamplesRaster,
} from '../data/tileRaster'
import type { ReadyTile } from '../tiff/tileCache'
import type { OverviewViewState } from './deckLayerTypes'
import {
  tileSmoothingQuality,
  type CssViewportSize,
  type MorphologyChannelTileBatch,
} from './morphologyTiles'

// Windows, colours and adds image channels on the GPU (B1 of the 2026-12-02
// review). Tiles hold samples as decoded; each is uploaded once as a texture
// of its samples, a pass renders it through the channel's window into a
// texture of 8-bit values, and the channels are drawn additively with their
// colours.
// A new window renders that pass again for the tiles drawn; a new colour or
// opacity only draws again. Nothing is decoded again.
//
// One WebGL2 context, on an OffscreenCanvas, serves every image canvas (the
// main view, the minimap, panels, Cell Query pictures, screenshots): a page
// can show dozens of them, more than the contexts a browser allows. Each
// draws into the shared canvas, which is then copied onto the canvas's 2D
// context, so what reads those canvases (screenshots, tests) is unchanged.
//
// What is drawn matches the 2D canvas: a tile whose alpha follows its value v
// adds colour × v² with alpha v (an unpremultiplied tile drawn with
// 'lighter'), an opaque one colour × v, and channels add and clamp. The
// windowed texture holds v and v², so that filtering mixes v² as the 2D
// canvas mixed premultiplied colour; tiles not turned have their edges on
// whole CSS pixels, as there.

// Texture bytes kept for tiles not drawn in the latest frame; the least
// recently drawn go first. The tile caches hold the samples, so a texture
// dropped here is uploaded again when its tile is next drawn.
const TEXTURE_BUDGET_BYTES = 512 * 1024 * 1024
// The largest piece of a canvas drawn at once; a larger one is drawn in
// pieces.
const MAX_BAND_PIXELS = 4096

const QUAD_CORNERS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1])

const TILE_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 corner;
uniform mat3 tileToClip;
out vec2 uv;
void main() {
  uv = corner;
  gl_Position = vec4((tileToClip * vec3(corner, 1.0)).xy, 0.0, 1.0);
}`

const WINDOW_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 corner;
void main() {
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`

// One pixel of the stored samples through the window, as the 2D canvas's
// tiles were: v = (value - lo) / range, clamped, with NaN (a float image's
// masked pixels) 0; and v².
function windowFragmentShader(sampler: 'usampler2D' | 'sampler2D'): string {
  return `#version 300 es
precision highp float;
precision highp int;
precision highp ${sampler};
uniform ${sampler} samples;
uniform float lo;
uniform float range;
out vec4 windowed;
void main() {
  float stored = float(texelFetch(samples, ivec2(gl_FragCoord.xy), 0).r);
  float value = isnan(stored) ? 0.0 : clamp((stored - lo) / range, 0.0, 1.0);
  windowed = vec4(value, value * value, 0.0, 1.0);
}`
}

const MODE_INTENSITY_ALPHA = 0
const MODE_OPAQUE = 1
const MODE_RGBA = 2

const COMPOSITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform int mode;
uniform vec3 color;
uniform float opacity;
in vec2 uv;
out vec4 fragColor;
void main() {
  vec4 texel = texture(image, uv);
  vec4 premultiplied;
  if (mode == ${MODE_RGBA.toString()}) {
    premultiplied = vec4(texel.rgb * texel.a, texel.a);
  } else if (mode == ${MODE_INTENSITY_ALPHA.toString()}) {
    premultiplied = vec4(color * texel.g, texel.r);
  } else {
    premultiplied = vec4(color * texel.r, 1.0);
  }
  fragColor = premultiplied * opacity;
}`

interface TileTextures {
  readonly kind: TileRaster['kind']
  // The samples as stored; unset for an RGB tile.
  readonly samples: WebGLTexture | null
  readonly samplesFloat: boolean
  // The tile as drawn: the windowed samples, v and v² (RG8), or the RGB tile
  // (RGBA8).
  readonly image: WebGLTexture
  readonly width: number
  readonly height: number
  // The window `image` was rendered in.
  windowKey: string | undefined
  // Whether its mipmap levels hold `image` as it is, and whether they were
  // made at all (they stay allocated once they are).
  mipmapped: boolean
  mipLevels: boolean
  bytes: number
  lastDrawn: number
}

interface TileDraw {
  readonly raster: TileRaster
  readonly texture: WebGLTexture
  readonly mipmapped: boolean
  readonly mode: number
  readonly color: readonly [number, number, number]
  readonly opacity: number
  // Device pixels of the target from the tile's corner, (u, v) in 0..1:
  // x = m00 u + m01 v + m02, y = m10 u + m11 v + m12.
  readonly affine: readonly [number, number, number, number, number, number]
  readonly bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

interface Band {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface Programs {
  readonly composite: CompositeProgram
  readonly windowUint: WindowProgram
  readonly windowFloat: WindowProgram
  readonly quad: WebGLVertexArrayObject
  readonly buffer: WebGLBuffer
  readonly framebuffer: WebGLFramebuffer
  readonly linear: WebGLSampler
  readonly mipmap: WebGLSampler
}

interface CompositeProgram {
  readonly program: WebGLProgram
  readonly tileToClip: WebGLUniformLocation | null
  readonly image: WebGLUniformLocation | null
  readonly mode: WebGLUniformLocation | null
  readonly color: WebGLUniformLocation | null
  readonly opacity: WebGLUniformLocation | null
}

interface WindowProgram {
  readonly program: WebGLProgram
  readonly samples: WebGLUniformLocation | null
  readonly lo: WebGLUniformLocation | null
  readonly range: WebGLUniformLocation | null
}

export class GpuTileCompositor {
  private programs: Programs | null
  private lost = false
  private readonly textures = new Map<TileRaster, TileTextures>()
  private textureBytes = 0
  private frame = 0
  private readonly maxSize: number

  constructor(
    private readonly canvas: OffscreenCanvas,
    private readonly gl: WebGL2RenderingContext,
  ) {
    this.programs = createPrograms(gl)
    this.maxSize = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
      ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array),
    )
    canvas.addEventListener('webglcontextlost', (event) => {
      // Lets the context be restored; until then the 2D canvas draws.
      event.preventDefault()
      this.lost = true
      this.programs = null
      this.textures.clear()
      this.textureBytes = 0
    })
    canvas.addEventListener('webglcontextrestored', () => {
      this.programs = createPrograms(gl)
      this.lost = false
    })
    onTileRasterRelease((raster) => {
      this.deleteTextures(raster)
    })
  }

  get available(): boolean {
    return this.programs !== null && !this.lost
  }

  // Textures held, for the memory table.
  heldTextures(): { readonly entries: number; readonly bytes: number } {
    return { entries: this.textures.size, bytes: this.textureBytes }
  }

  // Draws the batches over what the context holds, as
  // addMorphologyTileChannels does. False when it cannot (the context is
  // lost, the context is turned, a tile is larger than a texture can be), so
  // the caller draws them on the 2D canvas.
  add(
    context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    batches: readonly MorphologyChannelTileBatch[],
    viewState: OverviewViewState,
    viewport: CssViewportSize,
  ): boolean {
    const programs = this.programs

    if (programs === null || this.lost || this.gl.isContextLost()) {
      return false
    }

    const transform = context.getTransform()

    if (
      transform.b !== 0 ||
      transform.c !== 0 ||
      !(transform.a > 0) ||
      !(transform.d > 0)
    ) {
      return false
    }

    const width = Math.round(viewport.width * transform.a)
    const height = Math.round(viewport.height * transform.d)

    if (width <= 0 || height <= 0) {
      return true
    }

    this.frame += 1
    const draws = this.prepare(programs, batches, viewState, viewport, {
      width,
      height,
    })

    if (draws === null) {
      return false
    }

    const area = drawnArea(draws, width, height)

    if (area !== null) {
      const originX = Math.round(transform.e)
      const originY = Math.round(transform.f)

      for (const band of bands(area, Math.min(this.maxSize, MAX_BAND_PIXELS))) {
        if (!this.render(programs, draws, band)) {
          continue
        }

        context.save()
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.globalAlpha = 1
        context.globalCompositeOperation = 'lighter'
        context.imageSmoothingEnabled = false

        try {
          context.drawImage(
            this.canvas,
            0,
            0,
            band.width,
            band.height,
            originX + band.x,
            originY + band.y,
            band.width,
            band.height,
          )
        } catch (error) {
          // A browser that cannot draw this canvas onto a 2D one: the 2D
          // canvas draws from now on.
          console.warn('Images are drawn on the 2D canvas.', error)
          this.programs = null
          return false
        } finally {
          context.restore()
        }
      }
    }

    // A tile released while it was drawn (its cache evicted it) keeps no
    // texture.
    for (const draw of draws) {
      if (isTileRasterReleased(draw.raster)) {
        this.deleteTextures(draw.raster)
      }
    }

    this.trim()
    return true
  }

  // The textures of each tile to draw, rendered through its window where
  // that changed, and where each lands on the target's device pixels. Null
  // when a tile cannot be drawn here.
  private prepare(
    programs: Programs,
    batches: readonly MorphologyChannelTileBatch[],
    viewState: OverviewViewState,
    viewport: CssViewportSize,
    target: { readonly width: number; readonly height: number },
  ): TileDraw[] | null {
    const draws: TileDraw[] = []
    const scaleX = target.width / viewport.width
    const scaleY = target.height / viewport.height
    const scale = scaleFromZoom(viewState.zoom)
    const offsetX = viewport.width / 2 - viewState.target[0] * scale
    const offsetY = viewport.height / 2 + viewState.target[1] * scale

    for (const batch of batches) {
      for (const tile of batch.tiles) {
        const { raster } = tile

        if (
          raster.kind === 'empty' ||
          (raster.kind === 'samples' && batch.window === undefined)
        ) {
          continue
        }

        const width = Math.min(tile.sourceWidth, raster.width)
        const height = Math.min(tile.sourceHeight, raster.height)

        if (width <= 0 || height <= 0) {
          continue
        }

        if (width > this.maxSize || height > this.maxSize) {
          return null
        }

        const affine = tileAffine(tile, batch.placement, {
          scale,
          offsetX,
          offsetY,
          scaleX,
          scaleY,
        })
        const bounds = affineBounds(affine)

        if (
          bounds.maxX <= 0 ||
          bounds.minX >= target.width ||
          bounds.maxY <= 0 ||
          bounds.minY >= target.height
        ) {
          continue
        }

        const textures = this.texturesFor(raster, width, height)

        if (textures === null) {
          return null
        }

        if (raster.kind === 'samples' && batch.window !== undefined) {
          this.renderWindow(programs, textures, batch.window)
        }

        const mipmapped =
          tileSmoothingQuality(
            tile,
            {
              width: Math.hypot(affine[0], affine[3]) / scaleX,
              height: Math.hypot(affine[1], affine[4]) / scaleY,
            },
            scaleX,
          ) === 'high'

        if (mipmapped && !textures.mipmapped) {
          this.gl.bindTexture(this.gl.TEXTURE_2D, textures.image)
          this.gl.generateMipmap(this.gl.TEXTURE_2D)
          textures.mipmapped = true

          if (!textures.mipLevels) {
            textures.mipLevels = true
            this.addBytes(
              textures,
              Math.ceil((textures.width * textures.height * texelBytes(textures)) / 3),
            )
          }
        }

        textures.lastDrawn = this.frame
        draws.push({
          raster,
          texture: textures.image,
          mipmapped,
          mode:
            raster.kind === 'bitmap'
              ? MODE_RGBA
              : batch.alphaFromIntensity
                ? MODE_INTENSITY_ALPHA
                : MODE_OPAQUE,
          color: batch.color,
          opacity: batch.opacity,
          affine,
          bounds,
        })
      }
    }

    return draws
  }

  // Draws the tiles that fall in a band of the target into the top-left of
  // the shared canvas. False when none do.
  private render(programs: Programs, draws: readonly TileDraw[], band: Band): boolean {
    const visible = draws.filter(
      (draw) =>
        draw.bounds.maxX > band.x &&
        draw.bounds.minX < band.x + band.width &&
        draw.bounds.maxY > band.y &&
        draw.bounds.minY < band.y + band.height,
    )

    if (visible.length === 0) {
      return false
    }

    const { gl } = this
    this.fitCanvas(band.width, band.height)
    // The canvas's top rows are the image's first: drawImage reads them.
    const bottom = this.canvas.height - band.height

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, bottom, band.width, band.height)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, bottom, band.width, band.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.useProgram(programs.composite.program)
    gl.bindVertexArray(programs.quad)
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1i(programs.composite.image, 0)

    for (const draw of visible) {
      const [m00, m01, m02, m10, m11, m12] = draw.affine
      const sx = 2 / band.width
      const sy = -2 / band.height

      gl.bindTexture(gl.TEXTURE_2D, draw.texture)
      gl.bindSampler(0, draw.mipmapped ? programs.mipmap : programs.linear)
      gl.uniformMatrix3fv(programs.composite.tileToClip, false, [
        m00 * sx,
        m10 * sy,
        0,
        m01 * sx,
        m11 * sy,
        0,
        (m02 - band.x) * sx - 1,
        (m12 - band.y) * sy + 1,
        1,
      ])
      gl.uniform1i(programs.composite.mode, draw.mode)
      gl.uniform3f(
        programs.composite.color,
        draw.color[0] / 255,
        draw.color[1] / 255,
        draw.color[2] / 255,
      )
      gl.uniform1f(programs.composite.opacity, draw.opacity)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }

    gl.bindSampler(0, null)
    gl.bindVertexArray(null)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
    return true
  }

  // The tile's textures, its samples or RGB pixels uploaded the first time
  // it is drawn. Null when they cannot be made.
  private texturesFor(
    raster: TileSamplesRaster | TileBitmapRaster,
    width: number,
    height: number,
  ): TileTextures | null {
    const known = this.textures.get(raster)

    if (known !== undefined) {
      return known
    }

    const { gl } = this
    const textures =
      raster.kind === 'samples'
        ? uploadSamples(gl, raster, width, height)
        : uploadBitmap(gl, raster, width, height)

    if (textures === null) {
      return null
    }

    this.textures.set(raster, textures)
    this.textureBytes += textures.bytes
    return textures
  }

  // Renders the samples through the window into the tile's windowed
  // texture, unless it already holds them in this window.
  private renderWindow(
    programs: Programs,
    textures: TileTextures,
    window: DisplayWindow,
  ): void {
    const range = Math.max(1e-12, window.hi - window.lo)
    const key = `${window.lo.toString()}:${range.toString()}`

    if (textures.windowKey === key) {
      return
    }

    const { gl } = this
    const program = textures.samplesFloat ? programs.windowFloat : programs.windowUint

    gl.bindFramebuffer(gl.FRAMEBUFFER, programs.framebuffer)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      textures.image,
      0,
    )

    gl.viewport(0, 0, textures.width, textures.height)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
    gl.useProgram(program.program)
    gl.bindVertexArray(programs.quad)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindSampler(0, null)
    gl.bindTexture(gl.TEXTURE_2D, textures.samples)
    gl.uniform1i(program.samples, 0)
    gl.uniform1f(program.lo, window.lo)
    gl.uniform1f(program.range, range)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    textures.windowKey = key
    textures.mipmapped = false
  }

  // Grows the shared canvas to hold a band; it does not shrink, so canvases
  // of different sizes do not resize it back and forth.
  private fitCanvas(width: number, height: number): void {
    if (this.canvas.width < width) this.canvas.width = width
    if (this.canvas.height < height) this.canvas.height = height
  }

  private addBytes(textures: TileTextures, bytes: number): void {
    textures.bytes += bytes
    this.textureBytes += bytes
  }

  private deleteTextures(raster: TileRaster): void {
    const textures = this.textures.get(raster)

    if (textures === undefined) {
      return
    }

    this.textures.delete(raster)
    this.textureBytes -= textures.bytes

    if (!this.lost) {
      this.gl.deleteTexture(textures.samples)
      this.gl.deleteTexture(textures.image)
    }
  }

  // Drops the least recently drawn textures past the budget; those of the
  // latest frame stay.
  private trim(): void {
    if (this.textureBytes <= TEXTURE_BUDGET_BYTES) {
      return
    }

    const oldest = [...this.textures]
      .filter(([, textures]) => textures.lastDrawn < this.frame)
      .sort(([, a], [, b]) => a.lastDrawn - b.lastDrawn)

    for (const [raster] of oldest) {
      if (this.textureBytes <= TEXTURE_BUDGET_BYTES) {
        return
      }

      this.deleteTextures(raster)
    }
  }
}

// Where a tile lands on the target, from its corner: the tile's frame
// rectangle through the loader's placement, the view, and the target's
// device pixels per CSS pixel. Worked out from the tile's own corner in
// double precision, so the numbers given to the GPU stay small however far
// the image lies from the origin. A tile that is not turned has its edges on
// whole CSS pixels, as the 2D canvas draws it.
export function tileAffine(
  tile: Pick<ReadyTile, 'bounds'>,
  placement: ImageFramePlacement | undefined,
  view: {
    readonly scale: number
    readonly offsetX: number
    readonly offsetY: number
    readonly scaleX: number
    readonly scaleY: number
  },
): [number, number, number, number, number, number] {
  const { a, b, c, d, e, f } = placement ?? { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }
  const { minX, minY } = tile.bounds
  const width = tile.bounds.maxX - minX
  const height = tile.bounds.maxY - minY
  const { scale, scaleX, scaleY } = view
  // In CSS pixels.
  const css: [number, number, number, number, number, number] = [
    scale * a * width,
    scale * b * height,
    scale * (a * minX + b * minY + c) + view.offsetX,
    scale * d * width,
    scale * e * height,
    scale * (d * minX + e * minY + f) + view.offsetY,
  ]
  const snapped =
    placement === undefined || isAxisAlignedPlacement(placement) ? snapToPixels(css) : css

  return [
    scaleX * snapped[0],
    scaleX * snapped[1],
    scaleX * snapped[2],
    scaleY * snapped[3],
    scaleY * snapped[4],
    scaleY * snapped[5],
  ]
}

// An axis-aligned tile stretched so its edges fall on whole pixels.
function snapToPixels(
  affine: readonly [number, number, number, number, number, number],
): [number, number, number, number, number, number] {
  const bounds = affineBounds(affine)
  const [m00, m01, m02, m10, m11, m12] = affine
  const snapX = snapAxis(bounds.minX, bounds.maxX)
  const snapY = snapAxis(bounds.minY, bounds.maxY)

  return [
    m00 * snapX.scale,
    m01 * snapX.scale,
    snapX.at(m02),
    m10 * snapY.scale,
    m11 * snapY.scale,
    snapY.at(m12),
  ]
}

function snapAxis(
  min: number,
  max: number,
): { readonly scale: number; readonly at: (value: number) => number } {
  const snappedMin = Math.round(min)
  const scale = max > min ? (Math.round(max) - snappedMin) / (max - min) : 1

  return { scale, at: (value) => snappedMin + (value - min) * scale }
}

function affineBounds(
  affine: readonly [number, number, number, number, number, number],
): TileDraw['bounds'] {
  const [m00, m01, m02, m10, m11, m12] = affine

  return {
    minX: m02 + Math.min(0, m00) + Math.min(0, m01),
    maxX: m02 + Math.max(0, m00) + Math.max(0, m01),
    minY: m12 + Math.min(0, m10) + Math.min(0, m11),
    maxY: m12 + Math.max(0, m10) + Math.max(0, m11),
  }
}

// The whole device pixels of the target that the tiles cover, or null for
// none: a screenshot adds one tile at a time, and copies only its pixels.
function drawnArea(
  draws: readonly TileDraw[],
  width: number,
  height: number,
): Band | null {
  if (draws.length === 0) {
    return null
  }

  const x = Math.max(0, Math.floor(Math.min(...draws.map((draw) => draw.bounds.minX))))
  const y = Math.max(0, Math.floor(Math.min(...draws.map((draw) => draw.bounds.minY))))
  const right = Math.min(
    width,
    Math.ceil(Math.max(...draws.map((draw) => draw.bounds.maxX))),
  )
  const bottom = Math.min(
    height,
    Math.ceil(Math.max(...draws.map((draw) => draw.bounds.maxY))),
  )

  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

// An area of the target in pieces no larger than the shared canvas may be,
// row by row.
export function bands(area: Band, maxSize: number): Band[] {
  const result: Band[] = []

  for (let y = 0; y < area.height; y += maxSize) {
    for (let x = 0; x < area.width; x += maxSize) {
      result.push({
        x: area.x + x,
        y: area.y + y,
        width: Math.min(maxSize, area.width - x),
        height: Math.min(maxSize, area.height - y),
      })
    }
  }

  return result
}

function texelBytes(textures: TileTextures): number {
  return textures.kind === 'bitmap' ? 4 : 2
}

function uploadSamples(
  gl: WebGL2RenderingContext,
  raster: TileSamplesRaster,
  width: number,
  height: number,
): TileTextures | null {
  const { samples } = raster
  const [internalFormat, format, type] =
    samples instanceof Uint8Array
      ? [gl.R8UI, gl.RED_INTEGER, gl.UNSIGNED_BYTE]
      : samples instanceof Uint16Array
        ? [gl.R16UI, gl.RED_INTEGER, gl.UNSIGNED_SHORT]
        : [gl.R32F, gl.RED, gl.FLOAT]
  const stored = gl.createTexture()
  const image = gl.createTexture()

  gl.bindTexture(gl.TEXTURE_2D, stored)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height)
  // Rows of the raster's width; a tile at the image's edge is cut to its
  // source size.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, raster.width)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, type, samples)
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)

  gl.bindTexture(gl.TEXTURE_2D, image)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, width, height, 0, gl.RG, gl.UNSIGNED_BYTE, null)
  gl.bindTexture(gl.TEXTURE_2D, null)

  return {
    kind: 'samples',
    samples: stored,
    samplesFloat: samples instanceof Float32Array,
    image,
    width,
    height,
    windowKey: undefined,
    mipmapped: false,
    mipLevels: false,
    bytes: width * height * (samples.BYTES_PER_ELEMENT + 2),
    lastDrawn: 0,
  }
}

function uploadBitmap(
  gl: WebGL2RenderingContext,
  raster: TileBitmapRaster,
  width: number,
  height: number,
): TileTextures | null {
  const image = gl.createTexture()

  gl.bindTexture(gl.TEXTURE_2D, image)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    raster.bitmap,
  )
  gl.bindTexture(gl.TEXTURE_2D, null)

  return {
    kind: 'bitmap',
    samples: null,
    samplesFloat: false,
    image,
    width,
    height,
    windowKey: undefined,
    mipmapped: false,
    mipLevels: false,
    bytes: width * height * 4,
    lastDrawn: 0,
  }
}

function createPrograms(gl: WebGL2RenderingContext): Programs | null {
  const composite = linkProgram(gl, TILE_VERTEX_SHADER, COMPOSITE_FRAGMENT_SHADER)
  const windowUint = linkProgram(
    gl,
    WINDOW_VERTEX_SHADER,
    windowFragmentShader('usampler2D'),
  )
  const windowFloat = linkProgram(
    gl,
    WINDOW_VERTEX_SHADER,
    windowFragmentShader('sampler2D'),
  )
  const quad = gl.createVertexArray()
  const buffer = gl.createBuffer()
  const framebuffer = gl.createFramebuffer()
  const linear = gl.createSampler()
  const mipmap = gl.createSampler()

  if (
    composite === null ||
    windowUint === null ||
    windowFloat === null ||
    !windowTexturesRender(gl, framebuffer)
  ) {
    return null
  }

  gl.bindVertexArray(quad)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, QUAD_CORNERS, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.bindVertexArray(null)

  // As the 2D canvas filters: 'low' is bilinear, and 'high', used where a
  // tile shrinks more than 2x, is bilinear on the nearest mipmap level
  // (checked against Chrome's drawImage, 2026-12-02).
  for (const [sampler, minFilter] of [
    [linear, gl.LINEAR],
    [mipmap, gl.LINEAR_MIPMAP_NEAREST],
  ] as const) {
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, minFilter)
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  return {
    composite: {
      program: composite,
      tileToClip: gl.getUniformLocation(composite, 'tileToClip'),
      image: gl.getUniformLocation(composite, 'image'),
      mode: gl.getUniformLocation(composite, 'mode'),
      color: gl.getUniformLocation(composite, 'color'),
      opacity: gl.getUniformLocation(composite, 'opacity'),
    },
    windowUint: windowProgram(gl, windowUint),
    windowFloat: windowProgram(gl, windowFloat),
    quad,
    buffer,
    framebuffer,
    linear,
    mipmap,
  }
}

// Whether the window pass can render into an RG8 texture, as WebGL2 says it
// can. Asked once: the answer is a round trip to the GPU process, which took
// 7–100 ms a tile while a pan kept the GPU busy.
function windowTexturesRender(
  gl: WebGL2RenderingContext,
  framebuffer: WebGLFramebuffer,
): boolean {
  const texture = gl.createTexture()

  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, 1, 1, 0, gl.RG, gl.UNSIGNED_BYTE, null)
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindTexture(gl.TEXTURE_2D, null)
  gl.deleteTexture(texture)
  return complete
}

function windowProgram(gl: WebGL2RenderingContext, program: WebGLProgram): WindowProgram {
  return {
    program,
    samples: gl.getUniformLocation(program, 'samples'),
    lo: gl.getUniformLocation(program, 'lo'),
    range: gl.getUniformLocation(program, 'range'),
  }
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram | null {
  const program = gl.createProgram()
  const shaders = [
    compileShader(gl, gl.VERTEX_SHADER, vertexSource),
    compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource),
  ]

  for (const shader of shaders) {
    if (shader !== null) gl.attachShader(program, shader)
  }

  gl.linkProgram(program)

  for (const shader of shaders) {
    if (shader !== null) gl.deleteShader(shader)
  }

  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    console.warn(
      'The image compositor did not link; images are drawn on the 2D canvas.',
      gl.getProgramInfoLog(program),
    )
    gl.deleteProgram(program)
    return null
  }

  return program
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: GLenum,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type)

  if (shader === null) {
    return null
  }

  gl.shaderSource(shader, source)
  gl.compileShader(shader)

  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    console.warn(
      'An image compositor shader did not compile.',
      gl.getShaderInfoLog(shader),
    )
  }

  return shader
}

let shared: GpuTileCompositor | null | undefined

registerMemoryReporter('Image tile textures', () => {
  const held = shared?.heldTextures() ?? { entries: 0, bytes: 0 }
  return { entries: held.entries, workers: 0, bytes: held.bytes }
})

// The page's compositor, made the first time an image is drawn; null where
// WebGL2 on an OffscreenCanvas is unavailable (tests, older browsers) or the
// context is lost, and the 2D canvas draws instead.
export function gpuTileCompositor(): GpuTileCompositor | null {
  if (shared === undefined) {
    shared = createGpuTileCompositor()
  }

  return shared?.available === true ? shared : null
}

function createGpuTileCompositor(): GpuTileCompositor | null {
  if (
    typeof OffscreenCanvas === 'undefined' ||
    typeof WebGL2RenderingContext === 'undefined'
  ) {
    return null
  }

  try {
    const canvas = new OffscreenCanvas(1, 1)
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      stencil: false,
    })

    if (!(gl instanceof WebGL2RenderingContext)) {
      return null
    }

    const compositor = new GpuTileCompositor(canvas, gl)
    return compositor.available ? compositor : null
  } catch {
    return null
  }
}
