import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasLike, EngineCallbacks } from "@sixtyfold/core/internal/renderer";
import { createLineChartEngine } from "../packages/line/src/lineRenderer.js";
import { createStockChartEngine } from "../packages/stock/src/stockRenderer.js";
import { getLineEngineState, getStockEngineState } from "./support/engineState.js";

function createCanvasRecorder(width: number, height: number, singleContext = false) {
  const drawImage = vi.fn();
  const setTransform = vi.fn();
  const gradient = { addColorStop: () => {} } as CanvasGradient;
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      if (property === "measureText") return () => ({ width: 40 }) as TextMetrics;
      if (property === "createLinearGradient") return () => gradient;
      if (property === "createPattern") return () => null;
      if (property === "drawImage") return drawImage;
      if (property === "setTransform") return setTransform;
      return () => {};
    },
    set: (target, property, value) => Reflect.set(target, property, value),
  });
  const getContext = vi.fn((): CanvasRenderingContext2D => {
    // Firefox 159 accepts the first context on a transferred HTML canvas but
    // rejects a second acquisition, even when it comes from the same worker.
    if (singleContext && getContext.mock.calls.length > 1) {
      throw new DOMException(
        "OffscreenCanvas.getContext: Cannot update created context to different thread",
        "InvalidStateError",
      );
    }
    return context;
  });
  return { canvas: { width, height, getContext }, context, drawImage, setTransform };
}

const timestamps = Float64Array.from({ length: 96 }, (_, index) => index * 60_000);
const values = Float64Array.from({ length: 96 }, (_, index) => 100 + Math.sin(index / 4));
const cases = [
  {
    name: "Line",
    create(callbacks: EngineCallbacks, createCanvas: (w: number, h: number) => CanvasLike) {
      const engine = createLineChartEngine(callbacks, { createCanvas });
      return { engine, state: getLineEngineState(engine) };
    },
    data: { x: timestamps, series: [values] },
  },
  {
    name: "Stock",
    create(callbacks: EngineCallbacks, createCanvas: (w: number, h: number) => CanvasLike) {
      const engine = createStockChartEngine(callbacks, { createCanvas });
      return { engine, state: getStockEngineState(engine) };
    },
    data: {
      timestamp: timestamps,
      open: values,
      high: values.map((value) => value + 2),
      low: values.map((value) => value - 2),
      close: values.map((value) => value + 1),
      volume: new Float64Array(96).fill(10),
    },
  },
];

