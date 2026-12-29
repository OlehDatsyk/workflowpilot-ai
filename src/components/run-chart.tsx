'use client';

import { useState } from 'react';

export type Day = { day: string; succeeded: number; withErrors: number; failed: number };
const SERIES = [
  { key: 'succeeded', label: 'Succeeded', color: 'var(--series-ok)' },
  { key: 'withErrors', label: 'Finished with errors', color: 'var(--series-warn)' },
  { key: 'failed', label: 'Failed', color: 'var(--series-bad)' },
] as const;

const label = (day: string) =>
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
const niceMax = (max: number) => {
  if (max <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 10].map((m) => m * power).find((m) => m >= max)!;
};

export function RunChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = niceMax(Math.max(...days.map((d) => d.succeeded + d.withErrors + d.failed)));
  const every = Math.ceil(days.length / 7);
  const shown = active === null ? null : days[active];
  return (
    <figure>
      <figcaption className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {SERIES.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <span className="size-3 rounded-[2px]" style={{ background: s.color }} aria-hidden />
              {s.label}
              {shown && <strong className="tabular-nums">{shown[s.key]}</strong>}
            </li>
          ))}
        </ul>
        <span className="text-sm text-muted">{shown ? label(shown.day) : 'Runs per day (UTC)'}</span>
      </figcaption>
      <div className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2">
        <div
          className="flex h-44 flex-col justify-between text-right text-xs text-muted tabular-nums"
          aria-hidden
        >
          {[top, top / 2, 0].map((v) => (
            <span key={v} className="-my-2">
              {v}
            </span>
          ))}
        </div>
        <div className="relative h-44 border-b border-line-strong" onMouseLeave={() => setActive(null)}>
          <div className="absolute inset-x-0 top-0 border-t border-line" />
          <div className="absolute inset-x-0 top-1/2 border-t border-line" />
          <div className="relative flex h-full items-end" aria-hidden>
            {days.map((day, i) => (
              <div
                key={day.day}
                onMouseEnter={() => setActive(i)}
                onClick={() => setActive(i)}
                className={`flex h-full min-w-0 flex-1 items-end justify-center px-px ${active === i ? 'bg-sunken' : ''}`}
              >
                <div className="flex h-full w-full max-w-6 flex-col-reverse gap-[2px]">
                  {SERIES.filter((s) => day[s.key] > 0).map((s, index, all) => (
                    <div
                      key={s.key}
                      className={index === all.length - 1 ? 'rounded-t-[4px]' : ''}
                      style={{ height: `${(day[s.key] / top) * 100}%`, background: s.color }}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <span />
        <div className="flex pt-1.5 text-xs text-muted" aria-hidden>
          {days.map((day, i) => (
            <span key={day.day} className="min-w-0 flex-1 text-center whitespace-nowrap">
              {i % every === 0 && <span className="-mx-6">{label(day.day)}</span>}
            </span>
          ))}
        </div>
      </div>
      <details className="mt-3 text-sm">
        <summary className="text-muted">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full text-left tabular-nums">
            <thead>
              <tr className="border-b border-line">
                {['Day', ...SERIES.map((s) => s.label)].map((h) => (
                  <th key={h} scope="col" className="py-1.5 pr-4 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.day} className="border-b border-line">
                  <th scope="row" className="py-1.5 pr-4 font-normal whitespace-nowrap">
                    {label(day.day)}
                  </th>
                  {SERIES.map((s) => (
                    <td key={s.key} className="pr-4">
                      {day[s.key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
