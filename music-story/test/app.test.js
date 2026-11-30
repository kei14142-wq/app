import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, purgeExpired } from '../src/app.js';
import { createItunes } from '../src/itunes.js';
import { jstDay, addDays, streak } from '../src/time.js';
import { createD1 } from './d1-shim.js';

const SONGS = {
  111: { trackId: '111', title: '夜を駆ける', artist: 'Artist A', album: 'Album', artworkUrl: 'https://img/a.jpg', previewUrl: 'https://audio/a.m4a', appleUrl: 'https://music.apple.com/jp/song/111' },
  222: { trackId: '222', title: 'Blue Hour', artist: 'Artist B', album: null, artworkUrl: null, previewUrl: null, appleUrl: null },
};
const fakeItunes = {
  lookup: async (id) => SONGS[id] || null,
  search: async () => Object.values(SONGS),
  resolveLink: async () => [SONGS[111]],
};

function setup() {
  const DB = createD1();
  const app = createApp({ itunes: fakeItunes });
  const client = () => {
    let cookie = '';
    return async (path, body, method) => {
      const res = await app.request(
        path,
        {
          method: method || (body ? 'POST' : 'GET'),
          headers: { 'Content-Type': 'application/json', cookie },
          body: body ? JSON.stringify(body) : undefined,
        },
        { DB }
      );
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, json: await res.json() };
    };
  };
  return { DB, client };
}

test('招待リンクで参加 → 投稿するまで友達の曲は見えない → 投稿すると見える', async () => {
  const { DB, client } = setup();
  const a = client();
  const b = client();
  const ua = (await a('/api/login', { name: 'あや' })).json;
  const ub = (await b('/api/login', { name: 'ゆう' })).json;

  const g = (await a('/api/groups', { name: '軽音部' })).json;
  assert.match(g.invite_code, /^[A-Z2-9]{10}$/);
  // 未ログインでもグループ名だけプレビューできる
  const preview = await client()(`/api/invite/${g.invite_code}`);
  assert.deepEqual(preview.json, { name: '軽音部', member_count: 1 });
  assert.equal((await b(`/api/invite/${g.invite_code.toLowerCase()}/join`, {})).status, 200);

  // A が投稿
  const posted = await a('/api/posts', { trackId: '111', caption: '今日はこれ' });
  assert.equal(posted.status, 200);
  assert.equal(posted.json.post.title, '夜を駆ける');
  assert.equal(posted.json.streak, 1);
  assert.equal((await a('/api/posts', { trackId: '222' })).status, 409, '1日1曲まで');

  // B はまだ投稿していないので中身が見えない
  let detail = (await b(`/api/groups/${g.id}`)).json;
  assert.equal(detail.unlocked, false);
  assert.deepEqual(Object.keys(detail.posts[0]).sort(), ['created_at', 'day', 'id', 'locked', 'user_id']);
  assert.equal((await b(`/api/posts/${posted.json.post.id}/view`, {})).status, 403);

  // B が投稿すると見える
  await b('/api/posts', { trackId: '222' });
  detail = (await b(`/api/groups/${g.id}`)).json;
  assert.equal(detail.unlocked, true);
  const aPost = detail.posts.find((p) => p.user_id === ua.id);
  assert.equal(aPost.title, '夜を駆ける');
  assert.equal(aPost.viewed, false);
  await b(`/api/posts/${aPost.id}/view`, {});
  assert.equal((await b(`/api/posts/${aPost.id}/react`, { emoji: '🔥' })).json.active, true);

  detail = (await a(`/api/groups/${g.id}`)).json;
  const mine = detail.posts.find((p) => p.user_id === ua.id);
  assert.equal(mine.view_count, 1);
  assert.deepEqual(mine.reactions.map((r) => [r.emoji, r.name]), [['🔥', 'ゆう']]);

  const home = (await b('/api/home')).json;
  assert.equal(home.groups[0].posted_today, 2);
  assert.equal(home.myPost.title, 'Blue Hour');

  // 無関係な人は見られない
  const eve = client();
  await eve('/api/login', { name: 'eve' });
  assert.equal((await eve(`/api/groups/${g.id}`)).status, 404);
  assert.equal((await eve(`/api/posts/${aPost.id}/react`, { emoji: '🔥' })).status, 404);

  // 24時間で消える (連続記録の日付は残る)
  DB.raw.prepare('UPDATE posts SET expires_at = ?').run(Date.now() - 1);
  assert.equal((await b(`/api/groups/${g.id}`)).json.posts.length, 0);
  assert.equal(await purgeExpired(DB), 2);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM post_days').get().n, 2);
  assert.ok(ub.id);
});

