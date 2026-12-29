import { useMemo, useState } from 'react';
import type { SessionEvent } from '@shared/events';
import type { SessionMeta } from '@shared/sessions';
import { api, errorText } from '../api';
import { store, useApp } from '../state/store';
import { filesTouched, sessionStats, subagents, timeline, type TimelineItem } from '../state/selectors';
import { ago, duration, ENGINE_COLOR, ENGINE_LABEL, money, splitPath, tokens } from '../components/format';

const EMPTY: SessionEvent[] = [];

export function SessionsScreen() {
  const sessions = useApp((s) => s.sessions);
  const selectedId = useApp((s) => s.selectedId);
  const selected = sessions.find((s) => s.id === selectedId);
  const events = useApp((s) => (selectedId ? s.events[selectedId] : undefined)) ?? EMPTY;
  return (
    <div className="sessions" data-testid="screen-sessions">
      <SessionList sessions={sessions} selectedId={selectedId} />
      {selected ? (
        <>
          <SessionView meta={selected} events={events} />
          <Activity meta={selected} events={events} />
        </>
      ) : (
        <div className="empty-state">
          <p>No sessions yet.</p>
          <button className="btn primary" onClick={() => store.setView('dispatch')}>
            Dispatch a task
          </button>
        </div>
      )}
    </div>
  );
}

function SessionList({ sessions, selectedId }: { sessions: SessionMeta[]; selectedId?: string }) {
  return (
    <nav className="session-list" aria-label="Sessions" data-testid="session-list">
      <div className="section-label">Sessions</div>
      {sessions.map((s) => (
        <button
          key={s.id}
          className={`session-row${s.id === selectedId ? ' selected' : ''}`}
          data-testid="session-row"
          data-session-id={s.id}
          aria-current={s.id === selectedId ? 'true' : undefined}
          onClick={() => void store.select(s.id)}
        >
          <span className="row-title">
            <span className="dot" style={{ background: ENGINE_COLOR[s.mode === 'auto' ? 'auto' : s.engine] }} />
            {s.title}
          </span>
          <span className="row-meta">
            {s.mode === 'auto' ? 'Auto' : ENGINE_LABEL[s.engine]} · {s.status} · {ago(s.updatedAt)}
          </span>
        </button>
      ))}
    </nav>
  );
}

function SessionView({ meta, events }: { meta: SessionMeta; events: SessionEvent[] }) {
  const items = useMemo(() => timeline(events), [events]);
  const showDetails = useApp((s) => s.showDetails);
  const running = meta.status === 'running' || meta.status === 'queued';
  const [error, setError] = useState<string>();
  return (
    <main className="session-view" data-testid="session-view">
      <header className="session-header">
        <div>
          <h2>{meta.title}</h2>
          <div className="session-sub">
            <span className="badge" style={{ color: ENGINE_COLOR[meta.mode === 'auto' ? 'auto' : meta.engine] }}>
              {meta.mode === 'auto' ? 'Auto (Claude Code, local fallback)' : ENGINE_LABEL[meta.engine]}
            </span>
            <span className={`status status-${meta.status}`} data-testid="session-status">
              {meta.status}
            </span>
            <span>
              turn {meta.turns} · {meta.permission} · {meta.cwd}
            </span>
          </div>
        </div>
        <div className="header-actions">
          <label className="toggle">
            <input type="checkbox" checked={showDetails} onChange={() => store.toggleDetails()} /> Show details
          </label>
          {running && (
            <button
              className="btn"
              data-testid="btn-cancel"
              onClick={() => api.sessions.cancel(meta.id).catch((e: unknown) => setError(errorText(e)))}
            >
              Cancel
            </button>
          )}
          <button
            className="btn"
            disabled={running}
            title={running ? 'Cancel the session first' : 'Delete this session'}
            onClick={() =>
              api.sessions
                .remove(meta.id)
                .then(() => store.removeLocal(meta.id))
                .catch((e: unknown) => setError(errorText(e)))
            }
          >
            Delete
          </button>
        </div>
      </header>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      <div className="timeline" data-testid="timeline">
        {items.map((item) => (
          <TimelineEntry key={item.seq} item={item} showDetails={showDetails} />
        ))}
        {running && <div className="working">Working…</div>}
      </div>
      <Composer meta={meta} />
    </main>
  );
}

