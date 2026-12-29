import { useEffect, useMemo, useState } from 'react';
import type { SessionEvent } from '@shared/events';
import { api } from '../api';
import { useApp } from '../state/store';
import { sessionStats } from '../state/selectors';
import { byEngine, routeSwitches } from '../state/metrics';
import { ago, duration, ENGINE_COLOR, ENGINE_LABEL, money, tokens } from '../components/format';

/** Totals across sessions. Loads every session's events when opened. */
export function MetricsScreen() {
  const sessions = useApp((s) => s.sessions);
  const battery = useApp((s) => s.system.battery);
  const router = useApp((s) => s.router);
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

  const engines = useMemo(() => byEngine(sessions, events), [sessions, events]);
  const switches = useMemo(() => routeSwitches(sessions, events), [sessions, events]);
  const rows = useMemo(
    () => sessions.map((s) => ({ meta: s, stats: sessionStats(events[s.id] ?? []) })),
    [sessions, events],
  );
  const total = engines.reduce(
    (t, r) => ({
      input: t.input + r.inputTokens,
      output: t.output + r.outputTokens,
      cost: t.cost + r.costUsd,
      time: t.time + r.durationMs,
      tools: t.tools + r.toolCalls,
    }),
    { input: 0, output: 0, cost: 0, time: 0, tools: 0 },
  );
  const local = engines.find((e) => e.key === 'qwen');

  return (
    <div className="metrics" data-testid="screen-metrics">
      <h1>Metrics</h1>
      <div className="kpis">
        <Kpi id="metric-sessions" label="Sessions" value={String(sessions.length)} />
        <Kpi id="metric-tokens" label="Tokens in / out" value={`${tokens(total.input)} / ${tokens(total.output)}`} />
        <Kpi id="metric-cost" label="Reported cost" value={money(total.cost)} />
        <Kpi id="metric-time" label="Agent time" value={duration(total.time)} />
        <Kpi id="metric-local" label="Work on the local model" value={local ? `${local.turns} turns` : 'none'} />
        {battery && (
          <Kpi
            id="metric-battery"
            label="Battery"
            value={`${battery.percent}%${battery.charging ? ' (charging)' : battery.drainW ? ` · ${battery.drainW.toFixed(0)} W` : ''}`}
          />
        )}
        {router.snapshot && (
          <Kpi
            id="metric-route"
            label="Route now"
            value={router.snapshot.backend === 'cloud' ? `Cloud · ${router.snapshot.latencyMs ?? '?'} ms` : 'Local'}
          />
        )}
      </div>

      <section className="panel">
        <h2>By engine</h2>
        <div className="table-wrap">
          <table data-testid="metric-engines">
            <thead>
              <tr>
                <th>Engine</th>
                <th>Sessions</th>
                <th>Turns</th>
                <th>Tokens in / out</th>
                <th>Cost</th>
                <th>Time</th>
                <th>Tool calls</th>
              </tr>
            </thead>
            <tbody>
              {engines.map((e) => (
                <tr key={e.key}>
                  <td>
                    <span className="dot" style={{ background: ENGINE_COLOR[e.key] }} /> {ENGINE_LABEL[e.key]}
                  </td>
                  <td>{e.sessions}</td>
                  <td>{e.turns}</td>
                  <td>
                    {tokens(e.inputTokens)} / {tokens(e.outputTokens)}
                  </td>
                  <td>{money(e.costUsd)}</td>
                  <td>{duration(e.durationMs)}</td>
                  <td>{e.toolCalls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Route switches (Auto mode)</h2>
        {switches.length === 0 ? (
          <p className="muted">No switches yet.</p>
        ) : (
          <ul className="switch-list" data-testid="metric-switches">
            {switches.slice(0, 50).map((s) => (
              <li key={`${s.sessionId}-${s.ts}`}>
                <span className={s.backend === 'local' ? 'ok' : ''}>
                  {s.backend === 'local' ? 'To local' : 'To cloud'}
                </span>{' '}
                <span className="muted">
                  {ago(s.ts)} · {s.title}
                </span>{' '}
                — {s.reason}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>Sessions</h2>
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
      </section>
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
