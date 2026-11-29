import { LayerExtension, LayerManager } from '@deck.gl/core'
import type { GetPickingInfoParams, PickingInfo } from '@deck.gl/core'
import { Buffer } from '@luma.gl/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GridBinLayer } from './gridBinLayer'

// jsdom has no WebGL, so luma's Model is swapped for a recorder. The layer's
// lifecycle, attribute uploads and draw calls still run through deck's own
// LayerManager and AttributeManager.
const fake = vi.hoisted(() => {
  const models: FakeModel[] = []
  const state = { modelFailures: 0 }

  class FakeModel {
    readonly isInstanced = true
    readonly boundAttributes: string[] = []
    readonly constantAttributes: Record<string, unknown> = {}
    readonly uniforms: Record<string, unknown>[] = []
    readonly draws: unknown[] = []
    destroyed = false
    readonly shaderInputs = {
      setProps: (props: Record<string, unknown>) => this.uniforms.push(props),
    }

    constructor(
      readonly device: unknown,
      readonly props: Record<string, unknown>,
    ) {
      if (state.modelFailures > 0) {
        state.modelFailures -= 1
        throw new Error('The device cannot build this pipeline.')
      }

      models.push(this)
    }

    setInstanceCount(): void {}

    setBufferLayout(): void {}

    setAttributes(buffers: Record<string, unknown>): void {
      this.boundAttributes.push(...Object.keys(buffers))
    }

    setConstantAttributes(constants: Record<string, unknown>): void {
      Object.assign(this.constantAttributes, constants)
    }

    draw(renderPass: unknown): boolean {
      this.draws.push(renderPass)
      return true
    }

    destroy(): void {
      this.destroyed = true
    }
  }

  return { FakeModel, models, state }
})

vi.mock('@luma.gl/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@luma.gl/engine')>()),
  Model: fake.FakeModel,
}))

interface Bin {
  readonly id: string
  readonly center: readonly [number, number]
}

type BinLayerProps = Partial<ConstructorParameters<typeof GridBinLayer<Bin>>[0]>

const bins: readonly Bin[] = [
  { id: 'a', center: [1, 2] },
  { id: 'b', center: [3, 4] },
]

class TintExtension extends LayerExtension {
  static override componentName = 'TintExtension'

  override getShaders() {
    return { inject: { 'fs:DECKGL_FILTER_COLOR': 'color.rgb *= 0.5;' } }
  }
}

function pick(layer: GridBinLayer<{ readonly id: string }>, index: number): PickingInfo {
  return layer.getPickingInfo({
    info: { index, object: null } as unknown as PickingInfo,
    mode: 'hover',
    sourceLayer: layer,
  } as GetPickingInfoParams)
}

// A LayerManager on a device that only records the buffers it is given.
function createHarness() {
  const uploads = new Map<string, ArrayLike<number>>()
  const errors: Error[] = []
  const renderPass = { id: 'render-pass' }
  const device = {
    type: 'webgl',
    info: { shadingLanguage: 'glsl' },
    // deck binds a luma Buffer to the model as a buffer, anything else as a constant.
    createBuffer: (props: { readonly id: string }) =>
      Object.assign(Object.create(Buffer.prototype) as Buffer, {
        id: props.id,
        props,
        byteLength: 0,
        write: (value: ArrayLike<number>) => uploads.set(props.id, value),
        destroy: () => undefined,
      }),
  }
  const manager = new LayerManager(device as never, {})
  manager.setProps({ onError: (error: Error) => errors.push(error) })
  manager.context.renderPass = renderPass as never

  return {
    errors,
    renderPass,
    // The first `length` values most recently written to the buffer of one instance
    // attribute; deck allocates a spare bin after the last.
    uploaded: (attribute: string, length: number) =>
      Array.from(uploads.get(attribute) ?? []).slice(0, length),
    show(layer: GridBinLayer<Bin>) {
      manager.setLayers([layer])
      return layer
    },
  }
}

function binLayer(props: BinLayerProps = {}) {
  return new GridBinLayer<Bin>({
    id: 'bins',
    data: bins,
    getCenter: (bin) => bin.center,
    ...props,
  })
}

function onlyModel() {
  const [model] = fake.models

  if (model === undefined || fake.models.length !== 1) {
    throw new Error(`Expected one model, got ${fake.models.length}.`)
  }

  return model
}

function bufferLayoutAttributes(model: {
  readonly props: Record<string, unknown>
}): string[] {
  const layouts = model.props['bufferLayout'] as readonly {
    readonly attributes: readonly { readonly attribute: string }[]
  }[]

  return layouts.flatMap((layout) => layout.attributes.map(({ attribute }) => attribute))
}

