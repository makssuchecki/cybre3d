/** Learns how fast the graphics card is, so a slow one stays responsive and a fast one is not held back. */
export interface Pace {
  /** Call right after giving the graphics card work. Settles when it has caught up. */
  measure(pixels: number): Promise<void>;
  /** How many pixels it traces in the given time. */
  pixelsIn(milliseconds: number): number;
  /** Returns a function that forgets everything learned in between. */
  remember(): () => void;
}

export function createPace(device: GPUDevice): Pace {
  let pixelsPerMs = 3000; // a phone, until the first measurements
  let measurements = 0;
  let lastDone = 0;
  return {
    async measure(pixels) {
      const submitted = performance.now();
      await device.queue.onSubmittedWorkDone();
      const now = performance.now();
      const spent = Math.max(0.5, now - Math.max(submitted, lastDone));
      lastDone = now;
      // Small jobs say more about the overhead than about the speed.
      if (pixels < 20000) return;
      measurements++;
      pixelsPerMs += (pixels / spent - pixelsPerMs) * Math.max(0.2, 1 / measurements);
    },
    pixelsIn: (milliseconds) => pixelsPerMs * milliseconds,
    remember() {
      const before = { pixelsPerMs, measurements };
      return () => ({ pixelsPerMs, measurements } = before);
    },
  };
}