function TimelineEntry({ item, showDetails }: { item: TimelineItem; showDetails: boolean }) {
  switch (item.kind) {
    case 'prompt':
      return (
        <div className="tl-prompt" data-testid="tl-prompt">
          {item.text}
        </div>
      );
    case 'message':
      return (
        <div className="tl-message" data-testid="tl-message">
          {item.text}
        </div>
      );
    case 'thinking':
      return (
        <details className="tl-thinking" data-testid="tl-thinking">
          <summary>Thinking</summary>
          <div className="mono-block">{item.text}</div>
        </details>
      );
    case 'tool':
      return <ToolEntry item={item} showDetails={showDetails} />;
    case 'error':
      return (
        <div className="tl-error" data-testid="tl-error" role="alert">
          {item.message}
        </div>
      );
    case 'stalled':
      return (
        <div className="tl-stalled" data-testid="tl-stalled">
          No output for {duration(item.silentMs)}. The engine may be waiting or stuck; you can cancel it.
        </div>
      );
    case 'route':
      return (
        <div className={`tl-route ${item.backend}`} data-testid="tl-route" role="status">
          Switched to {item.backend === 'local' ? 'the local model' : 'Claude'}: {item.reason}
        </div>
      );
    case 'exit':
      return (
        <div className={`tl-exit ${item.status}`} data-testid="tl-exit" data-status={item.status}>
          {item.status === 'ok'
            ? 'Turn finished'
            : item.status === 'cancelled'
              ? 'Cancelled'
              : `Ended with an error${item.exitCode !== null ? ` (exit ${item.exitCode})` : ''}`}
          {item.message && item.status !== 'ok' && <div className="mono-block">{item.message}</div>}
        </div>
      );
    case 'diagnostic':
      return showDetails ? <div className={`tl-diagnostic ${item.level}`}>{item.text}</div> : null;
  }
}

function ToolEntry({ item, showDetails }: { item: Extract<TimelineItem, { kind: 'tool' }>; showDetails: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tl-tool ${item.status}`} data-testid="tl-tool" data-kind={item.toolKind}>
      <button className="tool-line" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-name kind-${item.toolKind}`}>{item.name}</span>
        <span className="tool-summary">{item.summary}</span>
        <span className="tool-result">
          {item.status === 'running'
            ? 'running'
            : item.status === 'ok'
              ? item.exitCode !== undefined
                ? `exit ${item.exitCode}`
                : 'done'
              : item.exitCode !== undefined
                ? `failed (exit ${item.exitCode})`
                : 'failed'}
        </span>
      </button>
      {open && item.output && <div className="mono-block">{item.output}</div>}
      {item.children.length > 0 && (
        <div className="tool-children">
          {item.children.map((c) => (
            <TimelineEntry key={c.seq} item={c} showDetails={showDetails} />
          ))}
        </div>
      )}
    </div>
  );
}

