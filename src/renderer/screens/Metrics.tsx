import { useEffect, useMemo, useState } from 'react';
import type { SessionEvent } from '@shared/events';
import { api } from '../api';
import { useApp } from '../state/store';
import { sessionStats } from '../state/selectors';
import { duration, ENGINE_LABEL, money, tokens } from '../components/format';

/** Totals across sessions. Loads every session's events once when opened. */
export function MetricsScreen() {
  const sessions = useApp((s) => s.sessions);
  const [events, setEvents] = useState<Record<string, SessionEvent[]>>({});

  useEffect(() => {
    let cancelled = false;
    void Promise.all(sessions.map(async (s) => [s.id, await api.sessions.events(s.id)] as const)).then((pairs) => {
      if (!cancelled) setEvents(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
  }, [sessions]);

  const rows = useMemo(
    () => sessions.map((s) => ({ meta: s, stats: sessionStats(events[s.id] ?? []) })),
    [sessions, events],
  );
  const total = rows.reduce(
    (t, r) => ({
      input: t.input + r.stats.inputTokens,
      output: t.output + r.stats.outputTokens,
      cost: t.cost + r.stats.costUsd,
      time: t.time + r.stats.durationMs,
      tools: t.tools + r.stats.toolCalls,
    }),
    { input: 0, output: 0, cost: 0, time: 0, tools: 0 },
  );

  return (
    <div className="metrics" data-testid="screen-metrics">
      <h1>Metrics</h1>
      <div className="kpis">
        <Kpi id="metric-sessions" label="Sessions" value={String(sessions.length)} />
        <Kpi id="metric-tokens" label="Tokens in / out" value={`${tokens(total.input)} / ${tokens(total.output)}`} />
        <Kpi id="metric-cost" label="Reported cost" value={money(total.cost)} />
        <Kpi id="metric-time" label="Agent time" value={duration(total.time)} />
        <Kpi id="metric-tools" label="Tool calls" value={String(total.tools)} />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Session</th>
              <th>Engine</th>
              <th>Status</th>
              <th>Turns</th>
              <th>Tokens in / out</th>
              <th>Cost</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ meta, stats }) => (
              <tr key={meta.id}>
                <td>{meta.title}</td>
                <td>{meta.mode === 'auto' ? 'Auto' : ENGINE_LABEL[meta.engine]}</td>
                <td>{meta.status}</td>
                <td>{stats.turns}</td>
                <td>
                  {tokens(stats.inputTokens)} / {tokens(stats.outputTokens)}
                </td>
                <td>{money(stats.costUsd)}</td>
                <td>{duration(stats.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Kpi({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div className="kpi" data-testid={id}>
      <span className="muted small">{label}</span>
      <span className="kpi-value">{value}</span>
    </div>
  );
}
