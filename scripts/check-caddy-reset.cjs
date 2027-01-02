// Task 24.1, used by check-caddy.sh inside Docker: connections that break half-way, whose error text in Go carries the
// visitor's address.
//   server            an upstream on 3000 that never finishes a page and never answers a POST
//   client <host> <posts> <gets>   over HTTP/1.1, resets that many connections in the middle of a POST and in the middle of a
//                                  response, all at once; fails unless every one was really half-way, seen from this side
//   address           prints this container's address
//   idle              does nothing, so that the clients run in one container and have one address
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function server() {
  http.createServer((req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    req.resume();
    if (req.method === 'POST') return;
    if (req.url === '/') return void res.end('ok');
    const chunk = Buffer.alloc(64 * 1024, 'x');
    const more = () => { while (!res.destroyed && res.write(chunk)); };
    res.on('drain', more);
    more();
  }).listen(3000);
  process.on('SIGTERM', () => process.exit(0));
}

/** Resets the connection (RST, not FIN) half-way through the request's body or, with `response`, through the answer. */
function breakOff(host, head, response) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(8080, host);
    const early = (why) => () => reject(new Error(`${head.split(' ', 2).join(' ')}: ${why}`));
    socket.setTimeout(10_000, early('nothing happened in ten seconds'));
    socket.on('error', (err) => reject(err));
    socket.on('close', early('closed by the other side before the reset'));
    const reset = async () => {
      await wait(300); // Caddy is now waiting for the rest of the body, or for this side to read
      socket.removeAllListeners('close');
      socket.removeAllListeners('error');
      socket.on('error', () => {});
      if (socket.destroyed) return early('closed by the other side before the reset')();
      socket.resetAndDestroy();
      resolve();
    };
    if (response) {
      socket.once('data', () => { socket.pause(); void reset(); });
      socket.write(head);
    } else {
      socket.on('data', early('answered before the body was complete'));
      socket.write(head, () => void reset());
    }
  });
}

async function client(host, posts, gets) {
  const post = `POST /account HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 50000\r\n\r\n{"half":`;
  const get = `GET /races HTTP/1.1\r\nHost: ${host}\r\n\r\n`;
  await Promise.all([...Array.from({ length: posts }, () => breakOff(host, post, false)), ...Array.from({ length: gets }, () => breakOff(host, get, true))]);
}

const [, , mode, host, posts, gets] = process.argv;
if (mode === 'server') server();
else if (mode === 'idle') { setInterval(() => {}, 60_000); process.on('SIGTERM', () => process.exit(0)); }
else if (mode === 'address') console.log(Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal).address);
else client(host, Number(posts), Number(gets)).then(() => process.exit(0), (err) => { console.error(err.message); process.exit(1); });
