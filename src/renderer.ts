import presentCode from './shaders/present.wgsl?raw';
import traceCode from './shaders/trace.wgsl?raw';

const WORKGROUP_SIZE = 8; // matches @workgroup_size in trace.wgsl
const BYTES_PER_PIXEL = 16; // one vec4f

export interface Renderer {
  readonly device: GPUDevice;
  readonly samples: number;
  /** Changes the image size and starts again from the first sample. */
  resize(width: number, height: number): void;
  /** Adds one sample to every pixel and shows the result. */
  renderSample(): void;
}

/** Throws an Error with a message for the user when WebGPU is not available. */
export async function createRenderer(canvas: HTMLCanvasElement): Promise<Renderer> {
  if (!navigator.gpu) {
    throw new Error('CYBRE3D needs a browser with WebGPU, such as a current Chrome, Edge or Safari 26.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('This browser has WebGPU, but no graphics card it can use.');
  const device = await adapter.requestDevice();

  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('Could not open a WebGPU canvas.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const traceModule = device.createShaderModule({ label: 'trace', code: traceCode });
  const presentModule = device.createShaderModule({ label: 'present', code: presentCode });
  const [tracePipeline, presentPipeline] = await Promise.all([
    device.createComputePipelineAsync({
      label: 'trace',
      layout: 'auto',
      compute: { module: traceModule },
    }),
    device.createRenderPipelineAsync({
      label: 'present',
      layout: 'auto',
      vertex: { module: presentModule },
      fragment: { module: presentModule, targets: [{ format }] },
    }),
  ]);

  const frameBuffer = device.createBuffer({
    label: 'frame',
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const { maxTextureDimension2D, maxStorageBufferBindingSize, maxBufferSize } = device.limits;
  const maxPixels = Math.min(maxStorageBufferBindingSize, maxBufferSize) / BYTES_PER_PIXEL;

  let samples = 0;
  let target: { accum: GPUBuffer; trace: GPUBindGroup; present: GPUBindGroup } | undefined;

  return {
    device,

    get samples() {
      return samples;
    },

    resize(width, height) {
      // Very large windows render smaller and the browser scales the canvas up.
      const scale = Math.min(
        1,
        maxTextureDimension2D / Math.max(width, height),
        Math.sqrt(maxPixels / (width * height)),
      );
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));

      target?.accum.destroy();
      const accum = device.createBuffer({
        label: 'accumulation',
        size: canvas.width * canvas.height * BYTES_PER_PIXEL,
        usage: GPUBufferUsage.STORAGE,
      });
      const entries = [
        { binding: 0, resource: { buffer: frameBuffer } },
        { binding: 1, resource: { buffer: accum } },
      ];
      target = {
        accum,
        trace: device.createBindGroup({ layout: tracePipeline.getBindGroupLayout(0), entries }),
        present: device.createBindGroup({ layout: presentPipeline.getBindGroupLayout(0), entries }),
      };
      samples = 0;
    },

    renderSample() {
      if (!target) throw new Error('Call resize() before renderSample().');
      device.queue.writeBuffer(frameBuffer, 0, new Uint32Array([canvas.width, canvas.height, samples, 0]));

      const encoder = device.createCommandEncoder();

      const compute = encoder.beginComputePass();
      compute.setPipeline(tracePipeline);
      compute.setBindGroup(0, target.trace);
      compute.dispatchWorkgroups(
        Math.ceil(canvas.width / WORKGROUP_SIZE),
        Math.ceil(canvas.height / WORKGROUP_SIZE),
      );
      compute.end();

      const render = encoder.beginRenderPass({
        colorAttachments: [
          { view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
      });
      render.setPipeline(presentPipeline);
      render.setBindGroup(0, target.present);
      render.draw(3);
      render.end();

      device.queue.submit([encoder.finish()]);
      samples += 1;
    },
  };
}
