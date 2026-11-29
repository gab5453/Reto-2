import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * BFF-3 (D58): las URL de los dos BFF salen del origen del gateway. Un build con la variable de antes (`VITE_GRAPHQL_URL`,
 * `…/api/graphql`) debe seguir apuntando al mismo gateway, no a localhost.
 */
const load = async () => (await import('./config')).BFF_URLS;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('config: URL de los BFF', () => {
  it('VITE_GATEWAY_URL → /api/bff/web/graphql y /api/bff/admin/graphql (sin barra final duplicada)', async () => {
    vi.stubEnv('VITE_GATEWAY_URL', 'https://gw.test/');
    expect(await load()).toEqual({ web: 'https://gw.test/api/bff/web/graphql', admin: 'https://gw.test/api/bff/admin/graphql' });
  });

  it('solo la variable de antes (VITE_GRAPHQL_URL): se usa su origen', async () => {
    vi.stubEnv('VITE_GRAPHQL_URL', 'https://viejo.test/api/graphql');
    expect((await load()).admin).toBe('https://viejo.test/api/bff/admin/graphql');
  });
});
