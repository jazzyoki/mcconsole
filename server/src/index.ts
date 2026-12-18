import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { Auth } from './auth.js';
import { config, loadSessionSecret } from './config.js';
import { Manager } from './manager.js';
import { registerRoutes } from './routes.js';
import { ServerStore } from './store.js';

if (!config.adminPassword || config.adminPassword.length < 8) {
  console.error('ADMIN_PASSWORD must be set (at least 8 characters), in docker-compose.yml or in .env.');
  process.exit(1);
}
if (config.adminPassword === 'change-me') {
  console.error('ADMIN_PASSWORD is still the example value "change-me". Choose your own password.');
  process.exit(1);
}

const app = Fastify({
  logger: { level: config.logLevel },
  trustProxy: true,
  bodyLimit: 64 * 1024,
});

await app.register(cookie);

const store = new ServerStore(config.dataDir);
const manager = new Manager();
const auth = new Auth(config.adminUsername, config.adminPassword, loadSessionSecret(), config.sessionDays * 24 * 60 * 60 * 1000);

registerRoutes(app, { auth, store, manager });

// Serve the built web app (production / Docker). In development Vite serves it instead.
if (existsSync(path.join(config.webDist, 'index.html'))) {
  await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'Not found' });
    return reply.sendFile('index.html');
  });
} else {
  app.log.warn(`No web build found at ${config.webDist}; serving the API only`);
}

manager.start(store.list());

const shutdown = async () => {
  manager.stopAll();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

await app.listen({ port: config.port, host: config.host });
