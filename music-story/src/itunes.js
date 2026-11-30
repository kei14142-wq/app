// iTunes Search API (無料・キー不要) で曲情報を取得する
// 検索はブラウザから直接行い、サーバーは投稿時に trackId で正規の曲情報を取り直す
const BASE = 'https://itunes.apple.com';
const COUNTRY = 'JP';

export function normalizeItunes(r) {
  if (!r || r.kind !== 'song' || !r.trackId) return null;
  return {
    trackId: String(r.trackId),
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName || null,
    artworkUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '600x600bb') : null,
    previewUrl: r.previewUrl || null,
    appleUrl: r.trackViewUrl ? r.trackViewUrl.replace(/[?&]uo=\d+/, '') : null,
  };
}

export function createItunes(fetchImpl = fetch) {
  async function get(path, params) {
    const qs = new URLSearchParams({ country: COUNTRY, lang: 'ja_jp', ...params });
    const res = await fetchImpl(`${BASE}${path}?${qs}`);
    if (!res.ok) throw new Error(`iTunes ${res.status}`);
    return res.json();
  }

  async function lookup(trackId) {
    if (!/^\d{1,15}$/.test(String(trackId))) return null;
    const json = await get('/lookup', { id: String(trackId), entity: 'song' });
    return normalizeItunes((json.results || []).find((r) => String(r.trackId) === String(trackId)));
  }

  async function search(term, limit = 10) {
    const json = await get('/search', { term, entity: 'song', limit: String(limit) });
    return (json.results || []).map(normalizeItunes).filter(Boolean);
  }

  // Spotify / Apple Music の共有リンクから候補曲を探す
  async function resolveLink(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return [];
    }
    if (u.hostname === 'music.apple.com' || u.hostname === 'itunes.apple.com') {
      // https://music.apple.com/jp/album/xxx/123?i=456 または /song/xxx/456
      const id = u.searchParams.get('i') || (u.pathname.includes('/song/') ? u.pathname.split('/').pop() : null);
      const song = id ? await lookup(id) : null;
      return song ? [song] : [];
    }
    if (u.hostname === 'open.spotify.com' && /\/track\/[A-Za-z0-9]+/.test(u.pathname)) {
      // Spotify の oEmbed (認証不要) で曲名を取り、iTunes で同じ曲を探す
      const clean = `https://open.spotify.com${u.pathname.replace(/^\/intl-[a-z]+/, '')}`;
      const res = await fetchImpl(`https://open.spotify.com/oembed?url=${encodeURIComponent(clean)}`);
      if (!res.ok) return [];
      const { title } = await res.json();
      return title ? search(title, 8) : [];
    }
    return [];
  }

  return { lookup, search, resolveLink };
}