test('連続投稿日数', async () => {
  const { DB, client } = setup();
  const a = client();
  const ua = (await a('/api/login', { name: 'A' })).json;
  const today = jstDay();
  for (const n of [1, 2, 4]) DB.raw.prepare('INSERT INTO post_days VALUES (?, ?)').run(ua.id, addDays(today, -n));
  assert.equal((await a('/api/home')).json.streak, 2, '今日まだでも昨日まで続いていれば継続');
  assert.equal((await a('/api/posts', { trackId: '111' })).json.streak, 3);

  assert.equal(streak(['2026-01-01', '2025-12-31'], '2026-01-01'), 2);
  assert.equal(streak(['2025-12-30'], '2026-01-01'), 0);
});

test('取り消して選び直せる', async () => {
  const { client } = setup();
  const a = client();
  await a('/api/login', { name: 'A' });
  await a('/api/posts', { trackId: '111' });
  await a('/api/posts/today', null, 'DELETE');
  const again = await a('/api/posts', { trackId: '222' });
  assert.equal(again.status, 200);
  assert.equal(again.json.post.title, 'Blue Hour');
  assert.equal((await a('/api/posts', { trackId: '999' })).status, 409);
});

test('作成者はメンバーを外せる・それ以外は自分の退出だけ', async () => {
  const { client } = setup();
  const a = client();
  const b = client();
  const ua = (await a('/api/login', { name: 'A' })).json;
  const ub = (await b('/api/login', { name: 'B' })).json;
  const g = (await a('/api/groups', { name: 'G' })).json;
  await b(`/api/invite/${g.invite_code}/join`, {});
  assert.equal((await b(`/api/groups/${g.id}/members/${ua.id}`, null, 'DELETE')).status, 403);
  assert.equal((await a(`/api/groups/${g.id}/members/${ub.id}`, null, 'DELETE')).status, 200);
  assert.equal((await b(`/api/groups/${g.id}`)).status, 404);
  // 最後の1人が抜けるとグループごと削除
  await a(`/api/groups/${g.id}/members/${ua.id}`, null, 'DELETE');
  assert.equal((await a('/api/home')).json.groups.length, 0);
});

test('存在しない曲・未ログインは弾く', async () => {
  const { client } = setup();
  const a = client();
  assert.equal((await a('/api/posts', { trackId: '111' })).status, 401);
  await a('/api/login', { name: 'A' });
  assert.equal((await a('/api/posts', { trackId: 'nope' })).status, 400);
  assert.equal((await a('/api/login', { name: '  ' })).status, 400);
});

test('iTunes: Apple Music / Spotify のリンクから曲を探す', async () => {
  const calls = [];
  const song = { kind: 'song', trackId: 456, trackName: 'Song', artistName: 'X', collectionName: 'C',
    artworkUrl100: 'https://a/100x100bb.jpg', previewUrl: 'https://p', trackViewUrl: 'https://music.apple.com/jp/album/c/123?i=456&uo=4' };
  const fake = async (url) => {
    calls.push(url);
    if (url.includes('oembed')) return Response.json({ title: 'Song' });
    return Response.json({ results: [song] });
  };
  const it = createItunes(fake);
  const [apple] = await it.resolveLink('https://music.apple.com/jp/album/c/123?i=456');
  assert.equal(apple.trackId, '456');
  assert.equal(apple.artworkUrl, 'https://a/600x600bb.jpg');
  assert.equal(apple.appleUrl, 'https://music.apple.com/jp/album/c/123?i=456');
  assert.match(calls[0], /lookup\?.*id=456/);

  const [sp] = await it.resolveLink('https://open.spotify.com/intl-ja/track/abc123?si=x');
  assert.equal(sp.title, 'Song');
  assert.ok(calls.some((u) => u.includes(encodeURIComponent('https://open.spotify.com/track/abc123'))));
  assert.deepEqual(await it.resolveLink('https://evil.example/track/1'), []);
  assert.equal(await it.lookup('1 OR 1=1'), null);
});
