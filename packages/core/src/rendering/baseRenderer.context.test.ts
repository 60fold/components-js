import { describe, expect, it, vi } from "vitest";
import {
  get2dContext,
  handleBaseMessage,
  replaceChartBackground,
  updateRevealAnimation,
  WorkerState,
} from "./baseRenderer";

function createTransferredCanvas() {
  const setTransform = vi.fn();
  const context = { setTransform, clearRect: vi.fn() } as unknown as CanvasRenderingContext2D;
  const getContext = vi.fn(() => {
    if (getContext.mock.calls.length > 1) {
      throw new DOMException(
        "OffscreenCanvas.getContext: Cannot update created context to different thread",
        "InvalidStateError",
      );
    }
    return context;
  });
  const canvas = {
    width: 1_330,
    height: 581,
    getContext,
  } as unknown as OffscreenCanvas;
  return { canvas, context, getContext, setTransform };
}

function createInitializedState() {
  const primary = createTransferredCanvas();
  const state = new WorkerState();
  state.canvas = primary.canvas;
  state.ctx = get2dContext(primary.canvas, { alpha: false });
  state.dpr = 2;
  return { state, ...primary };
}

describe("primary canvas context lifetime", () => {
  it("repaints the final reveal frame and then reuses it", () => {
    const state = new WorkerState();
    state.revealStartTime = 0;
    state.revealProgress = 0.9;
    state.cacheValid = true;
    updateRevealAnimation(state, 10_000);
    expect(state.revealProgress).toBe(1);
    expect(state.cacheValid).toBe(false);
    state.cacheValid = true;
    updateRevealAnimation(state, 10_016);
    expect(state.cacheValid).toBe(true);
  });

  it("reuses the transferred context across repeated invalidations and resize", () => {
    const { state, context, getContext, setTransform } = createInitializedState();

    for (const dpr of [1, 2, 3]) {
      handleBaseMessage(state, "resize", { width: 665, height: 290, dpr }, 10);
      expect(() => handleBaseMessage(state, "invalidateCache", {}, 10)).not.toThrow();
      expect(state.ctx).toBe(context);
      expect(setTransform).toHaveBeenLastCalledWith(dpr, 0, 0, dpr, 0, 0);
    }

    expect(getContext).toHaveBeenCalledExactlyOnceWith("2d", { alpha: false });
  });

  it("keeps unchanged backing dimensions and rescales a reused cache on zoom", () => {
    const { state, canvas } = createInitializedState();
    const cache = createTransferredCanvas();
    state.cacheCanvas = cache.canvas;
    state.cacheCtx = cache.context;
    const write = vi.fn(Reflect.set);
    state.canvas = new Proxy<OffscreenCanvas>(canvas, { set: write });

    handleBaseMessage(state, "resize", { width: 1330, height: 581, dpr: 1 }, 10);
    state.ensureCache();
    expect(cache.setTransform).toHaveBeenLastCalledWith(1, 0, 0, 1, 0, 0);
    expect(write).not.toHaveBeenCalled();

    handleBaseMessage(state, "resize", { width: 960, height: 581, dpr: 1 }, 10);
    expect(write).toHaveBeenCalledTimes(1);
    expect(canvas.width).toBe(960);
  });

  it("still discards disposable caches and finishes interrupted animations", () => {
    const { state, context } = createInitializedState();
    const plotCache = createTransferredCanvas();
    const previewCache = createTransferredCanvas();
    state.cacheCanvas = plotCache.canvas;
    state.cacheCtx = plotCache.context;
    state.cacheValid = true;
    state.rangePreviewCanvas = previewCache.canvas;
    state.rangePreviewCtx = previewCache.context;
    state.rangePreviewValid = true;
    state.viewportAnimation.active = true;
    state.yAnimation.active = true;
    state.revealProgress = 0.4;

    expect(handleBaseMessage(state, "invalidateCache", {}, 10)).toBe(true);

    expect(state.ctx).toBe(context);
    expect(state.cacheCanvas).toBeNull();
    expect(state.cacheCtx).toBeNull();
    expect(state.cacheValid).toBe(false);
    expect(state.rangePreviewCanvas).toBeNull();
    expect(state.rangePreviewCtx).toBeNull();
    expect(state.rangePreviewValid).toBe(false);
    expect(state.viewportAnimation.active).toBe(false);
    expect(state.yAnimation.active).toBe(false);
    expect(state.revealProgress).toBe(1);
  });

  it("clears uncovered pixels on every display frame but preserves a reusable plot", () => {
    const { state, context } = createInitializedState();
    const cache = createTransferredCanvas();
    state.createCanvas = () => cache.canvas;
    state.updateDimensions();
    const gradient = { type: "gradient", direction: "vertical" } as const;
    replaceChartBackground(state, { ...gradient, colors: ["#fff", "#000"] });
    expect(state.ensureCache()).toBe(true);
    expect(context.clearRect).not.toHaveBeenCalled();
    expect(cache.context.clearRect).not.toHaveBeenCalled();

    replaceChartBackground(state, { ...gradient, colors: ["#fff", "#0000"] });
    expect(state.ensureCache()).toBe(true);
    state.saveViewport();
    state.cacheValid = true;
    expect(state.ensureCache()).toBe(false);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(cache.context.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, 665, 290.5);
  });

  it("rebuilds a fresh plot cache without reacquiring the primary context", () => {
    const { state, context, getContext } = createInitializedState();
    const firstCache = createTransferredCanvas();
    const nextCache = createTransferredCanvas();
    const createCanvas = vi
      .fn()
      .mockReturnValueOnce(firstCache.canvas)
      .mockReturnValueOnce(nextCache.canvas);
    state.createCanvas = createCanvas;

    state.ensureCache();
    expect(state.cacheCanvas).toBe(firstCache.canvas);
    handleBaseMessage(state, "invalidateCache", {}, 10);
    state.ensureCache();

    expect(state.cacheCanvas).toBe(nextCache.canvas);
    expect(state.cacheCtx).toBe(nextCache.context);
    expect(state.ctx).toBe(context);
    expect(createCanvas).toHaveBeenCalledTimes(2);
    expect(firstCache.getContext).toHaveBeenCalledOnce();
    expect(nextCache.getContext).toHaveBeenCalledOnce();
    expect(getContext).toHaveBeenCalledOnce();
  });

  it("leaves context creation to initialization when only the canvas is installed", () => {
    const { canvas, getContext, setTransform } = createTransferredCanvas();
    const state = new WorkerState();
    state.canvas = canvas;
    state.dpr = 2;

    handleBaseMessage(state, "invalidateCache", {}, 10);
    handleBaseMessage(state, "invalidateCache", {}, 10);

    expect(state.ctx).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
    expect(setTransform).not.toHaveBeenCalled();
  });

  it("does not acquire a context before a canvas is installed", () => {
    const state = new WorkerState();

    expect(handleBaseMessage(state, "invalidateCache", {}, 10)).toBe(true);

    expect(state.canvas).toBeNull();
    expect(state.ctx).toBeNull();
  });
});
