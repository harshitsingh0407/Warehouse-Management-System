# ADR-0027: Hand-made SVG chart instead of a chart library

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0011](0011-dependency-supply-chain-policy.md)

## Context

The dashboard has one chart: units moved per day for 14 days, stacked by movement type (received,
picked, shipped, moved, adjusted). Chart libraries (Recharts, Chart.js, ECharts, Nivo) can draw it
in a few lines, but each adds 50–250 kB to the browser download and a tree of dependencies that
our supply-chain policy must review.

## Options considered

1. **A chart library**: fast to start; many chart types; but a large dependency for one chart,
   styling that fights our design tokens, and accessibility that varies by library.
2. **Hand-made SVG in React**: about 250 lines; a stacked bar chart is rectangles, a scale and
   text; full control over colours, spacing, keyboard focus and the table view.

## Decision

Option 2: `features/dashboard/movements-chart.tsx`, with the maths in `dashboard-math.ts`
(unit-tested):

- `niceScale(max)` picks round tick values (0, 20, 40, 60, 80); `formatTick` shortens 1,200 to 1.2k.
- A fixed colour per movement type, in a fixed order, from a palette checked for colour-blind
  separation (Received blue, Picked orange, Shipped green, Moved amber, Adjusted pink). Colour
  follows the type, never its position.
- Thin bars (at most 24 px), 4 px rounded tops, a 2 px gap between stacked segments, a hairline
  grid, a legend.
- Each day has a **full-height invisible hit area** that is focusable: hover or Tab shows a
  tooltip with the day's numbers; screen readers get an `aria-label` per day.
- A **Show table** toggle renders the same data as a table, so no number depends on colour or on
  seeing the chart.

## Consequences

- Good: zero new dependencies; the whole dashboard chunk is 19 kB (6.6 kB gzipped), loaded only
  on the dashboard; the chart matches the app exactly; accessible by construction.
- Trade-off: every new chart type (line, donut, heat map) is our own work. When Phase 10+ needs
  several new types, revisit: a small library such as uPlot or visx, loaded lazily, is the
  next step.
