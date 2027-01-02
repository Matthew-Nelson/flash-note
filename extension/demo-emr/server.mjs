// Serves the demo EMR to this computer only. Fictional data only.
//   node extension/demo-emr/server.mjs      http://127.0.0.1:4100
//   node extension/demo-emr/server.mjs 0    any free port, printed once it is ready
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const load = (name, type) => ({ body: readFileSync(new URL(name, import.meta.url)), type });
// Read once at startup, so that no request can name a file.
const pages = new Map([
  ['/', load('index.html', 'text/html')],
  ['/frame.html', load('frame.html', 'text/html')],
  ['/demo.css', load('demo.css', 'text/css')],
  ['/report.js', load('report.js', 'text/javascript')],
  ['/fields.js', load('fields.js', 'text/javascript')],
]);

const server = createServer((request, response) => {
  const page = pages.get(request.url);
  if (!page) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': `${page.type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    // Chrome then refuses form submits and requests such as fetch, even from the pages' own
    // scripts. No policy can stop a script from opening another address, so the pages never do.
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; form-action 'none'; base-uri 'none'",
  });
  response.end(page.body);
});
server.listen(Number(process.argv[2] ?? 4100), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`);
});
