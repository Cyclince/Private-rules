/**
 * Tiny hand-drawn SVG charts for the overview cards (design r3 §2).
 * No chart library: a stacked bar is a handful of <rect>s in a 100x8 viewBox,
 * so it scales fluidly without re-rendering on resize.
 */

export type ChartSegment = {
  key: string;
  label: string;
  value: number;
  color: string;
};

function percent(value: number, total: number): number {
  if (!Number.isFinite(value) || value <= 0 || total <= 0) return 0;
  return (value / total) * 100;
}

export function chartAriaLabel(segments: readonly ChartSegment[]): string {
  return segments
    .filter((segment) => segment.value > 0)
    .map((segment) => `${segment.label} ${segment.value}`)
    .join('，');
}

/** Fluid stacked bar with a text alternative for every segment. */
export function StackedBar({
  segments,
  ariaLabel,
  height = 8,
  testId,
}: {
  segments: readonly ChartSegment[];
  ariaLabel?: string;
  height?: number;
  testId?: string;
}) {
  const visible = segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  const label = ariaLabel ?? chartAriaLabel(segments);
  let offset = 0;
  return (
    <svg
      data-testid={testId}
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      style={{ height }}
      className="block w-full overflow-hidden rounded-full bg-surface-muted"
    >
      <title>{label}</title>
      {total > 0
        ? visible.map((segment) => {
            const width = percent(segment.value, total);
            const x = offset;
            offset += width;
            return <rect key={segment.key} x={x} y={0} width={width} height={8} fill={segment.color} />;
          })
        : null}
    </svg>
  );
}

export type BarRowItem = {
  id: string;
  label: string;
  value: number;
  hint?: string;
  emoji?: string;
  color?: string;
};

/**
 * Horizontal bar rows. The numeric value and label are real text next to each bar,
 * so the chart is readable with images/SVG ignored and by screen readers.
 */
export function BarRows({
  rows,
  unitLabel,
  emptyLabel,
  testId,
  onRowClick,
}: {
  rows: readonly BarRowItem[];
  unitLabel: (value: number) => string;
  emptyLabel: string;
  testId?: string;
  onRowClick?: (row: BarRowItem) => void;
}) {
  if (rows.length === 0) return <p className="text-sm text-text-muted">{emptyLabel}</p>;
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {rows.map((row) => {
        const width = percent(row.value, max);
        const label = `${row.label} ${unitLabel(row.value)}`;
        const content = (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              {row.emoji ? <span aria-hidden="true">{row.emoji}</span> : null}
              <span className="min-w-0 truncate">{row.label}</span>
            </span>
            <svg
              viewBox="0 0 100 8"
              preserveAspectRatio="none"
              aria-hidden="true"
              style={{ height: 8 }}
              className="block w-full overflow-hidden rounded-full bg-surface-muted"
            >
              <title>{label}</title>
              <rect x={0} y={0} width={width} height={8} fill={row.color ?? 'var(--primary)'} />
            </svg>
            <span className="text-right font-medium tabular-nums text-text">{unitLabel(row.value)}</span>
          </>
        );
        const className =
          'grid w-full grid-cols-[minmax(3.5rem,1fr)_minmax(3rem,2fr)_auto] items-center gap-2 text-left text-xs text-text-muted';
        return onRowClick ? (
          <button
            key={row.id}
            type="button"
            data-testid={`overview-bar-${row.id}`}
            onClick={() => onRowClick(row)}
            className={`${className} cursor-pointer rounded-[var(--radius-sm)] px-1 py-0.5 hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-primary`}
          >
            {content}
          </button>
        ) : (
          <div key={row.id} data-testid={`overview-bar-${row.id}`} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}

/** Small legend chip used by the stacked rule-scale card. */
export function ChartLegend({ items }: { items: ReadonlyArray<{ key: string; label: string; color: string }> }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
      {items.map((item) => (
        <li key={item.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Small line chart for the pull-activity card. Values are drawn in a fixed
 * 100×32 viewBox with a non-scaling stroke, so it scales to any card width.
 * The numbers are also rendered beside the chart (see `OverviewGrid`), which is
 * the text alternative for screen readers and for SVG-less rendering.
 */
export function LineChart({
  values,
  labels,
  ariaLabel,
  testId,
  height = 48,
}: {
  values: readonly number[];
  labels?: readonly string[];
  ariaLabel: string;
  testId?: string;
  height?: number;
}) {
  const width = 100;
  const chartHeight = 32;
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((value, index) => {
    const x = values.length > 1 ? index * step : width / 2;
    const y = chartHeight - (Math.max(0, value) / max) * chartHeight;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <svg
        viewBox={`0 0 ${width} ${chartHeight}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
        style={{ height }}
        className="block w-full overflow-visible"
      >
        <title>{ariaLabel}</title>
        <line
          x1={0}
          y1={chartHeight}
          x2={width}
          y2={chartHeight}
          stroke="var(--border)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={points.join(' ')}
          fill="none"
          stroke="var(--primary)"
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {values.map((value, index) => (
          <circle
            key={index}
            cx={values.length > 1 ? index * step : width / 2}
            cy={chartHeight - (Math.max(0, value) / max) * chartHeight}
            r={1.4}
            fill="var(--primary)"
            vectorEffect="non-scaling-stroke"
          >
            <title>{`${labels?.[index] ?? index + 1}: ${value}`}</title>
          </circle>
        ))}
      </svg>
      {labels && labels.length > 0 ? (
        <div className="flex justify-between text-[10px] text-text-muted">
          <span>{labels[0]}</span>
          {labels.length > 2 ? <span>{labels[Math.floor(labels.length / 2)]}</span> : null}
          <span>{labels[labels.length - 1]}</span>
        </div>
      ) : null}
    </div>
  );
}
