# Changelog

## 1.0.4 (2026-12-29)

[Release notes and benchmarks](docs/releases/1.0.4.md) · Changes since 1.0.3.
No changes to public API signatures.

### Fixes

- Keep off-screen extrema out of Line auto-scaling at partial bucket edges,
  including range series and wrapped streams.
- Apply viewport updates against replacement data in both rendering modes.
  Reapply a controlled viewport when any framework adapter replaces its data.
- Refresh tooltip values under a stationary pointer when the series changes.
  Reset the preview, viewport, and sample counts when starting a new stream.
- Honor axis formats on compressed Stock time scales. Format calendar
  boundaries in the requested time zone and handle pre-epoch milliseconds.
- Rescale cached plots when browser zoom changes the pixel ratio without
  changing the physical canvas size. Avoid resetting unchanged dimensions.
- Keep valid volume in Stock aggregates with missing volume samples. Handle
  empty CSV input, whitespace-only rows, and empty batches correctly.
- Prevent stale overlay downloads from overwriting newer appearance settings.
  Clean up failed worker initialization and handle falsy renderer errors.
- Clear old plot and overlay pixels when using translucent backgrounds or
  images that leave part of the canvas uncovered.
- Render a complete static chart in SSR even when animation is requested.

### Performance

- Update Line streaming summaries in place, revisiting partial buckets and
  periodically dropping expired summaries. Reserve space for growth when
  building a full ring. If a batch evicts required samples, the renderer
  rebuilds the hierarchy in the background.
- Build static Line LOD hierarchies with two scans of the samples instead of
  six: the coarsest and finest summary levels read the samples, and each level
  between them folds the level below wherever it holds no gap. Show the
  coarse level first, yield between expensive series, and publish the
  remaining levels together as soon as they are ready.
- Summarize gap-free adaptive presentation columns without run bookkeeping, and
  search column boundaries once for all series that share the X column.
- Reuse number and date formatters for Core price, volume, and tooltip-title
  labels instead of constructing one per label.
- Track Stock streaming price bounds incrementally and avoid copying a
  contiguous history before it wraps. Reduce work per aggregated candle.
- Stop idle frame loops, including two seconds of redundant startup draws,
  and avoid duplicate frames on resize and SSR. Enabling statistics wakes
  an idle chart once. Line reports the end of a reveal even when throttled.
- Stroke long opaque Line series in pieces of 64 segments that share their end
  vertices, which Canvas2D rasterizes faster than one long stroke. Anti-aliasing
  where two pieces meet can differ slightly from a single stroke; translucent
  and short lines are unchanged.

### Developer tooling

- Adjust the Line package and browser-runtime gzip budgets for the additional
  streaming and presentation logic.
- Refresh the local MCP catalog and clarify the ordered X input expected by Line.
- Give omitted Line source files stable names in production source maps so
  Vite consumers no longer report missing files from the build workspace.
- Allow up to six minutes for a published package to appear in the registry.
  Checking for propagation never repeats an accepted publish.

## 1.0.3 (2026-12-12)

Changes since 1.0.2. No public API or chart rendering changes.

### Licensing

- Release all eleven public packages, including the local MCP server, under
  the MIT License. Personal and commercial use are free. Keep the copyright
  and permission notices with copies or substantial portions of the software.
- Update the MCP API catalog and the `sixtyfold://guides/licensing` resource
  to describe MIT use and redistribution. Earlier releases retain their own
  license terms.

## 1.0.2 (2026-11-01)

Changes since 1.0.1. No public API changes.

### Fixes

- Keep Line and Stock worker charts rendering in Firefox 159 after visibility or
  focus changes and resizing. Reuse the primary Canvas2D context during cache
  invalidation while preserving disposable-cache rebuilding, pixel-ratio
  transforms, and animation cleanup.

### Developer tooling

- Add Line and Stock worker regression coverage for repeated cache invalidation,
  resize, visibility changes, and continued interaction.
- Release all eleven public packages at 1.0.2 and refresh the versioned MCP API
  catalog. Packages without the renderer fix receive version and dependency
  alignment.

## 1.0.1 (2026-10-18)

Changes since 1.0.0.

### Security

- Ignore `__proto__`, `constructor`, and `prototype` fields when recursively
  merging chart configuration, including labels and series appearance, to prevent
  prototype pollution from malicious configuration objects.

### Fixes

- Preserve scalar and bulk streaming order across chart batches, snapshot queued
  line samples, and keep chronological data intact after ring-buffer wrap.
- Let Line and Stock LOD hierarchies complete during continuous streaming without
  publishing incomplete levels or retaining stale work after a reset.
- Update line streaming bounds incrementally while retaining correct extrema,
  including stacked series and wrapped buffers.
- Preserve stock market-time viewports when incoming candles change the observed
  cadence, and keep batched range controls and notifications in order.
- Cancel obsolete viewport animations when replacing data or resetting streaming.
- Retain React charts across React 19.2+ `Activity` visibility changes while still
  destroying charts unmounted behind Suspense in React 18 and earlier React 19.
- Make adapter readiness and prop-error recovery consistent; prevent Solid error
  handler loops and update Vue/Svelte `dataUpdateOptions` reactively.
- Stop unnecessary Vue and Angular stats collection when no listener can receive
  events, including consumed Vue `.once` listeners and closed Angular subjects.
- Forward line marker options and stock market-time and price-marker options to
  the SSR renderers.

### Upgrade notes

- Line streaming dimensions must be positive integers and timestamps must be
  finite. Stock streaming requires finite, strictly increasing timestamps and
  aligned OHLCV columns. Invalid appends are rejected before flushing queued
  samples or transferring buffers. See the [Line](./packages/line/README.md#streaming)
  and [Stock](./packages/stock/README.md#streaming) streaming contracts.
- Adapter ready callbacks run after initialization and the first successful prop
  installation, not after a painted frame. Corrected props can recover from a
  rejected installation; renderer failures require a remount.

### Developer tooling

- Align the versioned MCP API catalog and guidance with streaming, adapter
  lifecycle, readiness, and stats-listener behavior.
- Resolve sibling workspace package versions when preparing a single-package
  release.
