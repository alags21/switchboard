import { useEffect } from 'react';
import { store, useApp, type View } from './state/store';
import { SessionsScreen } from './screens/Sessions';
import { DispatchScreen } from './screens/Dispatch';
import { SettingsScreen } from './screens/Settings';
import { MetricsScreen } from './screens/Metrics';

const NAV: { view: View; label: string }[] = [
  { view: 'sessions', label: 'Sessions' },
  { view: 'dispatch', label: 'Dispatch' },
  { view: 'metrics', label: 'Metrics' },
  { view: 'settings', label: 'Settings' },
];

export function App() {
  const view = useApp((s) => s.view);
  useEffect(() => {
    // Without the preload API (unit tests render the shell alone) there is nothing to load.
    if (typeof window !== 'undefined' && window.switchboard) void store.init();
  }, []);
  return (
    <div className="app">
      <TopBar />
      <nav className="nav" aria-label="Main">
        {NAV.map((n) => (
          <button
            key={n.view}
            className={`nav-item${view === n.view ? ' active' : ''}`}
            data-testid={`nav-${n.view}`}
            aria-current={view === n.view ? 'page' : undefined}
            onClick={() => store.setView(n.view)}
          >
            {n.label}
          </button>
        ))}
      </nav>
      <div className="screen">
        {view === 'sessions' && <SessionsScreen />}
        {view === 'dispatch' && <DispatchScreen />}
        {view === 'metrics' && <MetricsScreen />}
        {view === 'settings' && <SettingsScreen />}
      </div>
    </div>
  );
}

function TopBar() {
  const router = useApp((s) => s.router);
  const battery = useApp((s) => s.system.battery);
  const snap = router.snapshot;
  return (
    <header className="topbar">
      <h1 className="brand">Switchboard</h1>
      <span className="spacer" />
      {router.running && snap && (
        <span className={`route-pill ${snap.backend}`} data-testid="route-pill" title={snap.reason}>
          <span className="dot" />
          {snap.backend === 'cloud'
            ? `CLOUD: Claude${snap.latencyMs !== null ? ` ${snap.latencyMs} ms` : ''}`
            : `LOCAL: offline (${snap.reason})`}
          {snap.mode !== 'auto' && ` [forced ${snap.mode}]`}
        </span>
      )}
      {battery && (
        <span className="battery" data-testid="battery">
          {battery.percent}%{battery.charging ? ' charging' : battery.drainW ? ` · ${battery.drainW.toFixed(0)} W` : ''}
        </span>
      )}
      <button className="btn primary" onClick={() => store.setView('dispatch')}>
        New task
      </button>
    </header>
  );
}
