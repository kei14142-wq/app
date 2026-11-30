// Cloudflare Workers のエントリポイント
// - fetch: API (静的ファイルは wrangler.toml の assets から配信)
// - scheduled: 1時間ごとに期限切れの投稿を削除
import { createApp, purgeExpired } from './app.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(purgeExpired(env.DB));
  },
};
