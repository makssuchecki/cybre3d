import { MOOD_BYTES, packMood, type Mood } from './moods';
import type { Model } from './model';
import { LOOKS, modelsOf, packScene, SCENE_BYTES, type CameraView, type Look, type Scene, type SceneToDraw, hasPartners, isDry } from './scene';
import presentCode from './shaders/present.wgsl?raw';
import traceCode from './shaders/trace.wgsl?raw';
import { buildMaxPyramid, TERRAIN_CELLS, TERRAIN_POINTS } from './terrain';

// What a version of the raytracer can do besides the rest.
const CARVING = 1;
const MODELS = 2;
const SOIL = 4;
const EVERYTHING = CARVING | MODELS | SOIL;

const WORKGROUP_SIZE = 8; // matches @workgroup_size in trace.wgsl
const BYTES_PER_PIXEL = 16; // one vec4f
const MOST_ACCUM_BYTES = 3000 * 3000 * BYTES_PER_PIXEL;
/** Longer jobs are split, because the system stops a program that keeps the graphics card for seconds. */
const MAX_PIXELS_PER_JOB = 2 ** 20;

export interface Renderer {
  readonly device: GPUDevice;
  /** Finished samples per pixel. */
  readonly samples: number;
  /** The largest picture this graphics card can render. */
  readonly maxPixels: number;
  readonly maxSide: number;
  /** False while the graphics driver still prepares what the scene needs. Until then parts of it are missing. */
  readonly isReady: boolean;
  /** Settles when the scene can be shown as it is. */
  ready(): Promise<void>;
  /** Prepares for everything a scene can have, so nothing has to wait later. */
  warmUp(): void;
  /**
   * Changes the image size and starts again from the first sample. An adaptive
   * picture spends its samples only where they still make a difference.
   */
  resize(width: number, height: number, isAdaptive?: boolean): void;
  /** Changes the camera and the objects, and starts again from the first sample. */
  setScene(view: CameraView, scene: SceneToDraw): void;
  /** Changes the light, sky and fog, and starts again from the first sample. */
  setMood(mood: Mood): void;
  /** Changes how the result is shown, from the next render() on. Another seed gives other film grain. */
  setLook(look: Look, seed?: number): void;
  /** Replaces the terrain with TERRAIN_POINTS x TERRAIN_POINTS heights, and starts again from the first sample. */
  setTerrain(heights: Float32Array<ArrayBuffer>): void;
  /**
   * Continues for the given number of rows, from top to bottom and then on to
   * the next sample, and shows the result. Always finishes the first sample,
   * unless the picture is adaptive, and stops at sampleLimit. Returns how many pixels it traced.
   */
  render(rows: number, sampleLimit: number): number;
}