describe("renderer primary context lifetime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) =>
      clearTimeout(handle),
    );
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(cases)(
    "$name sleeps while waiting for data and after a static paint",
    ({ create, data }) => {
      const postMessage = vi.fn();
      const { engine } = create({ postMessage }, (w, h) => createCanvasRecorder(w, h).canvas);
      engine.handleMessage("init", {
        canvas: createCanvasRecorder(800, 600).canvas,
        dpr: 1,
        config: { animated: false },
      });
      engine.handleMessage("resize", { width: 800, height: 600, dpr: 1 });
      vi.advanceTimersByTime(100);
      expect(vi.getTimerCount()).toBe(0);
      engine.handleMessage("setData", data);
      vi.advanceTimersByTime(200);
      expect(vi.getTimerCount()).toBe(0);
      postMessage.mockClear();
      engine.handleMessage("setStatsConfig", { enabled: true });
      vi.advanceTimersByTime(100);
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "stats" }));
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(3000);
      engine.handleMessage("setStatsConfig", { enabled: true });
      expect(vi.getTimerCount()).toBe(0);
      engine.handleMessage("stop", {});
    },
  );

  it.each(["completed", "interrupted"])(
    "reports when the Line reveal is %s before going idle",
    (end) => {
      const progress: number[] = [];
      const { engine } = cases[0].create(
        {
          postMessage: (message) => {
            if (message.type === "stats") progress.push(message.revealProgress as number);
          },
        },
        (w, h) => createCanvasRecorder(w, h).canvas,
      );
      engine.handleMessage("init", {
        canvas: createCanvasRecorder(800, 600).canvas,
        dpr: 1,
        config: { animated: true },
      });
      engine.handleMessage("setStatsConfig", { enabled: true, intervalMs: 10_000 });
      engine.handleMessage("setData", cases[0].data);
      vi.advanceTimersByTime(100);
      expect(progress.at(-1)).toBeLessThan(1);
      if (end === "interrupted") engine.handleMessage("invalidateCache", {});
      vi.advanceTimersByTime(1000);
      expect(progress.at(-1)).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      engine.handleMessage("stop", {});
    },
  );

  it.each(cases)(
    "$name refreshes a stationary tooltip after replacing data or its callback",
    ({ create, data }) => {
      const postMessage = vi.fn();
      const { engine, state } = create(
        { postMessage },
        (w, h) => createCanvasRecorder(w, h).canvas,
      );
      engine.handleMessage("init", {
        canvas: createCanvasRecorder(800, 600).canvas,
        dpr: 1,
        config: { animated: false, tooltip: { hasCallback: true } },
      });
      engine.handleMessage("resize", { width: 800, height: 600, dpr: 1 });
      engine.handleMessage("setData", data);
      vi.advanceTimersByTime(200);
      engine.handleMessage("mousemove", { x: 400, y: 200 });
      vi.advanceTimersByTime(32);
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "tooltipData" }));

      for (const [type, message] of [
        ["setData", data],
        ["updateAppearance", { patch: { tooltip: { hasCallback: true } } }],
      ] as const) {
        engine.handleMessage("tooltipContent", { content: { title: "old" } });
        postMessage.mockClear();
        engine.handleMessage(type, message);
        vi.advanceTimersByTime(200);
        expect(state.tooltipCustomContent).toBeNull();
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "tooltipData" }));
      }

      postMessage.mockClear();
      engine.handleMessage("initRingBuffer", { maxPoints: 64, seriesCount: 1, maxCandles: 64 });
      expect(state.cacheValid).toBe(false);
      expect(state.rangePreviewValid).toBe(false);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "viewportSync", viewport: { xMin: 0, xMax: 1 } }),
      );
      engine.handleMessage("stop", {});
    },
  );

  it.each(cases)("$name maintains one animation loop across resizes", ({ create, data }) => {
    const { engine } = create({ postMessage() {} }, (w, h) => createCanvasRecorder(w, h).canvas);
    engine.handleMessage("init", {
      canvas: createCanvasRecorder(800, 600).canvas,
      dpr: 1,
      config: { animated: true },
    });
    engine.handleMessage("setData", data);
    vi.advanceTimersByTime(120);
    for (const width of [840, 880, 910]) {
      engine.handleMessage("resize", { width, height: 600, dpr: 1 });
    }
    expect(vi.getTimerCount()).toBe(1);
    engine.handleMessage("stop", {});
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(cases)(
    "$name redraws after repeated invalidation without reacquiring its context",
    ({ create, data }) => {
      const primary = createCanvasRecorder(800, 600, true);
      const caches: ReturnType<typeof createCanvasRecorder>[] = [];
      const postMessage = vi.fn();
      const reportError = vi.fn();
      const { engine, state } = create({ postMessage, reportError }, (width, height) => {
        const cache = createCanvasRecorder(width, height);
        caches.push(cache);
        return cache.canvas;
      });

      try {
        engine.handleMessage("init", {
          canvas: primary.canvas,
          dpr: 1,
          config: { animated: false, rangeSelector: { visible: true } },
        });
        expect(postMessage).toHaveBeenCalledWith({ type: "ready" });
        engine.handleMessage("resize", { width: 800, height: 600, dpr: 1 });
        engine.handleMessage("setData", data);
        vi.advanceTimersByTime(500);
        expect(primary.drawImage).toHaveBeenCalled();

        for (const dpr of [1, 2, 1]) {
          engine.handleMessage("resize", { width: 900, height: 480, dpr });
          vi.advanceTimersByTime(32);
          const previousCache = state.cacheCanvas;
          const previousPreview = state.rangePreviewCanvas;
          const previousFrames = primary.drawImage.mock.calls.length;
          expect(previousCache).not.toBeNull();
          expect(previousPreview).not.toBeNull();

          engine.handleMessage("invalidateCache", {});
          expect(state.ctx).toBe(primary.context);
          expect(primary.canvas.getContext).toHaveBeenCalledTimes(1);
          expect(primary.setTransform).toHaveBeenLastCalledWith(dpr, 0, 0, dpr, 0, 0);
          expect(state.cacheCanvas).toBeNull();
          expect(state.rangePreviewCanvas).toBeNull();
          vi.advanceTimersByTime(32);

          expect(primary.drawImage.mock.calls.length).toBeGreaterThan(previousFrames);
          expect(state.cacheCanvas).not.toBe(previousCache);
          expect(state.rangePreviewCanvas).not.toBe(previousPreview);
          expect(state.cacheValid).toBe(true);
          expect(state.rangePreviewValid).toBe(true);
        }

        expect(reportError).not.toHaveBeenCalled();
        expect(primary.canvas.getContext).toHaveBeenCalledTimes(1);
        expect(caches.every((cache) => cache.canvas !== primary.canvas)).toBe(true);
      } finally {
        engine.handleMessage("stop", {});
      }
    },
  );
});
