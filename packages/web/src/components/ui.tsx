import type { ReactNode } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { cn } from '@/lib/cn.ts';

/**
 * The handful of primitives this dashboard needs, in the shadcn style on Base
 * UI.
 *
 * Base UI composes with a `render` prop, **not** `asChild`. That difference
 * bites exactly once per project, at the first component that needs to borrow
 * a child's element, so it is worth stating here where it will be read.
 */

export function Card({
  title,
  description,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'rounded-xl border border-line bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,.04)]',
        className,
      )}
    >
      {title === undefined ? null : (
        <header className="mb-3">
          <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
          {description === undefined ? null : (
            <p className="mt-1 text-xs text-muted">{description}</p>
          )}
        </header>
      )}
      {children}
    </section>
  );
}

/**
 * A statistic and its interval, rendered together.
 *
 * There is no variant that renders a bare value. A point estimate without its
 * interval is the thing this project exists to stop publishing, so the props
 * are a union: either pass `interval`, or pass `intervalOmitted` saying why
 * there is none. Omitting both does not compile.
 *
 * `intervalOmitted` is rendered, not swallowed. A reader sees "no interval —
 * a recorded duration" in the slot where an interval would go, which is the
 * difference between a stated absence and a silent one. Making the escape
 * hatch visible is what stops it from becoming the default.
 */
type StatProps = {
  label: string;
  value: string;
  note?: string;
  tone?: 'neutral' | 'good' | 'warn' | 'bad';
} & ({ interval: string; intervalOmitted?: never } | { interval?: never; intervalOmitted: string });

export function Stat({
  label,
  value,
  interval,
  intervalOmitted,
  note,
  tone = 'neutral',
}: StatProps) {
  const toneClass =
    tone === 'good'
      ? 'text-good'
      : tone === 'warn'
        ? 'text-warn'
        : tone === 'bad'
          ? 'text-bad'
          : 'text-ink';
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn('tabular mt-1 text-2xl font-semibold tracking-tight', toneClass)}>
        {value}
      </div>
      {interval === undefined ? (
        <div className="mt-0.5 text-xs text-muted/70 italic">no interval — {intervalOmitted}</div>
      ) : (
        <div className="tabular mt-0.5 text-xs text-muted">{interval}</div>
      )}
      {note === undefined ? null : <div className="mt-1 text-xs text-muted">{note}</div>}
    </div>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'good' | 'warn' | 'bad';
}) {
  const classes = {
    neutral: 'bg-line/60 text-ink',
    good: 'bg-good/12 text-good',
    warn: 'bg-warn/15 text-warn',
    bad: 'bg-bad/12 text-bad',
  }[tone];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium',
        classes,
      )}
    >
      {children}
    </span>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  );
}

export function Th({
  children,
  align = 'start',
}: {
  children?: ReactNode;
  align?: 'start' | 'end';
}) {
  return (
    <th
      className={cn(
        'border-b border-line pb-2 text-xs font-medium text-muted',
        align === 'end' ? 'text-end' : 'text-start',
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  align = 'start',
  className,
}: {
  children: ReactNode;
  align?: 'start' | 'end';
  className?: string;
}) {
  return (
    <td
      className={cn(
        'border-b border-line/70 py-2',
        align === 'end' ? 'tabular text-end' : 'text-start',
        className,
      )}
    >
      {children}
    </td>
  );
}

/** A value that is not measured yet, said plainly rather than shown as a dash. */
export function Pending({ what = 'not run yet' }: { what?: string }) {
  return <span className="text-xs text-muted italic">{what}</span>;
}

export function Hint({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        // Base UI uses `render`, not `asChild`.
        render={<span className="cursor-help underline decoration-dotted underline-offset-2" />}
      >
        {label}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6}>
          <Tooltip.Popup className="max-w-xs rounded-lg bg-ink px-3 py-2 text-xs leading-relaxed text-white shadow-lg">
            {children}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function PageHeader({
  title,
  lede,
  children,
}: {
  title: string;
  lede?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="mb-6">
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {lede === undefined ? null : (
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">{lede}</p>
      )}
      {children}
    </header>
  );
}
