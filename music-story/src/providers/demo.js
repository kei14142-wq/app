// API キーなしで動作確認するためのデモ用プロバイダー (架空の曲)
const CATALOG = [
  ['Neon Harbor', 'Midnight Ferry', 'Low Tide'],
  ['夜明けのリフレイン', 'ソラノオト', '透明な朝'],
  ['Paper Satellites', 'The Quiet Orbit', 'Drift'],
  ['Saturday Static', 'Velvet Signal', 'Weekend FM'],
  ['雨音ダイアリー', 'あおいろ', 'しずく'],
  ['Golden Hour Loop', 'Coastline Club', 'Sunset Tapes'],
  ['City Pop Mirage', 'Mirror Lane', '1987'],
  ['Moss & Marble', 'Fern Arcade', 'Greenhouse'],
  ['深夜二時のメロディ', 'ネオンテトラ', '午前零時'],
  ['Slow Motion Fireworks', 'Hana Lights', 'Summer Reel'],
  ['Lighthouse Radio', 'North Pier', 'Signals'],
  ['Cassette Heart', 'Retro Bloom', 'Rewind'],
];

function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function createDemo() {
  async function recentlyPlayed(userKey) {
    // ユーザーごとに違う「最近の曲」を返す
    const seed = hash(userKey);
    const now = Date.now();
    return CATALOG.map((c, i) => ({ c, i, k: hash(`${seed}:${i}`) }))
      .sort((a, b) => a.k - b.k)
      .slice(0, 8)
      .map(({ c, i }, n) => ({
        provider: 'demo',
        id: `demo-${i}`,
        title: c[0],
        artist: c[1],
        album: c[2],
        artworkUrl: null,
        previewUrl: null,
        isrc: null,
        externalUrl: null,
        playedAt: now - n * 37 * 60 * 1000,
      }));
  }
  return { name: 'demo', enabled: true, recentlyPlayed };
}

module.exports = { createDemo };
