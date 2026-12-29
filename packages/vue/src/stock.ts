import {
  defineComponent,
  getCurrentInstance,
  h,
  mergeProps,
  onMounted,
  onUnmounted,
  shallowRef,
  watch,
  type CSSProperties,
  type PropType,
} from "vue";
import type { DeepPartial, Viewport } from "@sixtyfold/core";
import {
  StockChart,
  type OHLCVData,
  type StockAppearanceOptions,
  type StockChartOptions,
  type StockChartStats,
} from "@sixtyfold/stock";
import {
  clearUnconsumedStatsOnce,
  hasStatsListener,
  hasViewport,
  type StatsListener,
} from "./shared.js";

/** Vue host for a Sixtyfold stock chart. */
export const SixtyfoldStockChart = defineComponent({
  name: "SixtyfoldStockChart",
  inheritAttrs: false,
  props: {
    options: Object as PropType<StockChartOptions>,
    data: Object as PropType<OHLCVData>,
    appearance: Object as PropType<DeepPartial<StockAppearanceOptions>>,
    viewport: Object as PropType<Partial<Viewport>>,
    /** Leave undefined to inherit the chart's configured `animated` default. */
    viewportAnimated: { type: Boolean, default: undefined },
    statsIntervalMs: Number,
    // Listener presence controls renderer work. Vue skips updates for declared
    // emit listeners, so stats listeners must be reactive props instead.
    onStats: [Function, Array] as PropType<StatsListener<StockChartStats>>,
    onStatsOnce: [Function, Array] as PropType<StatsListener<StockChartStats>>,
  },
  emits: {
    /** Fires once after initialization and the first successful prop batch; does not wait for paint. */
    ready: (_chart: StockChart) => true,
    /** Reports construction, reactive prop-installation, renderer, and overlay failures. */
    error: (_error: unknown) => true,
  },
  setup(props, { attrs, emit, expose }) {
    const canvas = shallowRef<HTMLCanvasElement | null>(null);
    const chart = shallowRef<StockChart | null>(null);
    const vm = getCurrentInstance();
    let ready = false;
    let readyNotified = false;
    let disposed = false;
    let rendererFailed = false;
    let appliedData: OHLCVData | undefined;
    let appliedAppearance: DeepPartial<StockAppearanceOptions> | undefined;
    let appliedViewport: Partial<Viewport> | undefined;
    let statsEnabled: boolean | undefined;
    let statsOnceConsumed = false;
    let statsInterval: number | undefined;
    let reportedRendererError: unknown;
    expose({ chart });

    const syncStatsCallback = (): void => {
      const instance = chart.value;
      if (!instance || disposed) return;
      const enabled =
        hasStatsListener(props.onStats) ||
        (hasStatsListener(props.onStatsOnce) && !statsOnceConsumed);
      if (enabled === statsEnabled && props.statsIntervalMs === statsInterval) return;
      statsEnabled = enabled;
      statsInterval = props.statsIntervalMs;
      // Native dispatch preserves current listeners, arrays, .once and Vue's
      // error handling even though stats is declared through listener props.
      instance.setStatsCallback(
        enabled
          ? (stats) => {
              if (disposed) return;
              const hadOnceListener = hasStatsListener(props.onStatsOnce);
              if (hadOnceListener) statsOnceConsumed = true;
              try {
                vm?.emit("stats", stats);
              } finally {
                if (!hadOnceListener && !statsOnceConsumed) {
                  clearUnconsumedStatsOnce(vm);
                }
                syncStatsCallback();
              }
            }
          : null,
        { intervalMs: props.statsIntervalMs },
      );
    };

    // Installs every reactive prop in a single engine update. Each dataset
    // object is applied at most once. Worker mode transfers its buffers;
    // identity tracking also prevents duplicate installs in main-thread mode.
    const applyReactiveProps = (): void => {
      const instance = chart.value;
      if (!ready || !instance || disposed || rendererFailed) return;
      try {
        instance.batch(() => {
          if (props.data && props.data !== appliedData) {
            instance.setData(props.data);
            appliedData = props.data;
            appliedViewport = undefined;
          }
          if (props.appearance && props.appearance !== appliedAppearance) {
            instance.updateAppearance(props.appearance);
            appliedAppearance = props.appearance;
          }
          if (hasViewport(props.viewport) && props.viewport !== appliedViewport) {
            instance.setViewport(props.viewport, { animated: props.viewportAnimated });
            appliedViewport = props.viewport;
          }
        });
      } catch (error) {
        if (!disposed && error !== reportedRendererError) emit("error", error);
        return;
      }
      if (!disposed && !rendererFailed && chart.value === instance && !readyNotified) {
        readyNotified = true;
        emit("ready", instance);
      }
    };

    onMounted(() => {
      if (!canvas.value) return;
      let instance: StockChart;
      try {
        instance = new StockChart(canvas.value, props.options ?? {});
      } catch (error) {
        if (!disposed) emit("error", error);
        return;
      }
      chart.value = instance;
      instance.setRendererErrorCallback((error) => {
        rendererFailed = true;
        reportedRendererError = error;
        if (!disposed) emit("error", error);
      });
      instance.setOverlayErrorCallback((error) => {
        if (!disposed) emit("error", error);
      });
      syncStatsCallback();
      void instance
        .initialize()
        .then(() => {
          if (disposed || chart.value !== instance) return;
          ready = true;
          applyReactiveProps();
        })
        .catch((error) => {
          if (!disposed && error !== reportedRendererError) emit("error", error);
        });
    });

    watch(
      () => [props.data, props.appearance, props.viewport, props.viewportAnimated] as const,
      () => applyReactiveProps(),
    );
    watch(
      () =>
        [
          hasStatsListener(props.onStats),
          hasStatsListener(props.onStatsOnce),
          props.statsIntervalMs,
        ] as const,
      () => syncStatsCallback(),
    );

    onUnmounted(() => {
      disposed = true;
      ready = false;
      chart.value?.destroy();
      chart.value = null;
    });

    return () =>
      h(
        "canvas",
        mergeProps(
          {
            "aria-label":
              props.options?.interactive === false ? "Stock chart" : "Interactive stock chart",
            role: props.options?.interactive === false ? "img" : "application",
            tabindex: props.options?.interactive === false ? undefined : 0,
          },
          attrs,
          {
            ref: canvas,
            style: [
              { display: "block", width: "100%", height: "100%" } satisfies CSSProperties,
              attrs.style,
            ],
          },
        ),
      );
  },
});
