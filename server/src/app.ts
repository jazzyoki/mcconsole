// Builds the Fastify app: API routes plus, when a web build exists, the static web app.
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { Auth } from './auth.js';
import type { Manager } from './manager.js';
import { registerRoutes } from './routes.js';
import type { ServerStore } from './store.js';

export interface AppOptions {
  auth: Auth;
  store: ServerStore;
  manager: Manager;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: FastifyServerOptions['trustProxy'];
  /** Folder with the built web app; null to serve the API only. */
  webDist?: string | null;
  /** The release version from version.txt, shown in the web app's settings. */
  version?: string | null;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.trustProxy ?? false,
    bodyLimit: 64 * 1024,
  });
  await app.register(cookie);
  registerRoutes(app, { auth: opts.auth, store: opts.store, manager: opts.manager, version: opts.version ?? null });

  // Serve the built web app (production / Docker). In development Vite serves it instead.
  if (opts.webDist && existsSync(path.join(opts.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: opts.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  } else if (opts.webDist) {
    app.log.warn(`No web build found at ${opts.webDist}; serving the API only`);
  }
  return app;
}
