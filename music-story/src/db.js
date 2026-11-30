// SQLite (Node 組み込みの node:sqlite) を使ったデータ層
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const STORY_TTL_MS = 24 * 60 * 60 * 1000;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    );
    -- 音楽サービス連携 (provider: spotify | apple | demo)
    CREATE TABLE IF NOT EXISTS connections (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      access_token TEXT,
      refresh_token TEXT,
      expires_at INTEGER,
      storefront TEXT,
      PRIMARY KEY (user_id, provider)
    );
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_members (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (group_id, user_id)
    );
    -- ストーリー: 最後の曲が失効した時点で消える
    CREATE TABLE IF NOT EXISTS stories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      caption TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stories_group ON stories(group_id, expires_at);
    CREATE TABLE IF NOT EXISTS story_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      provider TEXT NOT NULL,
      provider_track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT NOT NULL,
      album TEXT,
      artwork_url TEXT,
      preview_url TEXT,
      isrc TEXT,
      external_url TEXT,
      played_at INTEGER,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS story_views (
      story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      viewed_at INTEGER NOT NULL,
      PRIMARY KEY (story_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS reactions (
      story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (story_id, user_id, emoji)
    );
    -- 自動更新する Spotify プレイリスト (グループ × ユーザー)
    CREATE TABLE IF NOT EXISTS playlist_syncs (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      playlist_id TEXT NOT NULL,
      url TEXT,
      last_uris TEXT,
      synced_at INTEGER,
      PRIMARY KEY (group_id, user_id)
    );
  `);
  // 旧スキーマからの移行: 曲ごとの失効時刻
  const cols = db.prepare('PRAGMA table_info(story_tracks)').all().map((c) => c.name);
  if (!cols.includes('expires_at')) {
    db.exec(`ALTER TABLE story_tracks ADD COLUMN expires_at INTEGER;
      UPDATE story_tracks SET expires_at = (SELECT expires_at FROM stories s WHERE s.id = story_id);`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_tracks_expiry ON story_tracks(expires_at)');
  return db;
}

// 曲の失効時刻: 再生時刻が分かる曲 (Spotify など) は「再生から24時間」、
// 分からない曲 (Apple Music) は「投稿から24時間」
function trackExpiry(track, now = Date.now()) {
  const base = track.playedAt && track.playedAt <= now ? track.playedAt : now;
  return base + STORY_TTL_MS;
}

// 失効した曲と、曲が残っていないストーリーを物理削除する (既読・リアクションは CASCADE)
function purgeExpired(db, now = Date.now()) {
  const tracks = db.prepare('DELETE FROM story_tracks WHERE expires_at <= ?').run(now).changes;
  const stories = db
    .prepare(
      `DELETE FROM stories WHERE expires_at <= ?
         OR NOT EXISTS (SELECT 1 FROM story_tracks t WHERE t.story_id = stories.id)`
    )
    .run(now).changes;
  return { tracks, stories };
}

module.exports = { openDb, purgeExpired, trackExpiry, STORY_TTL_MS };
