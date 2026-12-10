import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const uiDir = path.join(rootDir, 'ui');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const clients = new Set();

const RELOAD_SCRIPT = `(() => {
  const source = new EventSource('/__dev_events');
  source.addEventListener('reload', () => window.location.reload());
})();
`;

function injectLiveReload(html) {
  let updated = html.replace(
    /(<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]+content=["'])([^"']+)(["'])/i,
    (_, prefix, policy, suffix) => {
      if (/connect-src/i.test(policy)) return `${prefix}${policy}${suffix}`;
      return `${prefix}${policy}; connect-src 'self'${suffix}`;
    },
  );
  const tag = '<script defer src="/__dev_reload.js"></script>';
  if (updated.includes('</head>')) {
    updated = updated.replace('</head>', `  ${tag}\n</head>`);
  } else {
    updated += `\n${tag}\n`;
  }
  return updated;
}

const server = http.createServer((req, res) => {
  const urlPath = new URL(req.url || '/', `http://${host}:${port}`).pathname;

  if (urlPath === '/__dev_events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 500\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (urlPath === '/__dev_reload.js') {
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(RELOAD_SCRIPT);
    return;
  }

  const relativePath = decodeURIComponent(urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, ''));
  const filePath = path.resolve(uiDir, relativePath);

  if (filePath !== uiDir && !filePath.startsWith(uiDir + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    if (filePath === path.join(uiDir, 'index.html')) {
      fs.readFile(filePath, 'utf8', (readErr, html) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Internal server error');
          return;
        }
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        });
        res.end(injectLiveReload(html));
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

let reloadTimer = null;
fs.watch(uiDir, { recursive: true }, (_eventType, filename) => {
  if (!filename) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    for (const client of clients) {
      client.write('event: reload\ndata: changed\n\n');
    }
    console.log(`[dev] Изменён файл: ui/${filename} — перезагрузка страницы`);
  }, 80);
});

server.listen(port, host, () => {
  console.log(`Dev-сервер запущен: http://${host}:${port}`);
  console.log('Отслеживание изменений в ui/ активно (Ctrl+C для остановки).');
});
