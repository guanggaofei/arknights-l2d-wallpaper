#!/usr/bin/env node
/**
 * Lightweight zero-dependency static HTTP server for previewing exported Arknights L2D models.
 * Serves the repository root with / redirecting to /web/index.html.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || process.argv[2] || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.atlas': 'text/plain; charset=utf-8',
  '.skel': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};

async function scanWallpapers() {
  const wpDir = path.join(ROOT, 'wallpaper-engine');
  let entries = [];
  try {
    entries = await fs.readdir(wpDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('__')) continue;
    const slug = ent.name;
    const projPath = path.join(wpDir, slug, 'project.json');
    try {
      const pj = JSON.parse(await fs.readFile(projPath, 'utf8'));
      const hasPreview = Boolean(pj.preview);
      items.push({
        slug,
        title: pj.title || slug,
        preview: hasPreview ? `/wallpaper-engine/${slug}/${pj.preview}` : null,
        url: `/wallpaper-engine/${slug}/index.html`,
      });
    } catch {
      // skip incomplete folders
    }
  }
  items.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return items;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    let reqPath = decodeURIComponent(url.pathname);
    // Default entry redirects to /wallpapers (unified viewer UI)
    if (reqPath === '/') {
      res.writeHead(302, { Location: '/wallpapers' });
      res.end();
      return;
    }

    // Serve the unified Wallpaper Engine viewer UI at /wallpapers
    if (reqPath === '/wallpapers' || reqPath === '/wallpapers/' || reqPath === '/web' || reqPath === '/web/') {
      reqPath = '/web/index.html';
    }

    if (reqPath === '/api/wallpapers') {
      const items = await scanWallpapers();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(JSON.stringify({ wallpapers: items }, null, 2));
      return;
    }

    const fullPath = path.resolve(ROOT, '.' + reqPath);
    if (!fullPath.startsWith(ROOT)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    let data;
    try {
      data = await fs.readFile(fullPath);
    } catch (err) {
      if (err && err.code === 'ENOENT' && reqPath === '/vendor/spine-3.8/spine-webgl.js') {
        data = await fs.readFile(path.join(ROOT, 'wallpaper-engine/char_2025_shu_nlc_1/spine-webgl.js'));
      } else {
        throw err;
      }
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    } else {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Arknights L2D Preview Server running at http://${HOST}:${PORT}/`);
});
