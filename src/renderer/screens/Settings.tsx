import { useState } from 'react';
import type { EngineId } from '@shared/events';
import type { Settings } from '@shared/settings';
import { api, errorText } from '../api';
import { store, useApp } from '../state/store';
import { ENGINE_LABEL } from '../components/format';

export function SettingsScreen() {
  const engines = useApp((s) => s.engines);
  const loading = useApp((s) => s.enginesLoading);
  const settings = useApp((s) => s.settings);
  const local = useApp((s) => s.local);
  const router = useApp((s) => s.router);
  const [message, setMessage] = useState<string>();
  if (!settings) return null;

  const save = async (patch: Partial<Settings>) => {
    try {
      store.setSettings(await api.settings.update(patch));
      setMessage('Saved.');
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  const signIn = async (id: EngineId) => {
    try {
      await api.engines.login(id);
      setMessage(`A terminal opened for ${ENGINE_LABEL[id]} sign-in. Re-check when you're done.`);
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <div className="settings" data-testid="screen-settings">
      <h1>Settings</h1>
      {message && (
        <div className="banner" role="status">
          {message}
        </div>
      )}
      <section className="panel">
        <div className="row-split">
          <h2>Engines</h2>
          <button className="btn" disabled={loading} onClick={() => void store.refreshEngines()}>
            {loading ? 'Checking…' : 'Re-check'}
          </button>
        </div>
        {engines.map((e) => (
          <div key={e.id} className="engine-settings" data-testid={`engine-settings-${e.id}`}>
            <div className="row-split">
              <b>{ENGINE_LABEL[e.id]}</b>
              <span className={e.installed && e.auth?.loggedIn ? 'ok' : 'warn'}>
                {!e.installed
                  ? 'Not installed'
                  : e.id === 'qwen'
                    ? 'No sign-in needed'
                    : e.auth?.loggedIn
                      ? `Signed in${e.auth.method ? ` (${e.auth.method})` : ''}${e.auth.account ? ` as ${e.auth.account}` : ''}`
                      : 'Not signed in'}
              </span>
            </div>
            <div className="muted small">
              {e.installed ? `${e.path}${e.version ? ` · v${e.version}` : ''}` : e.installHint}
            </div>
            <div className="row wrap">
              {e.installed && e.id !== 'qwen' && (
                <button className="btn" onClick={() => void signIn(e.id)}>
                  {e.auth?.loggedIn ? 'Sign in again' : 'Sign in'}
                </button>
              )}
              <EngineOverrides id={e.id} settings={settings} onSave={save} />
            </div>
          </div>
        ))}
      </section>

      <section className="panel" data-testid="local-settings">
        <div className="row-split">
          <h2>Local model</h2>
          <span className={local?.healthy ? 'ok' : 'warn'}>
            {local
              ? local.healthy
                ? `Running at ${local.url}`
                : `${local.detail ?? 'Not running'} (${local.url})`
              : '…'}
          </span>
        </div>
        <p className="muted small">
          An OpenAI- and Anthropic-compatible server such as llama.cpp&apos;s llama-server. Used by the Local engine and
          by Auto mode when the connection drops.
        </p>
        <LocalForm settings={settings} onSave={save} />
        <div className="row">
          <button className="btn" onClick={() => void store.refreshLocal()}>
            Check
          </button>
          <button
            className="btn"
            disabled={!settings.local.startCommand}
            onClick={() =>
              api.local
                .start()
                .then(() => setMessage('Starting the local model in a new window…'))
                .catch((e: unknown) => setMessage(errorText(e)))
            }
          >
            Start local model
          </button>
        </div>
      </section>

      <section className="panel" data-testid="router-settings">
        <div className="row-split">
          <h2>Auto mode (router)</h2>
          <span className={router.running ? 'ok' : 'warn'}>
            {router.running ? `Running at ${router.url}` : (router.error ?? 'Not running')}
          </span>
        </div>
        <RouterForm settings={settings} onSave={save} />
      </section>
    </div>
  );
}

function EngineOverrides({
  id,
  settings,
  onSave,
}: {
  id: EngineId;
  settings: Settings;
  onSave: (p: Partial<Settings>) => Promise<void>;
}) {
  const [path, setPath] = useState(settings.engines[id].path ?? '');
  const [model, setModel] = useState(settings.engines[id].model ?? '');
  return (
    <>
      <input
        aria-label={`${id} path`}
        placeholder="Path (auto-detected)"
        value={path}
        onChange={(e) => setPath(e.target.value)}
      />
      <input
        aria-label={`${id} model`}
        placeholder="Default model"
        value={model}
        onChange={(e) => setModel(e.target.value)}
      />
      <button
        className="btn"
        onClick={() =>
          void onSave({
            engines: {
              ...settings.engines,
              [id]: { ...(path.trim() ? { path: path.trim() } : {}), ...(model.trim() ? { model: model.trim() } : {}) },
            },
          }).then(() => store.refreshEngines())
        }
      >
        Save
      </button>
    </>
  );
}

function LocalForm({ settings, onSave }: { settings: Settings; onSave: (p: Partial<Settings>) => Promise<void> }) {
  const [v, setV] = useState({
    baseUrl: settings.local.baseUrl,
    model: settings.local.model,
    contextTokens: String(settings.local.contextTokens),
    startCommand: settings.local.startCommand ?? '',
  });
  return (
    <div className="form-grid">
      <label>
        Server URL <input value={v.baseUrl} onChange={(e) => setV({ ...v, baseUrl: e.target.value })} />
      </label>
      <label>
        Model name <input value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })} />
      </label>
      <label>
        Context (tokens){' '}
        <input value={v.contextTokens} onChange={(e) => setV({ ...v, contextTokens: e.target.value })} />
      </label>
      <label className="wide">
        Start command (optional)
        <input
          value={v.startCommand}
          placeholder='e.g. powershell -File "C:\models\run-server.ps1"'
          onChange={(e) => setV({ ...v, startCommand: e.target.value })}
        />
      </label>
      <button
        className="btn"
        onClick={() =>
          void onSave({
            local: {
              baseUrl: v.baseUrl.trim(),
              model: v.model.trim(),
              contextTokens: Number(v.contextTokens) || settings.local.contextTokens,
              ...(v.startCommand.trim() ? { startCommand: v.startCommand.trim() } : {}),
            },
          }).then(() => store.refreshLocal())
        }
      >
        Save
      </button>
    </div>
  );
}

