import { createServer, connect } from 'node:net';
import { createServer as httpServer } from 'node:http';

// Publish only the selected listeners; the host maps these ports to loopback for SSH.
const endpoints = process.argv.slice(2).map(item => {
  const [listen, host, port] = item.split(',');
  if (!host || ![listen, port].every(p => /^\d+$/.test(p) && +p > 0 && +p < 65536))
    throw Error('Invalid relay endpoint');
  return { listen: Number(listen), host, port: Number(port) };
});
for (const { listen, host, port } of endpoints) {
  createServer(client => {
    const upstream = connect({host, port});
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  }).listen(listen, '0.0.0.0');
}

// The base image probes this loopback URL. Check the upstream TCP sockets.
// Application readiness independently checks real SQL writes and queue execution.
function reachable({ host, port }) {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const finish = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(1800, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
httpServer(async (req, res) => {
  if (req.url !== '/api/health') { res.writeHead(404).end(); return; }
  const ok = (await Promise.all(endpoints.map(reachable))).every(Boolean);
  res.writeHead(ok ? 200 : 503).end();
}).listen(3005, '127.0.0.1');