function Composer({ meta }: { meta: SessionMeta }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const running = meta.status === 'running' || meta.status === 'queued';
  const blocked = running
    ? 'Wait for the current turn to finish.'
    : !meta.engineSessionId
      ? 'This session cannot be continued: the engine never reported a session id.'
      : undefined;
  const send = () => {
    if (!text.trim() || blocked) return;
    setError(undefined);
    api.sessions
      .followUp(meta.id, text)
      .then(() => setText(''))
      .catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <div className="composer" data-testid="composer">
      <label htmlFor="composer-input" className="sr-only">
        Follow-up message
      </label>
      <textarea
        id="composer-input"
        data-testid="composer-input"
        rows={2}
        placeholder={blocked ?? 'Send a follow-up…  (Ctrl+Enter)'}
        value={text}
        disabled={Boolean(blocked)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
        }}
      />
      <div className="composer-bar">
        {error && <span className="inline-error">{error}</span>}
        <span className="spacer" />
        <button
          className="btn primary"
          data-testid="btn-send"
          disabled={Boolean(blocked) || !text.trim()}
          onClick={send}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function Activity({ meta, events }: { meta: SessionMeta; events: SessionEvent[] }) {
  const files = useMemo(() => filesTouched(events), [events]);
  const agents = useMemo(() => subagents(events), [events]);
  const stats = useMemo(() => sessionStats(events), [events]);
  const router = useApp((s) => s.router);
  return (
    <aside className="activity" aria-label="Live activity" data-testid="activity">
      {meta.mode === 'auto' && (
        <section className="panel" data-testid="panel-route">
          <h3>Route</h3>
          {router.running && router.snapshot ? (
            <div className={`route-now ${router.snapshot.backend}`}>
              {router.snapshot.backend === 'cloud' ? 'Claude (cloud)' : 'Local model'}
              {router.snapshot.latencyMs !== null && <span> · {router.snapshot.latencyMs} ms</span>}
              <div className="muted">{router.snapshot.reason}</div>
            </div>
          ) : (
            <div className="muted">{router.error ?? 'Router not running'}</div>
          )}
        </section>
      )}
      <section className="panel" data-testid="panel-subagents">
        <h3>
          Subagents <span className="muted">{agents.length || ''}</span>
        </h3>
        {agents.length === 0 && <div className="muted">None</div>}
        {agents.map((a) => (
          <div
            key={a.agentId}
            className="subagent-row"
            data-testid="subagent-row"
            data-agent-id={a.agentId}
            data-state={a.state}
          >
            <div className="row-split">
              <span>{a.description}</span>
              <span className={`state-${a.state}`}>{a.state}</span>
            </div>
            <div className="muted small">
              {a.agentType ? `${a.agentType} · ` : ''}
              {a.toolCalls} tool call{a.toolCalls === 1 ? '' : 's'}
              {a.progress ? ` · ${a.progress}` : ''}
            </div>
          </div>
        ))}
      </section>
      <section className="panel" data-testid="panel-files">
        <h3>
          Files <span className="muted">{files.length || ''}</span>
        </h3>
        {files.length === 0 && <div className="muted">None yet</div>}
        {files.map((f) => {
          const { name, dir } = splitPath(f.path);
          return (
            <div key={f.path} className="file-row" data-testid="file-row" data-path={f.path} title={f.path}>
              <span className={`op op-${f.lastOp}`}>{f.lastOp[0]!.toUpperCase()}</span>
              <span className="file-name">{name}</span>
              <span className="muted small file-dir">{dir}</span>
              <span className="muted small">
                {[
                  f.reads && `${f.reads}r`,
                  f.edits && `${f.edits}e`,
                  f.writes && `${f.writes}w`,
                  f.deletes && `${f.deletes}d`,
                ]
                  .filter(Boolean)
                  .join(' ')}
              </span>
            </div>
          );
        })}
      </section>
      <section className="panel" data-testid="panel-stats">
        <h3>This session</h3>
        <div className="stat-grid">
          <Stat label="Tokens in / out" value={`${tokens(stats.inputTokens)} / ${tokens(stats.outputTokens)}`} />
          <Stat
            label="Cache read / write"
            value={`${tokens(stats.cacheReadTokens)} / ${tokens(stats.cacheWriteTokens)}`}
          />
          <Stat label="Cost" value={money(stats.costUsd)} />
          <Stat
            label="Tool calls"
            value={`${stats.toolCalls}${stats.failedToolCalls ? ` (${stats.failedToolCalls} failed)` : ''}`}
          />
          <Stat label="Turns" value={String(stats.turns)} />
          <Stat label="Time" value={duration(stats.durationMs)} />
          {stats.limits && (
            <Stat
              label={`Plan usage (${stats.limits.window.replace('_', '-')})`}
              value={stats.limits.utilization !== undefined ? `${Math.round(stats.limits.utilization * 100)}%` : '—'}
            />
          )}
        </div>
      </section>
    </aside>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="muted small">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}
