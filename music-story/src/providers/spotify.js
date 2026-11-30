// Spotify Web API 連携
// 必要スコープ: 最近再生した曲の取得 + プレイリスト作成
const SCOPES = [
  'user-read-recently-played',
  'playlist-modify-private',
  'playlist-modify-public',
].join(' ');

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';

function createSpotify(config) {
  const { clientId, clientSecret, redirectUri } = config;
  const enabled = Boolean(clientId && clientSecret);

  function authUrl(state) {
    const p = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      scope: SCOPES,
      redirect_uri: redirectUri,
      state,
    });
    return `${ACCOUNTS}/authorize?${p}`;
  }

  async function tokenRequest(params) {
    const res = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
      },
      body: new URLSearchParams(params),
    });
    if (!res.ok) throw new Error(`Spotify token error ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + (json.expires_in - 60) * 1000,
    };
  }

  const exchangeCode = (code) =>
    tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  const refresh = (refreshToken) =>
    tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });

  async function api(token, path, init = {}) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
    });
    if (!res.ok) {
      const err = new Error(`Spotify API ${res.status} ${path}: ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  function normalize(t, playedAt) {
    return {
      provider: 'spotify',
      id: t.id,
      title: t.name,
      artist: (t.artists || []).map((a) => a.name).join(', '),
      album: t.album?.name || null,
      artworkUrl: t.album?.images?.[0]?.url || null,
      previewUrl: t.preview_url || null,
      isrc: t.external_ids?.isrc || null,
      externalUrl: t.external_urls?.spotify || null,
      playedAt: playedAt ? Date.parse(playedAt) : null,
    };
  }

  async function recentlyPlayed(token) {
    const json = await api(token, '/me/player/recently-played?limit=50');
    const seen = new Set();
    const out = [];
    for (const item of json.items || []) {
      if (!item.track || seen.has(item.track.id)) continue;
      seen.add(item.track.id);
      out.push(normalize(item.track, item.played_at));
    }
    return out;
  }

  // 他サービスの曲を Spotify の曲 URI に解決 (ISRC 優先、なければ曲名+アーティスト)
  const resolveCache = new Map();
  async function resolve(token, track) {
    if (track.provider === 'spotify') return `spotify:track:${track.id}`;
    const key = `${track.provider}:${track.id}`;
    if (resolveCache.has(key)) return resolveCache.get(key);
    const queries = [];
    if (track.isrc) queries.push(`isrc:${track.isrc}`);
    queries.push(`track:${track.title} artist:${track.artist.split(',')[0]}`);
    let uri = null;
    for (const q of queries) {
      const json = await api(token, `/search?type=track&limit=1&q=${encodeURIComponent(q)}`);
      uri = json.tracks?.items?.[0]?.uri || null;
      if (uri) break;
    }
    resolveCache.set(key, uri);
    return uri;
  }

  async function resolveUris(token, tracks) {
    const uris = [];
    let missing = 0;
    for (const t of tracks) {
      const uri = await resolve(token, t).catch(() => null);
      if (!uri) missing++;
      else if (!uris.includes(uri)) uris.push(uri);
    }
    return { uris, missing };
  }

  async function createEmptyPlaylist(token, { name, description }) {
    const body = JSON.stringify({ name, description, public: false });
    let playlist;
    try {
      playlist = await api(token, '/me/playlists', { method: 'POST', body });
    } catch (e) {
      // 旧エンドポイントへのフォールバック
      const me = await api(token, '/me');
      playlist = await api(token, `/users/${encodeURIComponent(me.id)}/playlists`, { method: 'POST', body });
    }
    return { id: playlist.id, url: playlist.external_urls?.spotify || null };
  }

  // プレイリストの中身を丸ごと置き換える (最大100曲)。空配列なら空にする
  async function replaceItems(token, playlistId, uris) {
    const body = JSON.stringify({ uris: uris.slice(0, 100) });
    try {
      await api(token, `/playlists/${playlistId}/items`, { method: 'PUT', body });
    } catch (e) {
      if (e.status === 404) {
        // 新エンドポイントが無い場合は旧エンドポイント。プレイリスト自体が無ければ再度 404
        await api(token, `/playlists/${playlistId}/tracks`, { method: 'PUT', body });
      } else {
        throw e;
      }
    }
  }

  return { name: 'spotify', enabled, authUrl, exchangeCode, refresh, recentlyPlayed, resolveUris, createEmptyPlaylist, replaceItems };
}

module.exports = { createSpotify };
