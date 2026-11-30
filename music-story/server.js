const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { createApp } = require('./src/app');

const { app, providers } = createApp();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Music Story: http://${host}:${port}`);
  console.log(`  Spotify:     ${providers.spotify.enabled ? '有効' : '未設定 (.env を参照)'}`);
  console.log(`  Apple Music: ${providers.apple.enabled ? '有効' : '未設定 (.env を参照)'}`);
  console.log('  デモモード:  有効');
});
