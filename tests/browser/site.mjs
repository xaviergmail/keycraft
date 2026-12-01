import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { build } from 'vite';

const verify = promisify(execFile);
const scope = '/keycraft/';
const types = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'text/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

export async function buildRelease(outDir, marker) {
  const dir = resolve(outDir);
  await build({
    logLevel: 'silent',
    build: { outDir: dir },
    plugins: [{ name: 'keycraft-test-release', transformIndexHtml: html => html.replace('</title>', ` ${marker}</title>`) }],
  });
  await verify(process.execPath, ['tools/verify-site.mjs', dir]);
  const html = await readFile(join(dir, 'index.html'), 'utf8');
  const id = html.match(/name="keycraft-release" content="([0-9a-f]{16})"/)?.[1];
  assert.ok(id, 'Missing KeyCraft release stamp');
  return { dir, id };
}

export async function serveRelease(initial) {
  let current = initial;
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://127.0.0.1').pathname;
      const asset = path.slice(scope.length) || 'index.html';
      if (!path.startsWith(scope) || !asset.split('/').every(part => /^[\w.-]+$/.test(part) && part !== '..' && part !== '.')) {
        response.writeHead(404).end();
        return;
      }
      const body = await readFile(join(current.dir, asset));
      response.writeHead(200, {
        'Cache-Control': asset === 'index.html' || asset === 'sw.js' ? 'no-store' : 'no-cache',
        'Content-Type': types[extname(asset)] ?? 'application/octet-stream',
      }).end(body);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}${scope}`,
    publish(release) { current = release; },
    close() {
      return new Promise((done, reject) => {
        server.close(error => error ? reject(error) : done());
        server.closeAllConnections();
      });
    },
  };
}