function RouterForm({ settings, onSave }: { settings: Settings; onSave: (p: Partial<Settings>) => Promise<void> }) {
  const [v, setV] = useState({
    maxLatencyMs: String(settings.router.maxLatencyMs),
    holdSeconds: String(settings.router.holdSeconds),
    probeSeconds: String(settings.router.probeSeconds),
  });
  return (
    <div className="form-grid">
      <label>
        Switch to local above (ms)
        <input value={v.maxLatencyMs} onChange={(e) => setV({ ...v, maxLatencyMs: e.target.value })} />
      </label>
      <label>
        Stay local after a failure (s)
        <input value={v.holdSeconds} onChange={(e) => setV({ ...v, holdSeconds: e.target.value })} />
      </label>
      <label>
        Check every (s) <input value={v.probeSeconds} onChange={(e) => setV({ ...v, probeSeconds: e.target.value })} />
      </label>
      <button
        className="btn"
        onClick={() =>
          void onSave({
            router: {
              ...settings.router,
              maxLatencyMs: Number(v.maxLatencyMs) || settings.router.maxLatencyMs,
              holdSeconds: Number(v.holdSeconds) || settings.router.holdSeconds,
              probeSeconds: Number(v.probeSeconds) || settings.router.probeSeconds,
            },
          })
        }
      >
        Save (applies on restart)
      </button>
    </div>
  );
}