describe('GridBinLayer', () => {
  beforeEach(() => {
    fake.models.length = 0
    fake.state.modelFailures = 0
  })

  it('builds the picked bin from packed data', () => {
    const layer = new GridBinLayer<{ readonly id: string }>({
      id: 'bins',
      data: { length: 2, attributes: {} } as unknown as { readonly id: string }[],
      pickObject: (index) => ({ id: `bin-${index}` }),
    })

    expect(pick(layer, 1).object).toEqual({ id: 'bin-1' })
    // Nothing under the pointer.
    expect(pick(layer, -1).object).toBeNull()
  })

  it('picks from array data without pickObject', () => {
    const layer = new GridBinLayer<{ readonly id: string }>({
      id: 'bins',
      data: [{ id: 'a' }, { id: 'b' }],
    })

    expect(pick(layer, 1).object).toEqual({ id: 'b' })
  })

  describe('model', () => {
    it('draws every bin as one instance of a triangle-strip unit quad', () => {
      createHarness().show(binLayer())

      const model = onlyModel()
      const geometry = model.props['geometry'] as {
        readonly topology: string
        readonly attributes: {
          readonly positions: { readonly size: number; readonly value: ArrayLike<number> }
        }
      }

      expect(model.props['id']).toBe('bins')
      expect(model.props['isInstanced']).toBe(true)
      expect(geometry.topology).toBe('triangle-strip')
      expect(geometry.attributes.positions.size).toBe(3)
      // Centred on the origin: bins are placed by their centre and edge vectors.
      expect(Array.from(geometry.attributes.positions.value)).toEqual([
        -0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0,
      ])
    })

    it('builds the model from the layer shaders and the shader modules they need', () => {
      createHarness().show(binLayer())

      const model = onlyModel()
      const modules = (
        model.props['modules'] as readonly { readonly name: string }[]
      ).map(({ name }) => name)

      expect(modules).toEqual(
        expect.arrayContaining(['project32', 'picking', 'color', 'gridBin']),
      )
      // deck's default layer uniforms come in through the context.
      expect(modules).toContain('layer')
      expect(model.props['vs']).toContain('grid-bin-layer-vertex-shader')
      expect(model.props['fs']).toContain('grid-bin-layer-fragment-shader')
    })

    it('binds every instance attribute the vertex shader reads', () => {
      createHarness().show(binLayer())

      const model = onlyModel()
      const declared = [
        ...String(model.props['vs']).matchAll(/^in\s+\w+\s+(instance\w+);/gm),
      ].map((match) => match[1])

      // Including the low parts of the double-precision centres.
      expect(declared).toContain('instanceCenters64Low')
      expect(bufferLayoutAttributes(model).sort()).toEqual([...declared].sort())
    })

    it('adds the shaders of an extension to the model', () => {
      createHarness().show(binLayer({ extensions: [new TintExtension()] }))

      expect(onlyModel().props['inject']).toEqual({
        'fs:DECKGL_FILTER_COLOR': 'color.rgb *= 0.5;',
      })
    })

    it('keeps the model as props and data change', () => {
      const harness = createHarness()
      harness.show(binLayer())
      const next = harness.show(
        binLayer({ data: [{ id: 'c', center: [5, 6] }], lineWidthPixels: 3 }),
      )

      const model = onlyModel()
      expect(model.destroyed).toBe(false)

      next.draw()
      expect(model.draws).toEqual([harness.renderPass])
      expect(harness.uploaded('instanceCenters', 3)).toEqual([5, 6, 0])
    })

    it('rebuilds the model and binds the attributes to it when the extensions change', () => {
      const attributes: BinLayerProps = {
        getColumnVector: () => [2, 0],
        getRowVector: () => [0, 2],
        getFillColor: () => [10, 20, 30],
        getLineColor: () => [40, 50, 60],
      }
      const harness = createHarness()
      harness.show(binLayer(attributes))
      const first = onlyModel()
      harness.show(binLayer({ ...attributes, extensions: [new TintExtension()] }))

      expect(first.destroyed).toBe(true)
      expect(fake.models).toHaveLength(2)

      // The new model starts without buffers, so every attribute is bound to it.
      const second = fake.models[1]
      expect(second?.destroyed).toBe(false)
      expect(second?.props['inject']).toBeDefined()
      expect(second?.boundAttributes.sort()).toEqual(
        [
          'instanceCenters',
          'instanceCenters64Low',
          'instanceColumnVectors',
          'instanceRowVectors',
          'instanceFillColors',
          'instanceLineColors',
        ].sort(),
      )
    })

    it('draws nothing while it has no model, then builds one on the next update', () => {
      const harness = createHarness()
      fake.state.modelFailures = 1
      const failed = harness.show(binLayer())

      expect(harness.errors).toHaveLength(1)
      expect(harness.errors[0]?.message).toContain(
        'The device cannot build this pipeline.',
      )
      expect(fake.models).toHaveLength(0)
      expect(() => failed.draw()).not.toThrow()

      // The next update finds no model and builds it, though no extension changed.
      const next = harness.show(binLayer({ lineWidthPixels: 2 }))
      next.draw()

      expect(harness.errors).toHaveLength(1)
      expect(onlyModel().draws).toEqual([harness.renderPass])
    })
  })

  describe('attributes', () => {
    it('uploads the centre, edge vectors and colours of every bin', () => {
      const harness = createHarness()
      harness.show(
        binLayer({
          getColumnVector: (bin) => [bin.center[0], 0],
          getRowVector: (bin) => [0, bin.center[1]],
          getFillColor: (bin) => [bin.center[0], 20, 30],
          getLineColor: (bin) => [40, 50, 60, bin.center[1]],
        }),
      )

      // Position, then its low part, for each of three components.
      expect(harness.uploaded('instanceCenters', 12)).toEqual([
        1, 2, 0, 0, 0, 0, 3, 4, 0, 0, 0, 0,
      ])
      expect(harness.uploaded('instanceColumnVectors', 4)).toEqual([1, 0, 3, 0])
      expect(harness.uploaded('instanceRowVectors', 4)).toEqual([0, 2, 0, 4])
      // A colour without alpha is opaque.
      expect(harness.uploaded('instanceFillColors', 8)).toEqual([
        1, 20, 30, 255, 3, 20, 30, 255,
      ])
      expect(harness.uploaded('instanceLineColors', 8)).toEqual([
        40, 50, 60, 2, 40, 50, 60, 4,
      ])
    })

    it('keeps bin centres precise to double precision', () => {
      const harness = createHarness()
      const x = 100_000.123456
      harness.show(binLayer({ data: [{ id: 'far', center: [x, -x] }] }))

      const [highX, highY, , lowX, lowY] = harness.uploaded('instanceCenters', 6)

      // A float32 centre alone is off by a few thousandths of a unit.
      expect(Math.abs((highX ?? 0) - x)).toBeGreaterThan(1e-4)
      expect((highX ?? 0) + (lowX ?? 0)).toBeCloseTo(x, 5)
      expect((highY ?? 0) + (lowY ?? 0)).toBeCloseTo(-x, 5)
    })

    it('draws unit squares at the origin when no accessors are given', () => {
      createHarness().show(new GridBinLayer<Bin>({ id: 'bins', data: bins }))

      const constants = onlyModel().constantAttributes
      const constant = (attribute: string) =>
        Array.from(constants[attribute] as ArrayLike<number>)

      expect(constant('instanceCenters')).toEqual([0, 0, 0])
      expect(constant('instanceColumnVectors')).toEqual([1, 0])
      expect(constant('instanceRowVectors')).toEqual([0, 1])
      // Opaque black fill and outline, as normalised constants.
      expect(constant('instanceFillColors')).toEqual([0, 0, 0, 1])
      expect(constant('instanceLineColors')).toEqual([0, 0, 0, 1])
    })
  })

  describe('draw', () => {
    function drawnUniforms(props: BinLayerProps) {
      const harness = createHarness()
      harness.show(binLayer(props)).draw()

      const model = onlyModel()

      return { harness, model, gridBin: model.uniforms.at(-1)?.['gridBin'] }
    }

    it('draws the model into the render pass with a 1 px filled outline by default', () => {
      const { harness, model, gridBin } = drawnUniforms({})

      expect(gridBin).toEqual({ lineWidthPixels: 1, stroked: 1, filled: 1 })
      expect(model.draws).toEqual([harness.renderPass])

      // They are the uniforms the shader module declares.
      const shaderModule = (
        model.props['modules'] as readonly { name: string; uniformTypes?: object }[]
      ).find(({ name }) => name === 'gridBin')

      expect(Object.keys(gridBin as object).sort()).toEqual(
        Object.keys(shaderModule?.uniformTypes ?? {}).sort(),
      )
    })

    it('passes the line width and switches fill and outline on and off', () => {
      expect(drawnUniforms({ lineWidthPixels: 2.5, stroked: false }).gridBin).toEqual({
        lineWidthPixels: 2.5,
        stroked: 0,
        filled: 1,
      })

      fake.models.length = 0

      expect(drawnUniforms({ filled: false }).gridBin).toEqual({
        lineWidthPixels: 1,
        stroked: 1,
        filled: 0,
      })
    })

    it('draws with the props of the latest layer', () => {
      const harness = createHarness()
      harness.show(binLayer({ lineWidthPixels: 1 }))
      harness.show(binLayer({ lineWidthPixels: 4, stroked: false })).draw()

      expect(onlyModel().uniforms.at(-1)?.['gridBin']).toEqual({
        lineWidthPixels: 4,
        stroked: 0,
        filled: 1,
      })
    })
  })
})
