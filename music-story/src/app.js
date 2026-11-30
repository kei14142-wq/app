const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { openDb, purgeExpired, trackExpiry } = require('./db');
const { createSpotify } = require('./providers/spotify');
const { createApple } = require('./providers/apple');
const { createDemo } = require('./providers/demo');

const MAX_TRACKS_PER_STORY = 10;
const COLORS = ['#ff5f6d', '#ffc371', '#4facfe', '#43e97b', '#a18cd1', '#f093fb', '#30cfd0', '#f6d365'];
const REACTIONS = ['🔥', '❤️', '😭', '🕺', '👀'];
const MIN_REMAINING_MS = 10 * 60 * 1000; // 残り10分未満の曲は投稿できない

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function inviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
}

function createApp(options = {}) {
  const env = options.env || process.env;
  const db = options.db || openDb(env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'));
  const baseUrl = env.BASE_URL || 'http://127.0.0.1:3000';
  const secureCookie = baseUrl.startsWith('https://');

  const providers = {
    spotify: createSpotify({
      clientId: env.SPOTIFY_CLIENT_ID,
      clientSecret: env.SPOTIFY_CLIENT_SECRET,
      redirectUri: `${baseUrl}/auth/spotify/callback`,
    }),
    apple: createApple({
      teamId: env.APPLE_TEAM_ID,
      keyId: env.APPLE_KEY_ID,
      privateKey: env.APPLE_PRIVATE_KEY,
    }),
    demo: createDemo(),
  };
  if (options.providers) Object.assign(providers, options.providers);

  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // ---------- 認証 (MVP: 名前だけのセッション) ----------
  function setCookie(res, name, value, maxAgeSec) {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (secureCookie) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  app.use((req, _res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    const token = req.cookies.sid;
    if (token) {
      req.user = db
        .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?')
        .get(token);
    }
    next();
  });

  const requireUser = (req, res, next) =>
    req.user ? next() : res.status(401).json({ error: 'ログインが必要です' });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  app.post('/api/login', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 24);
    if (!name) return res.status(400).json({ error: '名前を入力してください' });
    const now = Date.now();
    const color = COLORS[Math.floor(Math.random() * COLORS.length)];
    const { lastInsertRowid: userId } = db
      .prepare('INSERT INTO users (name, color, created_at) VALUES (?, ?, ?)')
      .run(name, color, now);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, now);
    setCookie(res, 'sid', token, 60 * 60 * 24 * 365);
    res.json({ id: Number(userId), name, color });
  });

  app.post('/api/logout', (req, res) => {
    if (req.cookies.sid) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.sid);
    setCookie(res, 'sid', '', 0);
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const config = { spotify: providers.spotify.enabled, apple: providers.apple.enabled, demo: true };
    if (!req.user) return res.json({ user: null, config });
    const connections = db
      .prepare('SELECT provider FROM connections WHERE user_id = ?')
      .all(req.user.id)
      .map((r) => r.provider);
    res.json({ user: { id: req.user.id, name: req.user.name, color: req.user.color }, connections, config });
  });

  // ---------- 音楽サービス連携 ----------
  function saveConnection(userId, provider, { accessToken = null, refreshToken = null, expiresAt = null, storefront = null }) {
    db.prepare(
      `INSERT INTO connections (user_id, provider, access_token, refresh_token, expires_at, storefront)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, provider) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = COALESCE(excluded.refresh_token, connections.refresh_token),
         expires_at = excluded.expires_at,
         storefront = excluded.storefront`
    ).run(userId, provider, accessToken, refreshToken, expiresAt, storefront);
  }

  async function getConnection(userId, provider) {
    const conn = db.prepare('SELECT * FROM connections WHERE user_id = ? AND provider = ?').get(userId, provider);
    if (!conn) return null;
    if (provider === 'spotify' && conn.expires_at && conn.expires_at < Date.now()) {
      const t = await providers.spotify.refresh(conn.refresh_token);
      saveConnection(userId, 'spotify', t);
      return { ...conn, access_token: t.accessToken };
    }
    return conn;
  }

  app.get('/auth/spotify', requireUser, (req, res) => {
    if (!providers.spotify.enabled) return res.status(400).send('Spotify is not configured');
    const state = crypto.randomBytes(16).toString('hex');
    setCookie(res, 'sp_state', state, 600);
    res.redirect(providers.spotify.authUrl(state));
  });

  app.get('/auth/spotify/callback', requireUser, wrap(async (req, res) => {
    const { code, state, error } = req.query;
    setCookie(res, 'sp_state', '', 0);
    if (error || !code || !state || state !== req.cookies.sp_state) {
      return res.redirect('/?error=spotify');
    }
    const t = await providers.spotify.exchangeCode(String(code));
    saveConnection(req.user.id, 'spotify', t);
    res.redirect('/?connected=spotify');
  }));

  app.get('/api/apple/developer-token', requireUser, (req, res) => {
    if (!providers.apple.enabled) return res.status(400).json({ error: 'Apple Music は未設定です' });
    res.json({ token: providers.apple.developerToken() });
  });

  app.post('/api/apple/connect', requireUser, wrap(async (req, res) => {
    const userToken = String(req.body?.musicUserToken || '');
    if (!userToken) return res.status(400).json({ error: 'musicUserToken が必要です' });
    const storefront = await providers.apple.storefront(userToken);
    saveConnection(req.user.id, 'apple', { accessToken: userToken, storefront });
    res.json({ ok: true, storefront });
  }));

  app.post('/api/demo/connect', requireUser, (req, res) => {
    saveConnection(req.user.id, 'demo', {});
    res.json({ ok: true });
  });

  app.delete('/api/connections/:provider', requireUser, (req, res) => {
    db.prepare('DELETE FROM connections WHERE user_id = ? AND provider = ?').run(req.user.id, req.params.provider);
    if (req.params.provider === 'spotify') db.prepare('DELETE FROM playlist_syncs WHERE user_id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  async function recentFor(user, provider) {
    const p = providers[provider];
    if (!p) throw Object.assign(new Error('unknown provider'), { status: 400, expose: true });
    const conn = await getConnection(user.id, provider);
    if (!conn) throw Object.assign(new Error(`${provider} が未連携です`), { status: 400, expose: true });
    const now = Date.now();
    const tracks = await p.recentlyPlayed(provider === 'demo' ? `user-${user.id}` : conn.access_token);
    // 再生から24時間以内の曲だけ (失効予定時刻を付けて返す)
    return tracks
      .map((t) => ({ ...t, expiresAt: trackExpiry(t, now) }))
      .filter((t) => t.expiresAt - now >= MIN_REMAINING_MS);
  }

  app.get('/api/recent', requireUser, wrap(async (req, res) => {
    res.json({ tracks: await recentFor(req.user, String(req.query.provider || '')) });
  }));

  // ---------- グループ ----------
  function membership(groupId, userId) {
    return db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId);
  }

  const requireMember = (req, res, next) => {
    const gid = Number(req.params.id);
    if (!membership(gid, req.user.id)) return res.status(404).json({ error: 'グループが見つかりません' });
    req.groupId = gid;
    next();
  };

  app.get('/api/groups', requireUser, (req, res) => {
    const now = Date.now();
    const groups = db
      .prepare(
        `SELECT g.id, g.name, g.invite_code,
           (SELECT COUNT(*) FROM group_members m2 WHERE m2.group_id = g.id) AS member_count,
           (SELECT COUNT(*) FROM stories s WHERE s.group_id = g.id AND s.expires_at > ?) AS active_stories,
           (SELECT COUNT(*) FROM stories s WHERE s.group_id = g.id AND s.expires_at > ? AND s.user_id != ?
              AND NOT EXISTS (SELECT 1 FROM story_views v WHERE v.story_id = s.id AND v.user_id = ?)) AS unseen
         FROM groups g JOIN group_members m ON m.group_id = g.id
         WHERE m.user_id = ? ORDER BY g.created_at DESC`
      )
      .all(now, now, req.user.id, req.user.id, req.user.id);
    res.json({ groups });
  });

  app.post('/api/groups', requireUser, (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: 'グループ名を入力してください' });
    const now = Date.now();
    const code = inviteCode();
    const { lastInsertRowid: id } = db
      .prepare('INSERT INTO groups (name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run(name, code, req.user.id, now);
    db.prepare('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').run(id, req.user.id, now);
    res.json({ id: Number(id), name, invite_code: code });
  });

  app.post('/api/groups/join', requireUser, (req, res) => {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const group = db.prepare('SELECT * FROM groups WHERE invite_code = ?').get(code);
    if (!group) return res.status(404).json({ error: '招待コードが見つかりません' });
    db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').run(
      group.id,
      req.user.id,
      Date.now()
    );
    res.json({ id: group.id, name: group.name });
  });

  app.get('/api/groups/:id', requireUser, requireMember, (req, res) => {
    const now = Date.now();
    const gid = req.groupId;
    const group = db.prepare('SELECT id, name, invite_code FROM groups WHERE id = ?').get(gid);
    const members = db
      .prepare(
        `SELECT u.id, u.name, u.color FROM group_members m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ? ORDER BY m.joined_at`
      )
      .all(gid);
    const stories = db
      .prepare(
        `SELECT s.id, s.user_id, s.caption, s.created_at, s.expires_at,
           EXISTS (SELECT 1 FROM story_views v WHERE v.story_id = s.id AND v.user_id = ?) AS viewed,
           (SELECT COUNT(*) FROM story_views v WHERE v.story_id = s.id) AS view_count
         FROM stories s WHERE s.group_id = ? AND s.expires_at > ? ORDER BY s.created_at`
      )
      .all(req.user.id, gid, now);
    const trackStmt = db.prepare('SELECT * FROM story_tracks WHERE story_id = ? AND expires_at > ? ORDER BY position');
    const reactStmt = db.prepare(
      `SELECT r.emoji, r.user_id, u.name FROM reactions r JOIN users u ON u.id = r.user_id WHERE r.story_id = ?`
    );
    for (const s of stories) {
      s.viewed = Boolean(s.viewed);
      s.tracks = trackStmt.all(s.id, now).map(rowToTrack);
      s.reactions = reactStmt.all(s.id);
    }
    const sync = db
      .prepare('SELECT url, synced_at FROM playlist_syncs WHERE group_id = ? AND user_id = ?')
      .get(gid, req.user.id);
    res.json({
      group,
      members,
      stories: stories.filter((s) => s.tracks.length > 0),
      me: req.user.id,
      reactions: REACTIONS,
      sync: sync || null,
    });
  });

  function rowToTrack(r) {
    return {
      provider: r.provider,
      id: r.provider_track_id,
      title: r.title,
      artist: r.artist,
      album: r.album,
      artworkUrl: r.artwork_url,
      previewUrl: r.preview_url,
      isrc: r.isrc,
      externalUrl: r.external_url,
      playedAt: r.played_at,
      expiresAt: r.expires_at,
    };
  }

  // グループ内で今も有効な曲 (新しい投稿順、最大100曲)
  function activeTracks(groupId) {
    const now = Date.now();
    return db
      .prepare(
        `SELECT t.* FROM story_tracks t JOIN stories s ON s.id = t.story_id
         WHERE s.group_id = ? AND t.expires_at > ? ORDER BY s.created_at DESC, t.position LIMIT 100`
      )
      .all(groupId, now)
      .map(rowToTrack);
  }

  // ---------- ストーリー ----------
  app.post('/api/groups/:id/stories', requireUser, requireMember, wrap(async (req, res) => {
    const provider = String(req.body?.provider || '');
    const ids = Array.isArray(req.body?.trackIds) ? req.body.trackIds.map(String) : [];
    if (ids.length === 0) return res.status(400).json({ error: '曲を1曲以上選んでください' });
    if (ids.length > MAX_TRACKS_PER_STORY) {
      return res.status(400).json({ error: `1つのストーリーは最大${MAX_TRACKS_PER_STORY}曲です` });
    }
    // 「本当に最近聴いた曲」だけを投稿できるよう、サーバー側で再取得して照合する
    const recent = await recentFor(req.user, provider);
    const byId = new Map(recent.map((t) => [t.id, t]));
    const tracks = ids.map((id) => byId.get(id)).filter(Boolean);
    if (tracks.length === 0) return res.status(400).json({ error: '最近再生した曲から選んでください' });

    const caption = String(req.body?.caption || '').trim().slice(0, 140) || null;
    const now = Date.now();
    // ストーリーは最後の曲が消えるまで表示
    const storyExpires = Math.max(...tracks.map((t) => t.expiresAt));
    const { lastInsertRowid: storyId } = db
      .prepare('INSERT INTO stories (group_id, user_id, caption, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.groupId, req.user.id, caption, now, storyExpires);
    const ins = db.prepare(
      `INSERT INTO story_tracks (story_id, position, provider, provider_track_id, title, artist, album,
         artwork_url, preview_url, isrc, external_url, played_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    tracks.forEach((t, i) =>
      ins.run(storyId, i, t.provider, t.id, t.title, t.artist, t.album, t.artworkUrl, t.previewUrl, t.isrc,
        t.externalUrl, t.playedAt, t.expiresAt)
    );
    syncGroupSoon(req.groupId);
    res.json({ id: Number(storyId), expires_at: storyExpires, tracks: tracks.length });
  }));

  function storyForMember(storyId, userId) {
    return db
      .prepare(
        `SELECT s.* FROM stories s JOIN group_members m ON m.group_id = s.group_id AND m.user_id = ?
         WHERE s.id = ? AND s.expires_at > ?`
      )
      .get(userId, storyId, Date.now());
  }

  app.delete('/api/stories/:sid', requireUser, (req, res) => {
    const story = db.prepare('SELECT group_id FROM stories WHERE id = ? AND user_id = ?').get(Number(req.params.sid), req.user.id);
    const r = db.prepare('DELETE FROM stories WHERE id = ? AND user_id = ?').run(Number(req.params.sid), req.user.id);
    if (story) syncGroupSoon(story.group_id);
    res.status(r.changes ? 200 : 404).json({ ok: Boolean(r.changes) });
  });

  app.post('/api/stories/:sid/view', requireUser, (req, res) => {
    const story = storyForMember(Number(req.params.sid), req.user.id);
    if (!story) return res.status(404).json({ error: 'ストーリーは期限切れです' });
    db.prepare('INSERT OR IGNORE INTO story_views (story_id, user_id, viewed_at) VALUES (?, ?, ?)').run(
      story.id,
      req.user.id,
      Date.now()
    );
    res.json({ ok: true });
  });

  app.post('/api/stories/:sid/react', requireUser, (req, res) => {
    const emoji = String(req.body?.emoji || '');
    if (!REACTIONS.includes(emoji)) return res.status(400).json({ error: 'invalid reaction' });
    const story = storyForMember(Number(req.params.sid), req.user.id);
    if (!story) return res.status(404).json({ error: 'ストーリーは期限切れです' });
    const del = db
      .prepare('DELETE FROM reactions WHERE story_id = ? AND user_id = ? AND emoji = ?')
      .run(story.id, req.user.id, emoji);
    if (!del.changes) {
      db.prepare('INSERT INTO reactions (story_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(
        story.id,
        req.user.id,
        emoji,
        Date.now()
      );
    }
    res.json({ ok: true, active: !del.changes });
  });

  // ---------- 自動更新される Spotify プレイリスト ----------
  // 有効な曲が変わるたびに (投稿・削除・曲の失効)、各メンバーの Spotify プレイリストの中身を置き換える
  const syncing = new Set();

  async function syncPlaylist(row) {
    const key = `${row.group_id}:${row.user_id}`;
    if (syncing.has(key)) return null;
    syncing.add(key);
    try {
      const conn = await getConnection(row.user_id, 'spotify');
      if (!conn) {
        db.prepare('DELETE FROM playlist_syncs WHERE group_id = ? AND user_id = ?').run(row.group_id, row.user_id);
        return null;
      }
      const tracks = activeTracks(row.group_id);
      const { uris, missing } = await providers.spotify.resolveUris(conn.access_token, tracks);
      const serialized = JSON.stringify(uris);
      if (serialized !== row.last_uris) {
        try {
          await providers.spotify.replaceItems(conn.access_token, row.playlist_id, uris);
        } catch (e) {
          // ユーザーが Spotify 側でプレイリストを削除した
          if (e.status === 404) {
            db.prepare('DELETE FROM playlist_syncs WHERE group_id = ? AND user_id = ?').run(row.group_id, row.user_id);
            return null;
          }
          throw e;
        }
      }
      db.prepare('UPDATE playlist_syncs SET last_uris = ?, synced_at = ? WHERE group_id = ? AND user_id = ?').run(
        serialized,
        Date.now(),
        row.group_id,
        row.user_id
      );
      return { added: uris.length, missing };
    } finally {
      syncing.delete(key);
    }
  }

  async function syncGroup(groupId) {
    const rows = db.prepare('SELECT * FROM playlist_syncs WHERE group_id = ?').all(groupId);
    for (const row of rows) await syncPlaylist(row).catch((e) => console.error('sync failed', e.message));
  }

  function syncGroupSoon(groupId) {
    setImmediate(() => syncGroup(groupId).catch(() => {}));
  }

  async function syncAll() {
    purgeExpired(db);
    const rows = db.prepare('SELECT * FROM playlist_syncs').all();
    for (const row of rows) await syncPlaylist(row).catch((e) => console.error('sync failed', e.message));
  }

  app.post('/api/groups/:id/spotify-sync', requireUser, requireMember, wrap(async (req, res) => {
    const conn = await getConnection(req.user.id, 'spotify');
    if (!conn) return res.status(400).json({ error: 'Spotify が未連携です' });
    let row = db.prepare('SELECT * FROM playlist_syncs WHERE group_id = ? AND user_id = ?').get(req.groupId, req.user.id);
    if (!row) {
      const group = db.prepare('SELECT name FROM groups WHERE id = ?').get(req.groupId);
      const pl = await providers.spotify.createEmptyPlaylist(conn.access_token, {
        name: `${group.name} · 24h`,
        description: 'グループのみんなが最近24時間に聴いた曲。再生から24時間で自動的に入れ替わります — Music Story',
      });
      db.prepare('INSERT INTO playlist_syncs (group_id, user_id, playlist_id, url) VALUES (?, ?, ?, ?)').run(
        req.groupId,
        req.user.id,
        pl.id,
        pl.url
      );
      row = db.prepare('SELECT * FROM playlist_syncs WHERE group_id = ? AND user_id = ?').get(req.groupId, req.user.id);
    }
    const result = (await syncPlaylist({ ...row, last_uris: null })) || { added: 0, missing: 0 };
    res.json({ url: row.url, ...result });
  }));

  // 同期を止める (Spotify 上のプレイリストはそのまま残る)
  app.delete('/api/groups/:id/spotify-sync', requireUser, requireMember, (req, res) => {
    db.prepare('DELETE FROM playlist_syncs WHERE group_id = ? AND user_id = ?').run(req.groupId, req.user.id);
    res.json({ ok: true });
  });

  // Apple Music は API でプレイリストから曲を削除できないため、その時点の曲で1回だけ作成する
  app.post('/api/groups/:id/export', requireUser, requireMember, wrap(async (req, res) => {
    const conn = await getConnection(req.user.id, 'apple');
    if (!conn) return res.status(400).json({ error: 'Apple Music が未連携です' });
    const group = db.prepare('SELECT name FROM groups WHERE id = ?').get(req.groupId);
    const tracks = activeTracks(req.groupId);
    if (tracks.length === 0) return res.status(400).json({ error: '24時間以内のストーリーがありません' });
    const date = new Date().toLocaleDateString('ja-JP', { timeZone: env.TZ || 'Asia/Tokyo' });
    const result = await providers.apple.createPlaylist(conn.access_token, {
      name: `${group.name} の24h (${date})`,
      description: 'グループのみんなが最近聴いていた曲 — Music Story で作成',
      tracks,
      storefront: conn.storefront || 'jp',
    });
    res.json(result);
  }));

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // エラーハンドラー
  app.use((err, _req, res, _next) => {
    // 自前のエラー (expose) と express のパースエラーのみメッセージを返す
    const status = err.expose && err.status ? err.status : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'サーバーエラーが発生しました' : err.message });
  });

  // 失効した曲の削除と Spotify プレイリストの入れ替えを定期実行 (既定: 5分ごと)
  purgeExpired(db);
  const intervalMs = Number(env.SYNC_INTERVAL_MS) || 5 * 60 * 1000;
  const timer = setInterval(() => syncAll().catch((e) => console.error(e)), intervalMs);
  timer.unref();

  return { app, db, providers, syncAll };
}

module.exports = { createApp };
