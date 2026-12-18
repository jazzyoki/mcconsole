// A fake Minecraft server for development: MSMP (ws://, no TLS) on 25585 and RCON on 25575, on 127.0.0.1.
// Run: npm run mock -w server   → add a server with host 127.0.0.1, MSMP port 25585, TLS off,
// secret "mocksecretmocksecretmocksecretmocksecret", RCON port 25575 and RCON password "mockpassword".
// MOCK_HOST, MOCK_MSMP_PORT, MOCK_RCON_PORT, MOCK_SECRET and MOCK_RCON_PASSWORD change those.
import { optionsFromEnv, startMock, startupLines } from './mock-server.js';

const opts = optionsFromEnv();
try {
  const mock = await startMock(opts);
  for (const line of startupLines(opts, mock.msmp.port, mock.rcon.port)) console.log(line);
} catch (err) {
  console.error(`[mock] Could not start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
