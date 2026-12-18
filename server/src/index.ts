import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { config, loadSessionSecret } from './config.js';
import { Manager } from './manager.js';
import { ServerStore } from './store.js';
import { readVersion, VERSION_FILE } from './version.js';

if (!config.adminPassword || config.adminPassword.length < 8) {
  console.error('ADMIN_PASSWORD must be set (at least 8 characters), in docker-compose.yml or in .env.');
  process.exit(1);
}
if (config.adminPassword === 'change-me') {
  console.error('ADMIN_PASSWORD is still the example value "change-me". Choose your own password.');
  process.exit(1);
}

const store = new ServerStore(config.dataDir);
const manager = new Manager();
const auth = new Auth(config.adminUsername, config.adminPassword, loadSessionSecret(), config.sessionDays * 24 * 60 * 60 * 1000);
const version = readVersion();

const app = await buildApp({
  auth,
  store,
  manager,
  logger: { level: config.logLevel },
  trustProxy: config.trustProxy,
  webDist: config.webDist,
  version,
});
if (version) app.log.info(`MC Console ${version}`);
else app.log.warn(`No valid version in ${VERSION_FILE}; the settings show "unknown"`);

manager.start(store.list());

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // Open streams are ended by a preClose hook; if anything else holds the server open, don't wait forever.
  setTimeout(() => {
    app.log.warn('Shutdown took longer than 5 s; exiting anyway');
    process.exit(0);
  }, 5000).unref();
  manager.stopAll();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

await app.listen({ port: config.port, host: config.host });
if (config.host === '0.0.0.0' || config.host === '::') {
  app.log.info('Listening on every network interface. Set HOST to the Tailscale IP (or 127.0.0.1 behind tailscale serve) to limit who can reach MC Console.');
}
