import { useMemo, useState } from 'react';
import type { EngineId } from '@shared/events';
import type { EngineStatus, RouterStatus } from '@shared/ipc';
import type { PermissionLevel } from '@shared/sessions';
import { api, errorText } from '../api';
import { store, useApp } from '../state/store';
import { ENGINE_COLOR, ENGINE_LABEL } from '../components/format';

type Choice = EngineId | 'auto';

const DESCRIPTIONS: Record<Choice, string> = {
  auto: 'Claude Code while the connection is good, the local model when it drops. Same session either way.',
  claude: 'Claude Code with your Claude account. Best on hard, multi-file work.',
  codex: 'OpenAI Codex CLI with your ChatGPT account. A second opinion or a parallel attempt.',
  qwen: 'Qwen Code on your local model server. Works offline, costs nothing.',
};

const PERMISSIONS: { id: PermissionLevel; label: string; hint: string }[] = [
  { id: 'read-only', label: 'Read only', hint: 'Plans and answers; changes nothing.' },
  { id: 'auto-edit', label: 'Auto-edit', hint: 'Edits files; risky commands are refused.' },
  { id: 'full-auto', label: 'Full auto', hint: 'Anything, without asking. Use on code you can roll back.' },
];

/** Why an engine can't be used right now, or undefined if it can. */
export function unavailableReason(choice: Choice, engines: EngineStatus[], router: RouterStatus): string | undefined {
  const status = (id: EngineId) => engines.find((e) => e.id === id);
  if (choice === 'auto') {
    const why = unavailableReason('claude', engines, router);
    if (why) return why;
    return router.running ? undefined : (router.error ?? 'The router is not running.');
  }
  const s = status(choice);
  if (!s) return 'Checking…';
  if (!s.installed) return `Not installed. ${s.installHint ?? ''}`.trim();
  if (s.auth && !s.auth.loggedIn) return 'Not signed in (Settings → Sign in).';
  return undefined;
}

export function DispatchScreen() {
  const engines = useApp((s) => s.engines);
  const router = useApp((s) => s.router);
  const settings = useApp((s) => s.settings);
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState<string | undefined>(undefined);
  const [choice, setChoice] = useState<Choice>(settings?.defaultEngine ?? 'auto');
  const [permission, setPermission] = useState<PermissionLevel>(settings?.defaultPermission ?? 'auto-edit');
  const [model, setModel] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const reasons = useMemo(
    () =>
      Object.fromEntries(
        (['auto', 'claude', 'codex', 'qwen'] as Choice[]).map((c) => [c, unavailableReason(c, engines, router)]),
      ) as Record<Choice, string | undefined>,
    [engines, router],
  );

  // If the chosen engine isn't available, use the first one that is.
  const firstReady = (['auto', 'claude', 'codex', 'qwen'] as Choice[]).find((c) => !reasons[c]);
  const effective: Choice = reasons[choice] && reasons[choice] !== 'Checking…' && firstReady ? firstReady : choice;
  const folder = cwd ?? settings?.recentProjects[0] ?? '';

  const start = async () => {
    setError(undefined);
    setBusy(true);
    try {
      const meta = await api.sessions.start({
        engine: effective === 'auto' ? 'claude' : effective,
        mode: effective === 'auto' ? 'auto' : 'direct',
        prompt,
        cwd: folder.trim(),
        permission,
        ...(model.trim() ? { model: model.trim() } : {}),
      });
      store.upsertMeta(meta);
      setPrompt('');
      await store.select(meta.id);
      store.setSettings(await api.settings.get());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dispatch" data-testid="screen-dispatch">
      <h1>New task</h1>
      <label className="field">
        <span>Task</span>
        <textarea
          data-testid="dispatch-prompt"
          rows={5}
          value={prompt}
          placeholder="What should the agent do?"
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <div className="field">
        <label htmlFor="dispatch-cwd">Project folder</label>
        <div className="row">
          <input
            id="dispatch-cwd"
            data-testid="dispatch-cwd"
            list="recent-projects"
            value={folder}
            placeholder="C:\path\to\project"
            onChange={(e) => setCwd(e.target.value)}
          />
          <datalist id="recent-projects">
            {settings?.recentProjects.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <button className="btn" onClick={() => void api.system.pickFolder().then((p) => p && setCwd(p))}>
            Browse…
          </button>
        </div>
      </div>
      <div className="field">
        <span>Engine</span>
        <div className="engine-cards">
          {(['auto', 'claude', 'codex', 'qwen'] as Choice[]).map((c) => (
            <button
              key={c}
              className={`engine-card${effective === c ? ' selected' : ''}`}
              data-testid="engine-card"
              data-engine={c}
              aria-pressed={effective === c}
              disabled={Boolean(reasons[c])}
              onClick={() => setChoice(c)}
              style={{ borderColor: effective === c ? ENGINE_COLOR[c] : undefined }}
            >
              <span className="card-title">
                <span className="dot" style={{ background: ENGINE_COLOR[c] }} />
                {ENGINE_LABEL[c]}
              </span>
              <span className="card-desc">{DESCRIPTIONS[c]}</span>
              <span className="card-status">{reasons[c] ?? 'Ready'}</span>
            </button>
          ))}
        </div>
      </div>
      <fieldset className="field">
        <legend>Permissions</legend>
        <div className="row wrap">
          {PERMISSIONS.map((p) => (
            <label key={p.id} className={`radio-card${permission === p.id ? ' selected' : ''}`}>
              <input
                type="radio"
                name="permission"
                data-testid={`permission-${p.id}`}
                checked={permission === p.id}
                onChange={() => setPermission(p.id)}
              />
              <span>
                <b>{p.label}</b>
                <span className="muted small">{p.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="field narrow">
        <span>Model (optional)</span>
        <input value={model} placeholder="Engine default" onChange={(e) => setModel(e.target.value)} />
      </label>
      {error && (
        <div className="banner error" data-testid="dispatch-error" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button
          className="btn primary large"
          data-testid="btn-start"
          disabled={busy || !prompt.trim() || !folder.trim() || Boolean(reasons[effective])}
          onClick={() => void start()}
        >
          {busy ? 'Starting…' : `Start with ${ENGINE_LABEL[effective]}`}
        </button>
        <button className="btn" onClick={() => void store.refreshEngines()}>
          Re-check engines
        </button>
      </div>
    </div>
  );
}
