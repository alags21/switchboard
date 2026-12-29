// The router service the app uses: starts the router from settings and adapts it to the RouterService interface.
import { createRouterService } from '../../src/main/router/service';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { RouterStatus } from '../../src/shared/ipc';

describe('createRouterService', () => {
  it('starts on a free port, exposes the env for Claude Code, switches modes and stops', async () => {
    const changes: RouterStatus[] = [];
    const service = await createRouterService({
      // Nothing listens on port 9: the upstream is unreachable, which must not stop the router from starting.
      router: { ...DEFAULT_SETTINGS.router, upstream: 'http://127.0.0.1:9', probeSeconds: 60 },
      local: DEFAULT_SETTINGS.local,
    });
    service.onChange((s) => changes.push(s));
    try {
      const status = service.status();
      expect(status.running).toBe(true);
      expect(status.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(service.env()).toEqual({ ANTHROPIC_BASE_URL: status.url });

      const forced = service.setMode('local');
      expect(forced.snapshot).toMatchObject({ mode: 'local', backend: 'local' });
      expect(changes.at(-1)?.snapshot?.backend).toBe('local');

      const res = await fetch(`${status.url}/router/status`);
      expect(((await res.json()) as { mode: string }).mode).toBe('local');
    } finally {
      await service.stop();
    }
    expect(service.status().running).toBe(false);
    expect(service.env()).toBeNull();
  });
});
