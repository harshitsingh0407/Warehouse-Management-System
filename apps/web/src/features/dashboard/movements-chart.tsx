import { useId, useState } from 'react';
import type { DashboardMovementDay } from '@wms/shared';
import { Button } from '../../components/ui/button';
import { formatDay, formatTick, MOVEMENT_SERIES, niceScale } from './dashboard-math';

/**
 * Units moved per day, stacked by movement type (Phase 9, ADR-0027: hand-made SVG, no chart
 * library). How a bar chart is drawn, in four steps:
 *
 *   1. SCALE   value → pixels: y = baseline − value / top × plotHeight (niceScale picks `top`)
 *   2. BANDS   the width is split into one band per day; the bar sits in the band's middle,
 *              at most 24 px wide, so the leftover is air between the days
 *   3. STACK   each type's segment starts where the previous one ended, with a 2 px gap in
 *              the surface colour; only the top segment gets the 4 px rounded end
 *   4. LAYERS  gridlines under the bars, an invisible full-band rectangle on top of each day
 *              as the hover / keyboard target (bigger than the bar: easy to hit)
 *
 * Accessibility: a legend names every colour (identity is never colour alone), each day is
 * focusable and announces its numbers, and "Show table" gives the same data as a real table,
 * which also helps where the lighter colours have low contrast on white.
 */
