// Route state machine (docs/ROUTER.md, state.ts). Pure: every call gets an explicit `now`, no timers.
import { RouteState } from './state';

const OPTS = { failThreshold: 2, recoverThreshold: 3, holdMs: 30_000, maxLatencyMs: 2000 };

function offlineByProbes(s: RouteState, now = 1000) {
  s.probe(false, 0, now);
  const change = s.probe(false, 0, now + 1);
  expect(change).toEqual({ backend: 'local', reason: expect.stringMatching(/^probe failed/) });
  return now + 1;
}

describe('RouteState', () => {
  it('starts online on the cloud in auto mode', () => {
    const s = new RouteState(OPTS);
    expect(s.backend()).toBe('cloud');
    expect(s.snapshot()).toMatchObject({ mode: 'auto', online: true, backend: 'cloud', fails: 0, goods: 0 });
  });

  it('uses the documented defaults (2 bad, 3 good, 30 s hold, 2000 ms)', () => {
    const s = new RouteState({});
    expect(s.probe(true, 2000, 1)).toBeNull(); // exactly maxLatencyMs is good
    expect(s.probe(true, 2001, 2)).toBeNull();
    expect(s.probe(true, 2001, 3)).toEqual({ backend: 'local', reason: 'probe slow (2001 ms > 2000 ms)' });
    expect(s.probe(true, 100, 4)).toBeNull();
    expect(s.probe(true, 100, 5)).toBeNull();
    expect(s.probe(true, 100, 6)).toEqual({ backend: 'cloud', reason: 'connection back (100 ms)' });
    expect(s.requestFailed('stream broke', 10)).toEqual({ backend: 'local', reason: 'stream broke' });
    expect(s.snapshot().holdUntil).toBe(30_010);
  });

  it('does not switch on one bad probe', () => {
    const s = new RouteState(OPTS);
    expect(s.probe(false, 0, 1000)).toBeNull();
    expect(s.backend()).toBe('cloud');
    expect(s.snapshot()).toMatchObject({ online: true, fails: 1 });
  });

  it('switches to local after failThreshold bad probes in a row', () => {
    const s = new RouteState(OPTS);
    offlineByProbes(s);
    expect(s.backend()).toBe('local');
    expect(s.snapshot()).toMatchObject({ online: false, backend: 'local' });
    expect(s.snapshot().reason).toMatch(/^probe failed/);
  });

  it('respects a custom failThreshold', () => {
    const s = new RouteState({ ...OPTS, failThreshold: 4 });
    for (let i = 0; i < 3; i++) expect(s.probe(false, 0, 1000 + i)).toBeNull();
    expect(s.probe(false, 0, 1003)?.backend).toBe('local');
  });

  it('counts slow probes as bad, with the latency in the reason', () => {
    const s = new RouteState(OPTS);
    expect(s.probe(true, 2500, 1000)).toBeNull();
    expect(s.probe(true, 2500, 6000)).toEqual({ backend: 'local', reason: 'probe slow (2500 ms > 2000 ms)' });
  });

  it('resets the bad count on a good probe in between', () => {
    const s = new RouteState(OPTS);
    expect(s.probe(false, 0, 1)).toBeNull();
    expect(s.probe(true, 50, 2)).toBeNull();
    expect(s.snapshot().fails).toBe(0);
    expect(s.probe(false, 0, 3)).toBeNull();
    expect(s.backend()).toBe('cloud');
    expect(s.probe(false, 0, 4)?.backend).toBe('local');
  });

  it('needs recoverThreshold good probes in a row to go back online', () => {
    const s = new RouteState(OPTS);
    const t = offlineByProbes(s);
    expect(s.probe(true, 120, t + 1)).toBeNull();
    expect(s.probe(true, 120, t + 2)).toBeNull();
    expect(s.snapshot().goods).toBe(2);
    expect(s.probe(false, 0, t + 3)).toBeNull(); // a bad one resets the good count
    expect(s.snapshot().goods).toBe(0);
    expect(s.probe(true, 120, t + 4)).toBeNull();
    expect(s.probe(true, 120, t + 5)).toBeNull();
    expect(s.probe(true, 120, t + 6)).toEqual({ backend: 'cloud', reason: 'connection back (120 ms)' });
    expect(s.snapshot()).toMatchObject({ online: true, backend: 'cloud' });
  });

  it('returns no change for more bad probes while already offline', () => {
    const s = new RouteState(OPTS);
    const t = offlineByProbes(s);
    for (let i = 1; i <= 5; i++) expect(s.probe(false, 0, t + i)).toBeNull();
    expect(s.backend()).toBe('local');
  });

  it('switches at once on requestFailed and holds local until holdUntil', () => {
    const s = new RouteState(OPTS);
    expect(s.requestFailed('Anthropic returned 529', 10_000)).toEqual({
      backend: 'local',
      reason: 'Anthropic returned 529',
    });
    expect(s.snapshot()).toMatchObject({ online: false, backend: 'local', goods: 0, holdUntil: 40_000 });
    for (let i = 1; i <= 6; i++) expect(s.probe(true, 50, 10_000 + i * 1000)).toBeNull();
    expect(s.probe(true, 50, 39_999)).toBeNull();
    expect(s.backend()).toBe('local');
    expect(s.probe(true, 50, 40_000)).toEqual({ backend: 'cloud', reason: 'connection back (50 ms)' });
  });

  it('requestFailed resets the good count', () => {
    const s = new RouteState(OPTS);
    const t = offlineByProbes(s);
    s.probe(true, 50, t + 1);
    s.probe(true, 50, t + 2);
    expect(s.requestFailed('request failed', t + 3)).toBeNull(); // already local
    expect(s.snapshot().goods).toBe(0);
    expect(s.snapshot().holdUntil).toBe(t + 3 + 30_000);
    const after = t + 3 + 30_000;
    expect(s.probe(true, 50, after)).toBeNull();
    expect(s.probe(true, 50, after + 1)).toBeNull();
    expect(s.probe(true, 50, after + 2)?.backend).toBe('cloud');
  });

  it('setMode overrides the backend and returns a change only when the backend changes', () => {
    const s = new RouteState(OPTS);
    expect(s.setMode('cloud')).toBeNull(); // online in auto is already cloud
    expect(s.backend()).toBe('cloud');
    expect(s.setMode('local')).toMatchObject({ backend: 'local' });
    expect(s.backend()).toBe('local');
    expect(s.snapshot()).toMatchObject({ mode: 'local', backend: 'local', online: true });
    expect(s.setMode('local')).toBeNull();
    expect(s.setMode('auto')).toMatchObject({ backend: 'cloud' });
    expect(s.snapshot().mode).toBe('auto');
  });

  it('keeps tracking connectivity under a forced mode', () => {
    const s = new RouteState(OPTS);
    expect(s.setMode('local')?.backend).toBe('local');
    expect(s.probe(false, 0, 1)).toBeNull();
    expect(s.probe(false, 0, 2)).toBeNull(); // offline, but the backend was already local
    expect(s.snapshot()).toMatchObject({ online: false, backend: 'local' });
    expect(s.setMode('auto')).toBeNull(); // auto + offline is still local
    expect(s.setMode('cloud')).toMatchObject({ backend: 'cloud' }); // forced cloud while offline
    expect(s.backend()).toBe('cloud');
    expect(s.requestFailed('request failed', 3)).toBeNull(); // forced cloud stays cloud
    expect(s.backend()).toBe('cloud');
    expect(s.setMode('auto')).toMatchObject({ backend: 'local' });
  });

  it('does not change the backend from probes in cloud mode', () => {
    const s = new RouteState(OPTS);
    s.setMode('cloud');
    for (let i = 0; i < 5; i++) expect(s.probe(false, 0, i)).toBeNull();
    expect(s.backend()).toBe('cloud');
    expect(s.snapshot().online).toBe(false);
  });

  it('reports latency, counters and the time of the last switch in the snapshot', () => {
    const s = new RouteState(OPTS);
    s.probe(true, 150, 500);
    expect(s.snapshot()).toMatchObject({ latencyMs: 150, fails: 0, goods: 1, online: true });
    s.probe(false, 0, 1000);
    s.probe(false, 0, 2000);
    const snap = s.snapshot();
    expect(snap).toMatchObject({ mode: 'auto', online: false, backend: 'local', fails: 2, goods: 0, since: 2000 });
    expect(snap.reason).toMatch(/^probe failed/);
    for (const key of ['mode', 'online', 'backend', 'latencyMs', 'reason', 'since', 'fails', 'goods', 'holdUntil']) {
      expect(snap).toHaveProperty(key);
    }
  });
});