/** Throws an Error with a message for the user when WebGPU is not available. */
export async function createRenderer(canvas: HTMLCanvasElement): Promise<Renderer> {
  if (!navigator.gpu) {
    throw new Error('CYBRE3D needs a browser with WebGPU, such as a current Chrome, Edge or Safari 26.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('This browser has WebGPU, but no graphics card it can use.');
  // Room for a 3000 x 3000 cover, where the graphics card allows it.
  const accumBytes = Math.min(
    MOST_ACCUM_BYTES,
    adapter.limits.maxStorageBufferBindingSize,
    adapter.limits.maxBufferSize,
  );
  const device = await adapter.requestDevice({
    requiredLimits: { maxStorageBufferBindingSize: accumBytes, maxBufferSize: Math.max(accumBytes, 2 ** 28) },
  });

  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('Could not open a WebGPU canvas.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const traceModule = device.createShaderModule({ label: 'trace', code: traceCode });
  const presentModule = device.createShaderModule({ label: 'present', code: presentCode });
  const buffer = (binding: number, type: GPUBufferBindingType) => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  });
  const texture = (binding: number) => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    texture: { sampleType: 'unfilterable-float' as const },
  });
  const traceLayout = device.createBindGroupLayout({
    label: 'trace',
    entries: [
      buffer(0, 'uniform'),
      buffer(1, 'storage'),
      buffer(2, 'uniform'),
      texture(3),
      texture(4),
      buffer(5, 'uniform'),
      buffer(6, 'read-only-storage'),
      buffer(7, 'storage'),
    ],
  });
  // The raytracer comes in several versions, because holes, models and dry land make it slower for every scene and
  // take the graphics driver many seconds to compile. Each is made when a scene first needs it, and the browser
  // keeps it. Until the fastest one for a scene is there, one that can do more takes its place.
  const programs = new Map<number, GPUComputePipeline>();
  const loading = new Map<number, Promise<void>>();
  const load = (needs: number) => {
    let result = loading.get(needs);
    if (!result) {
      const constants = {
        CARVING: Number((needs & CARVING) > 0),
        MODELS: Number((needs & MODELS) > 0),
        SOIL: Number((needs & SOIL) > 0),
      };
      result = device
        .createComputePipelineAsync({
          label: 'trace',
          layout: device.createPipelineLayout({ bindGroupLayouts: [traceLayout] }),
          compute: { module: traceModule, constants },
        })
        .then((program) => void programs.set(needs, program));
      loading.set(needs, result);
    }
    return result;
  };
  const [presentPipeline] = await Promise.all([
    device.createRenderPipelineAsync({
      label: 'present',
      layout: 'auto',
      vertex: { module: presentModule },
      fragment: { module: presentModule, targets: [{ format }] },
    }),
    load(0),
  ]);
  let needs = 0;
  /** A version that can show the whole scene, the fastest first. */
  const findProgram = () => {
    const able = [...programs.keys()].filter((each) => (each & needs) === needs).sort((a, b) => a - b);
    return programs.get(able[0]!);
  };

  const frameBuffer = device.createBuffer({
    label: 'frame',
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const moodBuffer = device.createBuffer({
    label: 'mood',
    size: MOOD_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const sceneBuffer = device.createBuffer({
    label: 'scene',
    size: SCENE_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const createModelBuffer = (size: number) =>
    device.createBuffer({ label: 'models', size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  let modelBuffer = createModelBuffer(32);
  /** Where every loaded model starts, in units of four numbers. */
  let modelPlaces = new Map<Model, number>();
  /** Loads the models of a scene, when some are new. */
  const loadModels = (objects: Scene['objects']) => {
    const models = modelsOf(objects);
    if (models.every((model) => modelPlaces.has(model))) return;
    modelPlaces = new Map();
    let length = 0;
    for (const model of models) {
      modelPlaces.set(model, length);
      length += model.packed.length / 4;
    }
    modelBuffer.destroy();
    modelBuffer = createModelBuffer(length * 16);
    for (const [model, place] of modelPlaces) {
      // The places inside a model count from its start.
      const packed = model.packed.slice();
      for (let node = 0; node < model.treeLength; node += 2) packed[4 * node + 3]! += place;
      device.queue.writeBuffer(modelBuffer, place * 16, packed);
    }
    if (target) target.trace = createTraceGroup(target.accum, target.squares);
  };
  const terrainUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
  const heightTexture = device.createTexture({
    label: 'terrain heights',
    size: [TERRAIN_POINTS, TERRAIN_POINTS],
    format: 'r32float',
    usage: terrainUsage,
  });
  const maxHeightTexture = device.createTexture({
    label: 'terrain max heights',
    size: [TERRAIN_CELLS, TERRAIN_CELLS],
    mipLevelCount: Math.log2(TERRAIN_CELLS) + 1,
    format: 'r32float',
    usage: terrainUsage,
  });
  const writeLevel = (texture: GPUTexture, mipLevel: number, size: number, data: Float32Array<ArrayBuffer>) =>
    device.queue.writeTexture({ texture, mipLevel }, data, { bytesPerRow: size * 4 }, [size, size]);

  const maxSide = device.limits.maxTextureDimension2D;
  const maxPixels = Math.floor(accumBytes / BYTES_PER_PIXEL);

  let samples = 0;
  let nextRow = 0; // of the sample in progress
  let pixelsPerJob = MAX_PIXELS_PER_JOB;
  const startAgain = () => {
    samples = 0;
    nextRow = 0;
  };
  let target: { accum: GPUBuffer; squares: GPUBuffer; trace: GPUBindGroup; present: GPUBindGroup } | undefined;
  let isAdaptive = false;

  const createTraceGroup = (accum: GPUBuffer, squares: GPUBuffer) =>
    device.createBindGroup({
      layout: traceLayout,
      entries: [
        { binding: 0, resource: { buffer: frameBuffer } },
        { binding: 1, resource: { buffer: accum } },
        { binding: 2, resource: { buffer: moodBuffer } },
        { binding: 3, resource: heightTexture.createView() },
        { binding: 4, resource: maxHeightTexture.createView() },
        { binding: 5, resource: { buffer: sceneBuffer } },
        { binding: 6, resource: { buffer: modelBuffer } },
        { binding: 7, resource: { buffer: squares } },
      ],
    });

  return {
    device,
    maxPixels,
    maxSide,

    get samples() {
      return samples;
    },

    get isReady() {
      return findProgram() !== undefined;
    },
    // Whichever comes first. The version for everything may already be on its way.
    ready: () => (findProgram() ? Promise.resolve() : Promise.any([load(needs), loading.get(EVERYTHING) ?? load(needs)])),
    warmUp: () => void load(EVERYTHING).catch(() => {}), // it fails again when a scene needs it

    resize(width, height, adaptive = false) {
      // Very large windows render smaller and the browser scales the canvas up.
      const scale = Math.min(
        1,
        maxSide / Math.max(width, height),
        Math.sqrt(maxPixels / (width * height)),
      );
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));

      target?.accum.destroy();
      target?.squares.destroy();
      isAdaptive = adaptive;
      const accum = device.createBuffer({
        label: 'accumulation',
        size: canvas.width * canvas.height * BYTES_PER_PIXEL,
        usage: GPUBufferUsage.STORAGE,
      });
      const squares = device.createBuffer({
        label: 'squares',
        size: isAdaptive ? canvas.width * canvas.height * 4 : 4,
        usage: GPUBufferUsage.STORAGE,
      });
      const entries = [
        { binding: 0, resource: { buffer: frameBuffer } },
        { binding: 1, resource: { buffer: accum } },
      ];
      target = {
        accum,
        squares,
        trace: createTraceGroup(accum, squares),
        present: device.createBindGroup({ layout: presentPipeline.getBindGroupLayout(0), entries }),
      };
      startAgain();
    },

    setScene(view, scene) {
      // Objects that are cut or joined take many times longer, so the jobs get smaller.
      const partners = scene.objects.filter(({ cut, group }) => cut || group !== null).length;
      pixelsPerJob = MAX_PIXELS_PER_JOB / (1 + partners);
      loadModels(scene.objects);
      const packed = packScene(view, scene, (model) => modelPlaces.get(model)!);
      device.queue.writeBuffer(sceneBuffer, 0, packed);
      needs =
        (hasPartners(packed) ? CARVING : 0) |
        (scene.objects.some(({ model }) => model) ? MODELS : 0) |
        (isDry(scene.land) ? SOIL : 0);
      void load(needs).catch(() => {}); // ready() tells about it
      startAgain();
    },

    setMood(mood) {
      device.queue.writeBuffer(moodBuffer, 0, packMood(mood));
      startAgain();
    },

    setLook(look, seed = 0) {
      device.queue.writeBuffer(frameBuffer, 16, new Uint32Array([LOOKS.indexOf(look), seed]));
    },

    setTerrain(heights) {
      writeLevel(heightTexture, 0, TERRAIN_POINTS, heights);
      buildMaxPyramid(heights).forEach((data, level) => {
        writeLevel(maxHeightTexture, level, TERRAIN_CELLS >> level, data);
      });
      startAgain();
    },

    render(rows, sampleLimit) {
      if (!target) throw new Error('Call resize() before render().');
      const { width, height } = canvas;
      const rowsPerJob = Math.max(1, Math.floor(pixelsPerJob / width / WORKGROUP_SIZE)) * WORKGROUP_SIZE;
      const program = findProgram() ?? programs.get(0)!;
      device.queue.writeBuffer(frameBuffer, 24, new Uint32Array([Number(isAdaptive)]));
      let left = samples === 0 && !isAdaptive ? Math.max(rows, height - nextRow) : rows;
      let traced = 0;

      while (left > 0 && samples < sampleLimit) {
        const count = Math.min(rowsPerJob, height - nextRow, Math.ceil(left / WORKGROUP_SIZE) * WORKGROUP_SIZE);
        device.queue.writeBuffer(frameBuffer, 0, new Uint32Array([width, height, samples, nextRow]));
        const encoder = device.createCommandEncoder();
        const compute = encoder.beginComputePass();
        compute.setPipeline(program);
        compute.setBindGroup(0, target.trace);
        compute.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(count / WORKGROUP_SIZE));
        compute.end();
        device.queue.submit([encoder.finish()]);

        left -= count;
        traced += count * width;
        nextRow += count;
        if (nextRow >= height) {
          nextRow = 0;
          samples += 1;
        }
      }

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
      });
      pass.setPipeline(presentPipeline);
      pass.setBindGroup(0, target.present);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return traced;
    },
  };
}
