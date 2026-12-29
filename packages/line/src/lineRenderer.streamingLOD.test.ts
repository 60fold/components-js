import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLineEngineState } from "@test/support/engineState";
import { createLineChartEngine, type LineChartEngine } from "./lineRenderer.js";

const colors = ["#12abcd", "#ab12cd"];
type PathPoint = [string, string, ...number[]];
const frames = new Map<number, FrameRequestCallback>();
const engines: LineChartEngine[] = [];
let nextFrame = 0;

function samples(start: number, count: number) {
  return {
    timestamps: Float64Array.from({ length: count }, (_, index) => start + index),
    valuesBySeries: [0, 1].map((series) =>
      Float64Array.from({ length: count }, (_, index) => {
        const value = start + index;
        return value % (series ? 53 : 37) === 0
          ? NaN
          : Math.sin(value / (series ? 19 : 7)) * 50 + (value % 101) - 50;
      }),
    ),
  };
}

function harness(
  capacity: number,
  ssr = false,
  mode: "adaptive" | "pyramid" = "adaptive",
  type = "line",
  fixedY = true,
) {
  const points: PathPoint[] = [];
  const messages: Array<Record<string, unknown>> = [];
  const reportError = vi.fn();
  const canvas = (width = 400, height = 300) => {
    const context = new Proxy({} as CanvasRenderingContext2D, {
      get(target, property) {
        if (property === "measureText") return () => ({ width: 30 }) as TextMetrics;
        if (property === "createLinearGradient") return () => ({ addColorStop() {} });
        if (property === "createPattern") return () => null;
        if (property === "moveTo" || property === "lineTo" || property === "arc") {
          return (...args: number[]) => {
            const color = String(target.strokeStyle);
            if (colors.includes(color)) points.push([property, color, ...args]);
          };
        }
        return Reflect.get(target, property) ?? (() => {});
      },
      set: (target, property, value) => Reflect.set(target, property, value),
    });
    return { width, height, getContext: () => context };
  };
  const engine = createLineChartEngine(
    { postMessage: (message) => messages.push(message), reportError },
    { ssr, createCanvas: canvas },
  );
  engines.push(engine);
  engine.handleMessage("init", {
    canvas: canvas(),
    dpr: 1,
    config: {
      animated: false,
      minViewportRange: 1,
      ...(fixedY ? { yDomain: { min: -100, max: 100 } } : {}),
      rangeSelector: { visible: false },
      legend: { visible: false },
      axes: { left: { visible: false }, right: { visible: false } },
      lod: { mode, density: 0.5 },
      seriesOptions: colors.map((color) => ({ type, color, width: 1 })),
    },
  });
  engine.handleMessage("setStatsConfig", { enabled: true, intervalMs: 16 });
  engine.handleMessage("initRingBuffer", { maxPoints: capacity, seriesCount: 2 });
  return {
    engine,
    reportError,
    append(start: number, count = 1) {
      engine.handleMessage("addDataPoints", samples(start, count));
    },
    render(start: number, end: number) {
      points.length = 0;
      messages.length = 0;
      const state = getLineEngineState(engine);
      state.cacheValid = false;
      engine.handleMessage("setStatsConfig", { enabled: true, intervalMs: 16 });
      engine.handleMessage("setViewportRange", { xMin: start, xMax: end });
      if (!ssr) {
        engine.handleMessage("start", {});
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(performance.now());
      }
      expect(reportError).not.toHaveBeenCalled();
      const stats = messages.find((message) => message.type === "stats");
      expect(stats).toBeDefined();
      return { points: [...points], stats: stats! };
    },
  };
}

