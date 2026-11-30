const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { openDb, purgeExpired } = require('../src/db');
const { createApple } = require('../src/providers/apple');

function start() {
  const db = openDb(':memory:');
  const { app } = createApp({ db, env: {} });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, server, db });
    });
  });
}

function client(base) {
  let cookie = '';
  return async (path, body, method) => {
    const res = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: await res.json() };
  };
}

test('グループ作成 → 参加 → ストーリー投稿 → 閲覧 → リアクション → 失効', async (t) => {
  const { base, server, db } = await start();
  t.after(() => server.close());
  const alice = client(base);
  const bob = client(base);

  await alice('/api/login', { name: 'Alice' });
  await bob('/api/login', { name: 'Bob' });

  const g = (await alice('/api/groups', { name: 'バンド仲間' })).json;
  assert.match(g.invite_code, /^[A-Z2-9]{6}$/);
  const joined = await bob('/api/groups/join', { code: g.invite_code.toLowerCase() });
  assert.equal(joined.json.id, g.id);

  // 未連携だと最近の曲は取れない
  assert.equal((await alice('/api/recent?provider=demo')).status, 400);
  await alice('/api/demo/connect', {}, 'POST');
  const recent = (await alice('/api/recent?provider=demo')).json.tracks;
  assert.ok(recent.length > 3);

  // 最近聴いていない曲は投稿できない
  const bad = await alice(`/api/groups/${g.id}/stories`, { provider: 'demo', trackIds: ['nope'] });
  assert.equal(bad.status, 400);

  const posted = await alice(`/api/groups/${g.id}/stories`, {
    provider: 'demo',
    trackIds: [recent[0].id, recent[1].id],
    caption: '今日のヘビロテ',
  });
  assert.equal(posted.status, 200);
  assert.equal(posted.json.tracks, 2);

  // Bob の一覧に未読1件
  let groups = (await bob('/api/groups')).json.groups;
  assert.equal(groups[0].unseen, 1);

  let detail = (await bob(`/api/groups/${g.id}`)).json;
  assert.equal(detail.stories.length, 1);
  assert.equal(detail.stories[0].tracks[0].title, recent[0].title);
  assert.equal(detail.stories[0].viewed, false);

  await bob(`/api/stories/${posted.json.id}/view`, {}, 'POST');
  const r = await bob(`/api/stories/${posted.json.id}/react`, { emoji: '🔥' });
  assert.equal(r.json.active, true);
  groups = (await bob('/api/groups')).json.groups;
  assert.equal(groups[0].unseen, 0);

  detail = (await alice(`/api/groups/${g.id}`)).json;
  assert.equal(detail.stories[0].view_count, 1);
  assert.deepEqual(detail.stories[0].reactions.map((x) => x.emoji), ['🔥']);

  // 非メンバーは見られない
  const eve = client(base);
  await eve('/api/login', { name: 'Eve' });
  assert.equal((await eve(`/api/groups/${g.id}`)).status, 404);
  assert.equal((await eve(`/api/stories/${posted.json.id}/view`, {}, 'POST')).status, 404);

  // 24時間後には消える
  assert.equal(purgeExpired(db, Date.now() + 24 * 60 * 60 * 1000 + 1), 1);
  detail = (await bob(`/api/groups/${g.id}`)).json;
  assert.equal(detail.stories.length, 0);
});

test('期限切れのストーリーは削除前でも表示されない', async (t) => {
  const { base, server, db } = await start();
  t.after(() => server.close());
  const a = client(base);
  await a('/api/login', { name: 'A' });
  const g = (await a('/api/groups', { name: 'G' })).json;
  await a('/api/demo/connect', {}, 'POST');
  const recent = (await a('/api/recent?provider=demo')).json.tracks;
  await a(`/api/groups/${g.id}/stories`, { provider: 'demo', trackIds: [recent[0].id] });
  db.prepare('UPDATE stories SET expires_at = ?').run(Date.now() - 1);
  assert.equal((await a(`/api/groups/${g.id}`)).json.stories.length, 0);
});

test('Apple Music デベロッパートークンは ES256 で検証可能', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apple = createApple({ teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: pem });
  const token = apple.developerToken();
  const [h, p, s] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).iss, 'TEAM123456');
  const ok = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  assert.ok(ok);
});
