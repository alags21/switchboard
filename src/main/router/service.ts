// Adapts the router to the RouterService interface the app uses (src/main/services.ts).
import type { RouterStatus, RouteMode } from '@shared/ipc';
import type { Settings } from '@shared/settings';
import type { RouterService } from '../services';
import { startRouter, type Router } from './server';
import type { RouteChange } from './state';

export interface RouterServiceConfig {
  router: Settings['router'];
  local: Settings['local'];
  log?: (line: string) => void;
  /** Called on every backend change, before the status listeners. */
  onRouteChange?: (change: RouteChange) => void;
}

export async function createRouterService(cfg: RouterServiceConfig): Promise<RouterService> {
  const listeners: ((s: RouterStatus) => void)[] = [];
  let router: Router | undefined;

  const status = (): RouterStatus =>
    router
      ? { running: true, url: router.url, snapshot: router.state.snapshot() }
      : { running: false, error: 'The router stopped.' };
  const notify = () => {
    const s = status();
    for (const l of listeners) l(s);
  };

  router = await startRouter({
    upstream: cfg.router.upstream,
    local: cfg.local.baseUrl,
    localModel: cfg.local.model,
    localContextTokens: cfg.local.contextTokens,
    probeIntervalMs: cfg.router.probeSeconds * 1000,
    state: {
      maxLatencyMs: cfg.router.maxLatencyMs,
      failThreshold: cfg.router.failThreshold,
      recoverThreshold: cfg.router.recoverThreshold,
      holdMs: cfg.router.holdSeconds * 1000,
    },
    ...(cfg.log ? { log: cfg.log } : {}),
    onChange: (change) => {
      cfg.onRouteChange?.(change);
      notify();
    },
  });

  return {
    status,
    setMode(mode: RouteMode) {
      const change = router?.state.setMode(mode);
      if (change) cfg.onRouteChange?.(change);
      notify();
      return status();
    },
    env: () => (router ? { ANTHROPIC_BASE_URL: router.url } : null),
    onChange: (cb) => listeners.push(cb),
    async stop() {
      const r = router;
      router = undefined;
      await r?.close();
      notify();
    },
  };
}
