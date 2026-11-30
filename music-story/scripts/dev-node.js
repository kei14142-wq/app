// Cloudflare なしで試す用: Node.js だけで起動 (データは .data/dev.db に保存)
// 本番は Cloudflare Workers (npm run deploy)
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { mkdirSync } from 'node:fs';
import { createApp, purgeExpired } from '../src/app.js';
import { createD1 } from '../test/d1-shim.js';

mkdirSync('.data', { recursive: true });
const DB = createD1('.data/dev.db');
const api = createApp();
const app = new Hono();
app.all('/api/*', (c) => api.fetch(c.req.raw, { DB }));
app.use('/*', serveStatic({ root: './public' }));

const port = Number(process.env.PORT || 8787);
serve({ fetch: app.fetch, port, hostname: process.env.HOST || '127.0.0.1' }, () =>
  console.log(`きょうの1曲: http://127.0.0.1:${port}`)
);
setInterval(() => purgeExpired(DB), 60 * 60 * 1000).unref();