describe("line streaming LOD snapshots", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  });

  afterEach(() => {
    for (const engine of engines.splice(0)) engine.handleMessage("stop", {});
    frames.clear();
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([2, 4, 16])(
    "builds a full ring once and keeps it ready during %dms appends",
    (cadence) => {
      const chart = harness(2048);
      chart.append(0, 2048);
      let next = 2048;
      let completeBuilds = 0;
      let wasReady = false;
      for (let elapsed = 0; elapsed < 1800; elapsed += cadence) {
        chart.append(next++);
        vi.advanceTimersByTime(cadence);
        const { stats } = chart.render(next - 2048, next - 1);
        if (stats.lodReady && !wasReady) completeBuilds++;
        wasReady = Boolean(stats.lodReady);
        if (stats.lodReady) expect(stats.lodBuilt).toBe(stats.lodTotal);
      }
      // Appends extend the completed hierarchy in place, so it never returns
      // to the building state while samples keep arriving.
      expect(completeBuilds).toBe(1);
      vi.advanceTimersByTime(200);
      expect(chart.render(next - 2048, next - 1).stats).toMatchObject({
        lodReady: true,
        lodBuilt: 7,
        totalReceived: next,
      });
    },
  );

  it("summarizes appended samples at once instead of waiting for a rebuild", () => {
    const chart = harness(16_384);
    chart.append(0, 16_384);
    vi.advanceTimersByTime(60);
    expect(chart.render(0, 16_383).stats.lodReady).toBe(true);

    // No timer advances from here on, so no scheduled rebuild can run.
    let received = 16_384;
    for (const count of [1, 7, 8, 250, 3, 1_000, 61, 2_700]) {
      chart.append(received, count);
      received += count;
    }
    const actual = chart.render(received - 4_000, received - 1);
    expect(actual.stats).toMatchObject({ lodReady: true, lodBuilt: 7 });
    // The newest 4,000 samples are covered by summary buckets, not read raw.
    expect(actual.stats.presentationLargestBucket).toBeGreaterThan(1);
    expect(actual.stats.presentationQueryVisits as number).toBeLessThan(2_000);

    const reference = harness(16_384, true);
    reference.append(0, received);
    expect(actual.points.length).toBeGreaterThan(0);
    expect(actual.points).toEqual(reference.render(received - 4_000, received - 1).points);
  });

  it.each([2_048, 4_096, 20_000])(
    "stays geometrically current from an empty %d-point ring through repeated wraps",
    (capacity) => {
      const chart = harness(capacity);
      let received = 0;
      let batch = 0;
      const target = capacity + 40_000;
      let nextCheck = 600;
      while (received < target) {
        // Varying batch sizes cross every bucket boundary and the ring edge.
        const count = 1 + ((batch * 131 + 17) % 229);
        chart.append(received, count);
        received += count;
        batch++;
        if (batch === 12) vi.advanceTimersByTime(200);
        if (received < nextCheck) continue;
        nextCheck = received + 4_700;

        const start = Math.max(0, received - capacity);
        const actual = chart.render(start, received - 1);
        const reference = harness(capacity, true);
        reference.append(0, received);
        expect(actual.points).toEqual(reference.render(start, received - 1).points);
        reference.engine.handleMessage("stop", {});
      }
      expect(chart.render(received - capacity, received - 1).stats).toMatchObject({
        lodReady: true,
        lodBuilt: 7,
        totalReceived: received,
      });
    },
  );

  it.each([
    [16_384, 16_384],
    [64, 256],
  ])(
    "bounds summary allocations while a full %d-point ring keeps receiving samples",
    (capacity, limit) => {
      const NativeFloat64Array = Float64Array;
      let largestAllocation = 0;
      class CountingFloat64Array extends NativeFloat64Array {
        constructor(
          source?: number | ArrayLike<number> | ArrayBufferLike,
          byteOffset?: number,
          length?: number,
        ) {
          // The buffer overload accepts every argument shape at runtime: a
          // length, another array, or a buffer with an optional view range.
          super(source as ArrayBuffer, byteOffset, length);
          if (typeof source === "number") largestAllocation = Math.max(largestAllocation, source);
        }
      }
      vi.stubGlobal("Float64Array", CountingFloat64Array);
      const chart = harness(capacity);
      chart.append(0, capacity);
      vi.advanceTimersByTime(200);
      expect(chart.render(0, capacity - 1).stats.lodReady).toBe(true);
      largestAllocation = 0;
      let received = capacity;
      for (let step = 0; step < 120; step++) {
        chart.append(received, 5);
        received += 5;
        vi.advanceTimersByTime(16);
      }
      vi.advanceTimersByTime(600);
      vi.stubGlobal("Float64Array", NativeFloat64Array);

      expect(largestAllocation).toBeLessThan(limit);
      expect(chart.render(received - capacity, received - 1).stats.lodReady).toBe(true);
    },
  );

  it("rebuilds when one append replaces more of the ring than the hierarchy can extend", () => {
    const chart = harness(16_384);
    chart.append(0, 16_384);
    vi.advanceTimersByTime(60);
    expect(chart.render(0, 16_383).stats.lodReady).toBe(true);

    chart.append(16_384, 17_001);
    vi.advanceTimersByTime(105);
    expect(chart.render(17_001, 33_384).stats.lodReady).toBe(false);
    vi.advanceTimersByTime(200);
    const actual = chart.render(17_001, 33_384);
    expect(actual.stats).toMatchObject({ lodReady: true, lodBuilt: 7 });

    const reference = harness(16_384, true);
    reference.append(0, 33_385);
    expect(actual.points).toEqual(reference.render(17_001, 33_384).points);
  });

  it.each([16, 17, 2100])(
    "protects a borrowed prefix when appending %d points at its boundary",
    (count) => {
      const chart = harness(2016);
      chart.append(0, 2000);
      vi.advanceTimersByTime(5);
      chart.append(2000, count);
      if (count === 16) chart.append(2016, 1);
      const received = 2000 + count + (count === 16 ? 1 : 0);
      vi.advanceTimersByTime(50);
      const actual = chart.render(received - 2016, received - 1);
      expect(actual.stats).toMatchObject({ lodReady: true, lodBuilt: 7 });

      const reference = harness(2016, true);
      reference.append(0, received);
      const expected = reference.render(received - 2016, received - 1);
      expect(actual.points.length).toBeGreaterThan(0);
      expect(actual.points).toEqual(expected.points);
    },
  );

  it("keeps adaptive snapshots accelerated and geometrically current after multiple wraps", () => {
    const chart = harness(16_384);
    chart.append(0, 16_384);
    vi.advanceTimersByTime(60);
    let received = 16_384;
    for (const count of [19, 512, 17_001, 31, 97]) {
      chart.append(received, count);
      received += count;
      vi.advanceTimersByTime(60);
      const actual = chart.render(received - 16_384, received - 1);
      const reference = harness(16_384, true);
      reference.append(0, received);
      const expected = reference.render(received - 16_384, received - 1);
      expect(actual.points).toEqual(expected.points);
      if (count < 512) expect(actual.stats.presentationLargestBucket).toBeGreaterThan(1);
      reference.engine.handleMessage("stop", {});
      vi.advanceTimersByTime(150);
    }
  });

  it("includes new raw tail samples in pyramid rendering while its snapshot rebuild waits", () => {
    const chart = harness(4096, false, "pyramid");
    chart.append(0, 4096);
    vi.advanceTimersByTime(60);
    chart.append(4096, 3);
    const actual = chart.render(4090, 4098);
    const reference = harness(4096, true, "pyramid");
    reference.append(0, 4099);
    expect(actual.points).toEqual(reference.render(4090, 4098).points);
  });

  it.each(["line", "stacked-area"])(
    "keeps a reduced %s pyramid with raw head and tail fringes",
    (type) => {
      const chart = harness(16_384, false, "pyramid", type);
      chart.append(0, 16_384);
      vi.advanceTimersByTime(60);
      chart.append(16_384, 3);
      const actual = chart.render(3, 16_386);
      expect(actual.stats.bucketSize).toBeGreaterThan(1);
      expect(actual.stats.renderedPoints as number).toBeLessThan(16_384);
      const reference = harness(16_384, true, "pyramid", type);
      reference.append(0, 16_387);
      const expected = reference.render(3, 16_386);
      // The frozen hierarchy and current hierarchy may choose different extrema
      // within interior buckets, but both must include the newest actual sample.
      const lastActual = actual.points.filter((point) => point[0] === "lineTo").at(-1);
      const lastExpected = expected.points.filter((point) => point[0] === "lineTo").at(-1);
      expect(lastActual).toEqual(lastExpected);
    },
  );

  it("does not autoscale to an evicted spike in a partial snapshot bucket", () => {
    const chart = harness(8192, false, "pyramid", "line", false);
    const initial = samples(0, 8192);
    initial.valuesBySeries[0][0] = 1_000_000;
    chart.engine.handleMessage("addDataPoints", initial);
    vi.advanceTimersByTime(60);
    chart.append(8192);
    chart.render(1, 7000);
    const state = getLineEngineState(chart.engine);
    expect(state.yAnimation.toYMax).toBeLessThan(1000);
  });

  it("autoscale queries use snapshot buckets plus raw fringes instead of rescanning a full ring", () => {
    const chart = harness(100_000, false, "adaptive", "line", false);
    chart.engine.handleMessage("addDataPoints", {
      timestamps: Float64Array.from({ length: 100_000 }, (_, index) => index),
      valuesBySeries: [new Float64Array(100_000).fill(10), new Float64Array(100_000).fill(20)],
    });
    vi.advanceTimersByTime(60);
    chart.append(100_000);
    const finiteChecks = vi.spyOn(Number, "isFinite");
    chart.render(1, 100_000);
    // A raw bounds pass alone performs 200,000 checks. Complete retained
    // buckets plus the two tiny fringes leave room for drawing and axes too.
    expect(finiteChecks.mock.calls.length).toBeLessThan(30_000);
  });

  it("treats empty addDataPoints batches as a no-op", () => {
    const chart = harness(2048);
    chart.append(0, 100);
    const state = getLineEngineState(chart.engine);
    state.cacheValid = true;
    const beforeXMax = state.dataBounds.xMax;

    chart.engine.handleMessage("addDataPoints", {
      timestamps: new Float64Array(0),
      valuesBySeries: [new Float64Array(0), new Float64Array(0)],
    });

    expect(state.dataBounds.xMax).toBe(beforeXMax);
    expect(state.cacheValid).toBe(true);
  });

  it("yields between expensive series and cancels an unpublished partial hierarchy", () => {
    const chart = harness(2048);
    chart.append(0, 2000);
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 12));
    vi.advanceTimersToNextTimer();
    clock.mockRestore();
    const midStats = chart.render(0, 1999).stats;
    expect(midStats.lodReady).toBe(false);
    expect(midStats.lodBuilt as number).toBeGreaterThan(1);
    expect(midStats.lodBuilt as number).toBeLessThan(midStats.lodTotal as number);

    // Cancel the first build before completion by switching series type; partial levels must be discarded
    chart.engine.handleMessage("updateSeriesAppearance", {
      index: 0,
      patch: { type: "bar" },
    });
    const cancelledStats = chart.render(0, 1999).stats;
    expect(cancelledStats.lodReady).toBe(false);
    expect(cancelledStats.lodBuilt).toBe(1);

    vi.advanceTimersByTime(200);
    const settledStats = chart.render(0, 1999).stats;
    expect(settledStats.lodReady).toBe(true);
    expect(settledStats.lodBuilt).toBe(settledStats.lodTotal);
  });

  it("publishes a finished hierarchy without waiting for empty timer ticks", () => {
    const chart = harness(16_384);
    chart.append(0, 16_384);
    vi.advanceTimersToNextTimer();
    expect(chart.render(0, 16_383).stats.lodReady).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps all series aligned when the ring wraps between tasks", () => {
    const chart = harness(16_384);
    chart.append(0, 16_000);
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 12));
    vi.advanceTimersToNextTimer();
    clock.mockRestore();
    chart.append(16_000, 500);
    expect(chart.render(116, 16_499).stats.lodReady).toBe(false);
    vi.runAllTimers();
    const actual = chart.render(116, 16_499);
    const reference = harness(16_384, true);
    reference.append(0, 16_500);
    expect(actual.stats.lodReady).toBe(true);
    expect(actual.points).toEqual(reference.render(116, 16_499).points);
  });

  it("rebuilds LOD hierarchy when updateSeriesAppearance switches between continuous and discrete series types", () => {
    const chart = harness(2048);
    chart.append(0, 2048);
    vi.advanceTimersByTime(100);
    expect(chart.render(0, 2047).stats.lodReady).toBe(true);

    chart.engine.handleMessage("updateSeriesAppearance", {
      index: 0,
      patch: { type: "bar" },
    });
    // Switching from continuous ("line") to discrete ("bar") schedules a fresh LOD rebuild
    expect(chart.render(0, 2047).stats.lodReady).toBe(false);

    vi.advanceTimersByTime(200);
    expect(chart.render(0, 2047).stats.lodReady).toBe(true);
  });

  it("resets presentation grid quantum on initRingBuffer and derives quantum across multi-point second batches", () => {
    const chart = harness(2048);

    // First batch has 1 point at t = 0; second batch starts at t = 0 and spans to 3_000_000 across 1000 points.
    // Using timestamps[count - 1] and count + 1 derives a coarse quantum (~1024) instead of collapsing on timestamps[0] === 0.
    chart.engine.handleMessage("addDataPoints", {
      timestamps: new Float64Array([0]),
      valuesBySeries: [new Float64Array([1]), new Float64Array([2])],
    });
    const secondBatchCount = 1000;
    chart.engine.handleMessage("addDataPoints", {
      timestamps: Float64Array.from({ length: secondBatchCount }, (_, i) => i * 3000),
      valuesBySeries: [
        new Float64Array(secondBatchCount).fill(10),
        new Float64Array(secondBatchCount).fill(20),
      ],
    });
    vi.advanceTimersByTime(100);
    const coarseStats = chart.render(0, 3_000_000).stats;
    expect(coarseStats.presentationGridDelta as number).toBeGreaterThanOrEqual(1024);

    // Re-initializing the ring buffer resets presentationGridQuantumX back to 1 so a fine-grained stream is not over-quantized
    chart.engine.handleMessage("initRingBuffer", { maxPoints: 2048, seriesCount: 2 });
    chart.engine.handleMessage("addDataPoints", {
      timestamps: Float64Array.from({ length: 1000 }, (_, i) => i),
      valuesBySeries: [new Float64Array(1000).fill(10), new Float64Array(1000).fill(20)],
    });
    vi.advanceTimersByTime(100);
    const fineStats = chart.render(0, 999).stats;
    expect(fineStats.presentationGridDelta as number).toBeLessThan(100);
  });
});
