// Used by `npm run dev`: waits until `wrangler pages dev` accepts connections before Vite starts,
// so the first page load doesn't hit ECONNREFUSED on /api.
import { connect } from 'node:net';

const host = '127.0.0.1';
const port = Number(process.env.API_PORT ?? 8788);
const timeoutMs = 120_000;
const started = Date.now();

function attempt() {
  const socket = connect({ host, port });
  socket.once('connect', () => {
    socket.end();
    process.exit(0);
  });
  socket.once('error', () => {
    socket.destroy();
    if (Date.now() - started > timeoutMs) {
      console.error(`Timed out waiting for the API on http://${host}:${port}`);
      process.exit(1);
    }
    setTimeout(attempt, 300);
  });
}

console.log(`Waiting for the Pages Functions API on http://${host}:${port}…`);
attempt();
