// Task 24.1, used by check-caddy.sh inside Docker: connections that break half-way, whose error text in Go carries the
// visitor's address.
//   server            an upstream on 3000 that never finishes a page and never answers a POST
//   client <host>     over HTTP/1.1, resets in the middle of a POST and in the middle of a response; prints its own address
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

/** Sends `head`, stops reading, and resets (RST, not FIN) once Caddy is in the middle of its side. */
async function breakOff(host, head) {
  const socket = net.connect(8080, host);
  socket.on('error', () => {});
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.pause();
  socket.write(head);
  await wait(700);
  socket.resetAndDestroy();
}

async function client(host) {
  for (let i = 0; i < 5; i++) {
    await breakOff(host, `POST /account HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 50000\r\n\r\n{"half":`);
    await breakOff(host, `GET /races HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
  }
  await wait(500);
  console.log(Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal).address);
}

if (process.argv[2] === 'server') server();
else client(process.argv[3]).catch((err) => { console.error(err); process.exit(1); });
