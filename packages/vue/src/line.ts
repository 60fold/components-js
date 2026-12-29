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
  LineChart,
  type LineAppearanceOptions,
  type LineChartOptions,
  type LineChartStats,
  type LineDataUpdateOptions,
  type SeriesVisibilityChangeEvent,
} from "@sixtyfold/line";
import {
  clearUnconsumedStatsOnce,
  hasStatsListener,
  hasViewport,
  installLineData,
  type LineData,
  type StatsListener,
} from "./shared.js";

/** Vue host for a Sixtyfold line chart. The component is SSR-safe and emits the underlying chart on readiness. */
export const SixtyfoldLineChart = defineComponent({
  name: "SixtyfoldLineChart",
  inheritAttrs: false,
  props: {
    options: Object as PropType<LineChartOptions>,
    data: Object as PropType<LineData>,
    dataUpdateOptions: Object as PropType<LineDataUpdateOptions>,
    appearance: Object as PropType<DeepPartial<LineAppearanceOptions>>,
    viewport: Object as PropType<Partial<Viewport>>,
    /** Leave undefined to inherit the chart's configured `animated` default. */
    viewportAnimated: { type: Boolean, default: undefined },
    statsIntervalMs: Number,
    // Listener presence controls renderer work. Vue skips updates for declared
    // emit listeners, so stats listeners must be reactive props instead.
    onStats: [Function, Array] as PropType<StatsListener<LineChartStats>>,
    onStatsOnce: [Function, Array] as PropType<StatsListener<LineChartStats>>,
  },
  emits: {
    /** Fires once after initialization and the first successful prop batch; does not wait for paint. */
    ready: (_chart: LineChart) => true,
    /** Reports construction, reactive prop-installation, renderer, and overlay failures. */
    error: (_error: unknown) => true,
    seriesVisibilityChange: (_event: SeriesVisibilityChangeEvent) => true,
  },
  setup(props, { attrs, emit, expose }) {
    const canvas = shallowRef<HTMLCanvasElement | null>(null);
    const chart = shallowRef<LineChart | null>(null);
    const vm = getCurrentInstance();
    let ready = false;
    let readyNotified = false;
    let disposed = false;
    let rendererFailed = false;
    let appliedData: LineData | undefined;
    let appliedAppearance: DeepPartial<LineAppearanceOptions> | undefined;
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
            installLineData(instance, props.data, props.dataUpdateOptions);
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
      let instance: LineChart;
      try {
        instance = new LineChart(canvas.value, props.options ?? {});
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
      instance.setSeriesVisibilityCallback((event) => {
        if (!disposed) emit("seriesVisibilityChange", event);
      });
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
      () =>
        [
          props.data,
          props.dataUpdateOptions,
          props.appearance,
          props.viewport,
          props.viewportAnimated,
        ] as const,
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
            "aria-label": props.options?.interactive === false ? "Chart" : "Interactive chart",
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
