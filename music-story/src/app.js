import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createItunes } from './itunes.js';
import { jstDay, addDays, streak, DAY_MS } from './time.js';

const COLORS = ['#ff5f6d', '#ffc371', '#4facfe', '#43e97b', '#a18cd1', '#f093fb', '#30cfd0', '#f6d365'];
export const REACTIONS = ['🔥', '❤️', '😭', '🕺', '👀'];

// ---------- DB ヘルパー (D1) ----------
const one = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();

function randomString(len, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function purgeExpired(db, now = Date.now()) {
  const r = await run(db, 'DELETE FROM posts WHERE expires_at <= ?', now);
  return r.meta.changes;
}

async function streaksFor(db, userIds, today) {
  if (!userIds.length) return {};
  const since = addDays(today, -400);
  const rows = await all(
    db,
    `SELECT user_id, day FROM post_days WHERE day >= ? AND user_id IN (${userIds.map(() => '?').join(',')})`,
    since,
    ...userIds
  );
  const byUser = {};
  for (const r of rows) (byUser[r.user_id] ||= []).push(r.day);
  return Object.fromEntries(userIds.map((id) => [id, streak(byUser[id] || [], today)]));
}

const postToJson = (p) => ({
  id: p.id,
  user_id: p.user_id,
  day: p.day,
  trackId: p.track_id,
  title: p.title,
  artist: p.artist,
  album: p.album,
  artworkUrl: p.artwork_url,
  previewUrl: p.preview_url,
  appleUrl: p.apple_url,
  caption: p.caption,
  created_at: p.created_at,
  expires_at: p.expires_at,
});

export function createApp({ itunes: itunesOverride } = {}) {
  const app = new Hono();
  const itunes = itunesOverride || createItunes();

  // セッション
  app.use('/api/*', async (c, next) => {
    const token = getCookie(c, 'sid');
    if (token) {
      c.set('user', await one(c.env.DB, 'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?', token));
    }
    await next();
  });

  const auth = (c) => {
    const user = c.get('user');
    if (!user) throw new HttpError(401, 'ログインが必要です');
    return user;
  };

  async function requireMember(c) {
    const user = auth(c);
    const gid = Number(c.req.param('id'));
    const m = await one(c.env.DB, 'SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?', gid, user.id);
    if (!m) throw new HttpError(404, 'グループが見つかりません');
    return { user, gid };
  }

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: 'サーバーエラーが発生しました' }, 500);
  });

  const body = async (c) => c.req.json().catch(() => ({}));

  // ---------- アカウント (ニックネームだけ) ----------
  app.post('/api/login', async (c) => {
    const name = String((await body(c)).name || '').trim().slice(0, 20);
    if (!name) throw new HttpError(400, 'ニックネームを入力してください');
    const now = Date.now();
    const color = COLORS[crypto.getRandomValues(new Uint8Array(1))[0] % COLORS.length];
    const user = await one(c.env.DB, 'INSERT INTO users (name, color, created_at) VALUES (?, ?, ?) RETURNING id, name, color', name, color, now);
    const token = randomString(40, 'abcdefghijklmnopqrstuvwxyz0123456789');
    await run(c.env.DB, 'INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', token, user.id, now);
    setCookie(c, 'sid', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: new URL(c.req.url).protocol === 'https:',
      maxAge: 60 * 60 * 24 * 400,
    });
    return c.json(user);
  });

  app.post('/api/logout', async (c) => {
    const token = getCookie(c, 'sid');
    if (token) await run(c.env.DB, 'DELETE FROM sessions WHERE token = ?', token);
    deleteCookie(c, 'sid', { path: '/' });
    return c.json({ ok: true });
  });

  app.patch('/api/me', async (c) => {
    const user = auth(c);
    const name = String((await body(c)).name || '').trim().slice(0, 20);
    if (!name) throw new HttpError(400, 'ニックネームを入力してください');
    await run(c.env.DB, 'UPDATE users SET name = ? WHERE id = ?', name, user.id);
    return c.json({ ok: true });
  });

  // ---------- ホーム ----------
  app.get('/api/home', async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ user: null });
    const db = c.env.DB;
    const now = Date.now();
    const today = jstDay(now);
    const myPost = await one(db, 'SELECT * FROM posts WHERE user_id = ? AND day = ? AND expires_at > ?', user.id, today, now);
    const groups = await all(
      db,
      `SELECT g.id, g.name,
         (SELECT COUNT(*) FROM group_members m2 WHERE m2.group_id = g.id) AS member_count,
         (SELECT COUNT(*) FROM group_members m3 JOIN posts p ON p.user_id = m3.user_id
            WHERE m3.group_id = g.id AND p.day = ? AND p.expires_at > ?) AS posted_today
       FROM groups g JOIN group_members m ON m.group_id = g.id
       WHERE m.user_id = ? ORDER BY m.joined_at DESC`,
      today,
      now,
      user.id
    );
    const streaks = await streaksFor(db, [user.id], today);
    return c.json({
      user: { id: user.id, name: user.name, color: user.color },
      today,
      myPost: myPost ? postToJson(myPost) : null,
      streak: streaks[user.id],
      groups,
    });
  });

  // ---------- 曲の投稿 ----------
  app.get('/api/resolve', async (c) => {
    auth(c);
    const url = String(c.req.query('url') || '');
    return c.json({ tracks: await itunes.resolveLink(url) });
  });

  app.post('/api/posts', async (c) => {
    const user = auth(c);
    const db = c.env.DB;
    const b = await body(c);
    const now = Date.now();
    const today = jstDay(now);
    const existing = await one(db, 'SELECT id FROM posts WHERE user_id = ? AND day = ?', user.id, today);
    if (existing) throw new HttpError(409, '今日の1曲はもう投稿済みです');
    // 改ざん防止: 曲情報はクライアントから受け取らず、iTunes から取り直す
    const track = await itunes.lookup(b.trackId);
    if (!track) throw new HttpError(400, '曲が見つかりませんでした');
    const caption = String(b.caption || '').trim().slice(0, 100) || null;
    const post = await one(
      db,
      `INSERT INTO posts (user_id, day, track_id, title, artist, album, artwork_url, preview_url, apple_url, caption, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      user.id,
      today,
      track.trackId,
      track.title,
      track.artist,
      track.album,
      track.artworkUrl,
      track.previewUrl,
      track.appleUrl,
      caption,
      now,
      now + DAY_MS
    );
    await run(db, 'INSERT OR IGNORE INTO post_days (user_id, day) VALUES (?, ?)', user.id, today);
    const streaks = await streaksFor(db, [user.id], today);
    return c.json({ post: postToJson(post), streak: streaks[user.id] });
  });

  // 今日の投稿を取り消す (選び直し用)。連続記録の日付は残す
  app.delete('/api/posts/today', async (c) => {
    const user = auth(c);
    const r = await run(c.env.DB, 'DELETE FROM posts WHERE user_id = ? AND day = ?', user.id, jstDay());
    return c.json({ ok: r.meta.changes > 0 });
  });

  // 投稿が自分と同じグループのメンバーのもので、自分が今日投稿済みなら閲覧可
  async function visiblePost(c) {
    const user = auth(c);
    const db = c.env.DB;
    const now = Date.now();
    const post = await one(
      db,
      `SELECT p.* FROM posts p WHERE p.id = ? AND p.expires_at > ? AND EXISTS (
         SELECT 1 FROM group_members a JOIN group_members b ON a.group_id = b.group_id
         WHERE a.user_id = ? AND b.user_id = p.user_id)`,
      Number(c.req.param('pid')),
      now,
      user.id
    );
    if (!post) throw new HttpError(404, '投稿は期限切れです');
    if (post.user_id !== user.id) {
      const mine = await one(db, 'SELECT 1 AS ok FROM posts WHERE user_id = ? AND day = ?', user.id, jstDay(now));
      if (!mine) throw new HttpError(403, '今日の1曲を投稿すると見られます');
    }
    return { user, post };
  }

  app.post('/api/posts/:pid/view', async (c) => {
    const { user, post } = await visiblePost(c);
    if (post.user_id !== user.id) {
      await run(c.env.DB, 'INSERT OR IGNORE INTO post_views (post_id, user_id, viewed_at) VALUES (?, ?, ?)', post.id, user.id, Date.now());
    }
    return c.json({ ok: true });
  });

  app.post('/api/posts/:pid/react', async (c) => {
    const { user, post } = await visiblePost(c);
    const emoji = String((await body(c)).emoji || '');
    if (!REACTIONS.includes(emoji)) throw new HttpError(400, 'invalid reaction');
    const del = await run(c.env.DB, 'DELETE FROM reactions WHERE post_id = ? AND user_id = ? AND emoji = ?', post.id, user.id, emoji);
    if (!del.meta.changes) {
      await run(c.env.DB, 'INSERT INTO reactions (post_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)', post.id, user.id, emoji, Date.now());
    }
    return c.json({ active: !del.meta.changes });
  });

  // ---------- グループ ----------
  app.post('/api/groups', async (c) => {
    const user = auth(c);
    const name = String((await body(c)).name || '').trim().slice(0, 30);
    if (!name) throw new HttpError(400, 'グループ名を入力してください');
    const now = Date.now();
    const g = await one(
      c.env.DB,
      'INSERT INTO groups (name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?) RETURNING id, name, invite_code',
      name,
      randomString(10),
      user.id,
      now
    );
    await run(c.env.DB, 'INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)', g.id, user.id, now);
    return c.json(g);
  });

  // 招待リンクのプレビュー (未ログインでもグループ名だけ見られる)
  app.get('/api/invite/:code', async (c) => {
    const g = await one(
      c.env.DB,
      `SELECT g.name, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count
       FROM groups g WHERE g.invite_code = ?`,
      c.req.param('code').toUpperCase()
    );
    if (!g) throw new HttpError(404, '招待リンクが無効です');
    return c.json(g);
  });

  app.post('/api/invite/:code/join', async (c) => {
    const user = auth(c);
    const g = await one(c.env.DB, 'SELECT id, name FROM groups WHERE invite_code = ?', c.req.param('code').toUpperCase());
    if (!g) throw new HttpError(404, '招待リンクが無効です');
    await run(c.env.DB, 'INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)', g.id, user.id, Date.now());
    return c.json(g);
  });

  app.get('/api/groups/:id', async (c) => {
    const { user, gid } = await requireMember(c);
    const db = c.env.DB;
    const now = Date.now();
    const today = jstDay(now);
    const group = await one(db, 'SELECT id, name, invite_code, created_by FROM groups WHERE id = ?', gid);
    const members = await all(
      db,
      `SELECT u.id, u.name, u.color FROM group_members m JOIN users u ON u.id = m.user_id
       WHERE m.group_id = ? ORDER BY m.joined_at`,
      gid
    );
    const streaks = await streaksFor(db, members.map((m) => m.id), today);
    for (const m of members) m.streak = streaks[m.id];

    const unlocked = Boolean(await one(db, 'SELECT 1 AS ok FROM posts WHERE user_id = ? AND day = ?', user.id, today));
    const rows = await all(
      db,
      `SELECT p.*, EXISTS (SELECT 1 FROM post_views v WHERE v.post_id = p.id AND v.user_id = ?) AS viewed,
         (SELECT COUNT(*) FROM post_views v WHERE v.post_id = p.id) AS view_count
       FROM posts p JOIN group_members m ON m.user_id = p.user_id AND m.group_id = ?
       WHERE p.expires_at > ? ORDER BY p.created_at DESC`,
      user.id,
      gid,
      now
    );
    const posts = [];
    for (const p of rows) {
      const isMine = p.user_id === user.id;
      if (!unlocked && !isMine) {
        // 未投稿の人には中身を送らない
        posts.push({ id: p.id, user_id: p.user_id, day: p.day, created_at: p.created_at, locked: true });
        continue;
      }
      const reactions = await all(
        db,
        'SELECT r.emoji, r.user_id, u.name FROM reactions r JOIN users u ON u.id = r.user_id WHERE r.post_id = ? ORDER BY r.created_at',
        p.id
      );
      posts.push({ ...postToJson(p), viewed: Boolean(p.viewed) || isMine, view_count: p.view_count, reactions });
    }
    return c.json({ group, me: user.id, today, unlocked, members, posts, reactions: REACTIONS });
  });

  // メンバーを外す (作成者は誰でも、それ以外は自分だけ = 退出)
  app.delete('/api/groups/:id/members/:uid', async (c) => {
    const { user, gid } = await requireMember(c);
    const target = Number(c.req.param('uid'));
    const group = await one(c.env.DB, 'SELECT created_by FROM groups WHERE id = ?', gid);
    if (target !== user.id && group.created_by !== user.id) throw new HttpError(403, '作成者だけがメンバーを外せます');
    await run(c.env.DB, 'DELETE FROM group_members WHERE group_id = ? AND user_id = ?', gid, target);
    const left = await one(c.env.DB, 'SELECT COUNT(*) AS n FROM group_members WHERE group_id = ?', gid);
    if (!left.n) await run(c.env.DB, 'DELETE FROM groups WHERE id = ?', gid);
    return c.json({ ok: true });
  });

  return app;
}