const W = 720;
const H = 230;
const PAD = { top: 12, right: 8, bottom: 36, left: 40 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
const GAP = 2;
const RADIUS = 4;

const nf = new Intl.NumberFormat('en');
const total = (d: DashboardMovementDay) => MOVEMENT_SERIES.reduce((n, s) => n + d[s.type], 0);

/** A column segment whose top corners are rounded (the data end); square at the bottom. */
function roundedTop(x: number, y: number, w: number, h: number): string {
  const r = Math.min(RADIUS, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function MovementsChart({ days, today }: { days: DashboardMovementDay[]; today: string }) {
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const titleId = useId();

  const { top, ticks } = niceScale(Math.max(0, ...days.map(total)));
  const band = PLOT_W / Math.max(1, days.length);
  const barW = Math.min(24, band * 0.6);
  const y = (v: number) => PAD.top + PLOT_H - (v / top) * PLOT_H;
  const grandTotal = days.reduce((n, d) => n + total(d), 0);
  const hovered = active === null ? undefined : days[active];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="Legend">
          {MOVEMENT_SERIES.map((s) => (
            <li key={s.type} className="flex items-center gap-1.5">
              <span
                className="inline-block size-2.5 rounded-sm"
                style={{ background: s.color }}
                aria-hidden
              />
              {s.label}
            </li>
          ))}
        </ul>
        <Button variant="secondary" size="sm" onClick={() => setShowTable((v) => !v)}>
          {showTable ? 'Show chart' : 'Show table'}
        </Button>
      </div>

      {showTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Units moved per day and type</caption>
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3 font-medium">Day</th>
                {MOVEMENT_SERIES.map((s) => (
                  <th key={s.type} className="px-2 py-1 text-right font-medium">
                    {s.label}
                  </th>
                ))}
                <th className="py-1 pl-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...days].reverse().map((d) => (
                <tr key={d.date} className="border-t border-slate-100">
                  <td className="py-1 pr-3">
                    {formatDay(d.date)}
                    {d.date === today && <span className="ml-1 text-xs text-slate-500">today</span>}
                  </td>
                  {MOVEMENT_SERIES.map((s) => (
                    <td key={s.type} className="px-2 py-1 text-right">
                      {nf.format(d[s.type])}
                    </td>
                  ))}
                  <td className="py-1 pl-2 text-right font-medium">{nf.format(total(d))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-full"
            role="group"
            aria-labelledby={titleId}
          >
            <title id={titleId}>
              {`Units moved per day, last ${days.length} days: ${nf.format(grandTotal)} in total`}
            </title>

            {/* Gridlines + y-axis ticks (recessive: hairline, light grey) */}
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={y(t)}
                  y2={y(t)}
                  stroke={t === 0 ? '#c2c2c2' : '#e7e7e7'}
                  strokeWidth={1}
                />
                <text
                  x={PAD.left - 6}
                  y={y(t)}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className="fill-slate-500 text-[11px] tabular-nums"
                >
                  {formatTick(t)}
                </text>
              </g>
            ))}

            {days.map((d, i) => {
              const x = PAD.left + i * band + (band - barW) / 2;
              const present = MOVEMENT_SERIES.filter((s) => d[s.type] > 0);
              let base = 0;
              return (
                <g key={d.date} opacity={active === null || active === i ? 1 : 0.45}>
                  {present.map((s, k) => {
                    const v = d[s.type];
                    const yTop = y(base + v);
                    const yBottom = y(base);
                    base += v;
                    const isTop = k === present.length - 1;
                    // The 2 px surface gap: every segment but the bottom one starts 2 px higher.
                    const h = Math.max(1, yBottom - yTop - (k > 0 ? GAP : 0));
                    return isTop ? (
                      <path key={s.type} d={roundedTop(x, yTop, barW, h)} fill={s.color} />
                    ) : (
                      <rect key={s.type} x={x} y={yTop} width={barW} height={h} fill={s.color} />
                    );
                  })}
                  {/* x-axis label: weekday over day number; today in bold */}
                  <text
                    x={x + barW / 2}
                    y={H - PAD.bottom + 14}
                    textAnchor="middle"
                    className={`text-[10px] ${d.date === today ? 'fill-slate-900 font-semibold' : 'fill-slate-500'}`}
                  >
                    {d.date === today ? 'Today' : formatDay(d.date).slice(0, 3)}
                  </text>
                  <text
                    x={x + barW / 2}
                    y={H - PAD.bottom + 27}
                    textAnchor="middle"
                    className="fill-slate-500 text-[10px] tabular-nums"
                  >
                    {Number(d.date.slice(8))}
                  </text>
                  {/* Hover / focus target: the whole band, taller and wider than the bar. */}
                  <rect
                    x={PAD.left + i * band}
                    y={PAD.top}
                    width={band}
                    height={PLOT_H}
                    fill="transparent"
                    tabIndex={0}
                    role="img"
                    aria-label={`${formatDay(d.date, 'long')}: ${nf.format(total(d))} units. ${MOVEMENT_SERIES.map((s) => `${s.label} ${nf.format(d[s.type])}`).join(', ')}.`}
                    className="cursor-default outline-none focus-visible:stroke-blue-600 focus-visible:stroke-2"
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                  />
                </g>
              );
            })}
          </svg>

          {hovered && active !== null && (
            <div
              role="presentation"
              className="pointer-events-none absolute top-0 z-10 w-44 rounded-md bg-white p-2.5 text-xs shadow-lg ring-1 ring-slate-200"
              style={{
                // Beside the hovered day, flipped to the left in the right half of the chart.
                left: `${((PAD.left + (active + 0.5) * band) / W) * 100}%`,
                transform: `translateX(${active < days.length / 2 ? '12px' : 'calc(-100% - 12px)'})`,
              }}
            >
              <p className="mb-1 font-semibold text-slate-900">{formatDay(hovered.date)}</p>
              <ul className="space-y-0.5">
                {MOVEMENT_SERIES.map((s) => (
                  <li key={s.type} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-600">
                      <span
                        className="inline-block size-2 rounded-sm"
                        style={{ background: s.color }}
                        aria-hidden
                      />
                      {s.label}
                    </span>
                    <span className="tabular-nums text-slate-900">
                      {nf.format(hovered[s.type])}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 flex justify-between border-t border-slate-100 pt-1 font-medium text-slate-900">
                <span>Total</span>
                <span className="tabular-nums">{nf.format(total(hovered))}</span>
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
