// Apple Music API 連携
// - デベロッパートークン: サーバーで ES256 JWT を署名 (MusicKit キーが必要)
// - ミュージックユーザートークン: ブラウザの MusicKit JS で authorize() して取得
const crypto = require('node:crypto');

const API = 'https://api.music.apple.com/v1';
const DEV_TOKEN_TTL_SEC = 60 * 60 * 24 * 30; // 30日 (上限は約6ヶ月)

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function createApple(config) {
  const { teamId, keyId, privateKey } = config;
  const enabled = Boolean(teamId && keyId && privateKey);
  let cached = null;

  function developerToken() {
    if (!enabled) throw new Error('Apple Music is not configured');
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.exp - 3600 > now) return cached.token;
    const header = { alg: 'ES256', kid: keyId };
    const payload = { iss: teamId, iat: now, exp: now + DEV_TOKEN_TTL_SEC };
    const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const sig = crypto.sign('sha256', Buffer.from(input), {
      key: privateKey.replace(/\\n/g, '\n'),
      dsaEncoding: 'ieee-p1363',
    });
    cached = { token: `${input}.${b64url(sig)}`, exp: payload.exp };
    return cached.token;
  }

  async function api(userToken, path, init = {}) {
    const headers = {
      Authorization: `Bearer ${developerToken()}`,
      'Content-Type': 'application/json',
      ...init.headers,
    };
    if (userToken) headers['Music-User-Token'] = userToken;
    const res = await fetch(API + path, { ...init, headers });
    if (!res.ok) {
      const err = new Error(`Apple Music API ${res.status} ${path}: ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  function normalize(item) {
    const a = item.attributes || {};
    // ライブラリ曲の場合はカタログ ID を優先 (他ユーザーでも参照可能にするため)
    const id = a.playParams?.catalogId || item.id;
    return {
      provider: 'apple',
      id,
      title: a.name,
      artist: a.artistName,
      album: a.albumName || null,
      artworkUrl: a.artwork?.url ? a.artwork.url.replace('{w}', '600').replace('{h}', '600') : null,
      previewUrl: a.previews?.[0]?.url || null,
      isrc: a.isrc || null,
      externalUrl: a.url || null,
      playedAt: null,
    };
  }

  async function storefront(userToken) {
    const json = await api(userToken, '/me/storefront');
    return json?.data?.[0]?.id || 'jp';
  }

  async function recentlyPlayed(userToken) {
    const out = [];
    const seen = new Set();
    // limit の上限は 10 のため offset で数ページ取得
    for (let offset = 0; offset < 30; offset += 10) {
      const json = await api(userToken, `/me/recent/played/tracks?limit=10&offset=${offset}&types=songs,library-songs`);
      const data = json?.data || [];
      for (const item of data) {
        const t = normalize(item);
        if (!t.title || seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
      }
      if (data.length < 10) break;
    }
    return out;
  }

  async function resolve(sf, track) {
    if (track.provider === 'apple' && /^\d+$/.test(track.id)) return track.id;
    if (track.isrc) {
      const json = await api(null, `/catalog/${sf}/songs?filter[isrc]=${encodeURIComponent(track.isrc)}`);
      if (json?.data?.[0]) return json.data[0].id;
    }
    const term = `${track.title} ${track.artist.split(',')[0]}`;
    const json = await api(null, `/catalog/${sf}/search?types=songs&limit=1&term=${encodeURIComponent(term)}`);
    return json?.results?.songs?.data?.[0]?.id || null;
  }

  async function createPlaylist(userToken, { name, description, tracks, storefront: sf = 'jp' }) {
    const ids = [];
    for (const t of tracks) {
      const id = await resolve(sf, t).catch(() => null);
      if (id && !ids.includes(id)) ids.push(id);
    }
    await api(userToken, '/me/library/playlists', {
      method: 'POST',
      body: JSON.stringify({
        attributes: { name, description },
        relationships: { tracks: { data: ids.map((id) => ({ id, type: 'songs' })) } },
      }),
    });
    return { url: null, added: ids.length, missing: tracks.length - ids.length };
  }

  return { name: 'apple', enabled, developerToken, storefront, recentlyPlayed, createPlaylist };
}

module.exports = { createApple };
