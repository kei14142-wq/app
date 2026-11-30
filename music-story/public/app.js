'use strict';
// Music Story フロントエンド (ビルド不要のバニラ JS)

const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const SLIDE_MS = 7000;
const PROVIDER_LABEL = { spotify: 'Spotify', apple: 'Apple Music', demo: 'デモ' };

let state = { user: null, connections: [], config: {} };

// ---------- ユーティリティ ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `エラー (${res.status})`);
  return json;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2800);
}

function hashHue(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

// アートワークがない曲は曲名から決まるグラデーションで表示
function artStyle(t) {
  if (t.artworkUrl) return `background-image:url('${esc(t.artworkUrl)}')`;
  const h = hashHue(t.title + t.artist);
  return `background-image:linear-gradient(135deg,hsl(${h} 80% 60%),hsl(${(h + 70) % 360} 70% 35%))`;
}
const artLetter = (t) => (t.artworkUrl ? '' : esc([...t.title][0] || '♪'));

function avatar(u, cls = '') {
  return `<span class="avatar ${cls}" style="background:${esc(u.color)}">${esc([...u.name][0] || '?')}</span>`;
}

function timeAgo(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'たった今';
  if (m < 60) return `${m}分前`;
  return `${Math.floor(m / 60)}時間前`;
}

function timeLeft(expiresAt) {
  const ms = Math.max(0, expiresAt - Date.now());
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `残り${h}時間${m}分` : `残り${m}分`;
}

function shortLeft(expiresAt) {
  const ms = Math.max(0, expiresAt - Date.now());
  return ms >= 3600000 ? `あと${Math.floor(ms / 3600000)}h` : `あと${Math.floor(ms / 60000)}m`;
}

function trackRow(t, extra = '') {
  return `
    <div class="art" style="${artStyle(t)}">${artLetter(t)}</div>
    <div class="grow">
      <div class="t">${esc(t.title)}</div>
      <div class="a">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</div>
      ${extra}
    </div>`;
}

// ---------- ルーティング ----------
async function loadMe() {
  const me = await api('/api/me');
  state = { user: me.user, connections: me.connections || [], config: me.config };
  $('#me').innerHTML = me.user
    ? `${avatar(me.user, 'sm')}<span>${esc(me.user.name)}</span>`
    : '';
}

async function route() {
  closeViewer(false);
  const hash = location.hash.slice(1) || '/';
  if (!state.user) return renderLogin();
  let m;
  if ((m = hash.match(/^\/g\/(\d+)\/new$/))) return renderCompose(Number(m[1]));
  if ((m = hash.match(/^\/g\/(\d+)$/))) return renderGroup(Number(m[1]));
  return renderHome();
}

window.addEventListener('hashchange', route);

// ---------- ログイン ----------
function renderLogin() {
  view.innerHTML = `
    <h1>最近の曲を、24時間だけシェア。</h1>
    <p class="lead">Spotify や Apple Music で最近聴いた曲を、仲間内のグループにストーリーとして投稿。<br>
    みんなの曲は24時間限定のグループプレイリストになります。</p>
    <form class="card stack" id="login">
      <input name="name" placeholder="ニックネーム" maxlength="24" autocomplete="nickname" required />
      <button class="btn primary block">はじめる</button>
    </form>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/login', { body: { name: e.target.name.value } });
      await loadMe();
      route();
    } catch (err) {
      toast(err.message);
    }
  };
}

// ---------- ホーム ----------
async function renderHome() {
  const { groups } = await api('/api/groups');
  const c = state.connections;
  const cfg = state.config;
  const service = (id, desc, button) => `
    <div class="service card">
      <span class="dot ${c.includes(id) ? 'on' : ''}"></span>
      <div class="label">${PROVIDER_LABEL[id]}<small>${desc}</small></div>
      ${button}
    </div>`;
  const toggle = (id, cls) =>
    c.includes(id)
      ? `<button class="btn ghost sm" data-disconnect="${id}">解除</button>`
      : `<button class="btn ${cls} sm" data-connect="${id}">連携する</button>`;

  view.innerHTML = `
    <h2>グループ</h2>
    <div id="groups">
      ${
        groups.length
          ? groups
              .map(
                (g) => `
        <a class="group-item" href="#/g/${g.id}">
          <div class="grow">
            <div class="name">${esc(g.name)}</div>
            <small>${g.member_count}人 · 24h以内のストーリー ${g.active_stories}件</small>
          </div>
          ${g.unseen ? `<span class="badge">${g.unseen}</span>` : ''}
        </a>`
              )
              .join('')
          : '<div class="empty">まだグループがありません。<br>作成するか、招待コードで参加しましょう。</div>'
      }
    </div>
    <div class="card stack" style="margin-top:16px">
      <form class="row" id="create"><input class="grow" name="name" placeholder="新しいグループ名" maxlength="40" required /><button class="btn primary">作成</button></form>
      <form class="row" id="join"><input class="grow" name="code" placeholder="招待コード" maxlength="6" required style="text-transform:uppercase" /><button class="btn">参加</button></form>
    </div>

    <h2>音楽サービス</h2>
    <div class="services">
      ${cfg.spotify ? service('spotify', '最近再生した曲 · プレイリスト保存', toggle('spotify', 'spotify')) : ''}
      ${cfg.apple ? service('apple', '最近再生した曲 · ライブラリに保存', toggle('apple', 'apple')) : ''}
      ${service('demo', 'APIキーなしで試せる架空の曲', toggle('demo', ''))}
      ${
        !cfg.spotify || !cfg.apple
          ? `<p class="empty" style="padding:8px">${[!cfg.spotify && 'Spotify', !cfg.apple && 'Apple Music']
              .filter(Boolean)
              .join(' / ')} はサーバー側で未設定です (README を参照)</p>`
          : ''
      }
    </div>
    <p style="text-align:center;margin-top:32px"><button class="btn ghost sm" id="logout">ログアウト</button></p>`;

  $('#create').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const g = await api('/api/groups', { body: { name: e.target.name.value } });
      location.hash = `#/g/${g.id}`;
    } catch (err) {
      toast(err.message);
    }
  };
  $('#join').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const g = await api('/api/groups/join', { body: { code: e.target.code.value } });
      location.hash = `#/g/${g.id}`;
    } catch (err) {
      toast(err.message);
    }
  };
  $('#logout').onclick = async () => {
    await api('/api/logout', { method: 'POST' });
    await loadMe();
    route();
  };
  view.querySelectorAll('[data-connect]').forEach((b) => (b.onclick = () => connect(b.dataset.connect)));
  view.querySelectorAll('[data-disconnect]').forEach(
    (b) =>
      (b.onclick = async () => {
        await api(`/api/connections/${b.dataset.disconnect}`, { method: 'DELETE' });
        await loadMe();
        renderHome();
      })
  );
}

// ---------- サービス連携 ----------
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('MusicKit の読み込みに失敗しました'));
    document.head.appendChild(s);
  });
}

async function getMusicKit() {
  if (!window.MusicKit) {
    const loaded = new Promise((r) => document.addEventListener('musickitloaded', r, { once: true }));
    await loadScript('https://js-cdn.music.apple.com/musickit/v3/musickit.js');
    if (!window.MusicKit) await loaded;
  }
  const { token } = await api('/api/apple/developer-token');
  await MusicKit.configure({ developerToken: token, app: { name: 'Music Story', build: '1.0.0' } });
  return MusicKit.getInstance();
}

async function connect(provider) {
  try {
    if (provider === 'spotify') {
      location.href = '/auth/spotify';
      return;
    }
    if (provider === 'apple') {
      const mk = await getMusicKit();
      const musicUserToken = await mk.authorize();
      await api('/api/apple/connect', { body: { musicUserToken } });
    }
    if (provider === 'demo') await api('/api/demo/connect', { method: 'POST' });
    await loadMe();
    toast(`${PROVIDER_LABEL[provider]} と連携しました`);
    route();
  } catch (err) {
    toast(err.message || '連携に失敗しました');
  }
}

// ---------- グループ画面 ----------
let currentGroup = null;

async function renderGroup(id) {
  let data;
  try {
    data = await api(`/api/groups/${id}`);
  } catch (err) {
    toast(err.message);
    location.hash = '#/';
    return;
  }
  currentGroup = data;
  const { group, members, stories, me } = data;
  const memberById = Object.fromEntries(members.map((m) => [m.id, m]));

  // ユーザーごとにストーリーをまとめる (自分を先頭、未読を優先)
  const byUser = new Map();
  for (const s of stories) {
    if (!byUser.has(s.user_id)) byUser.set(s.user_id, []);
    byUser.get(s.user_id).push(s);
  }
  const reels = [...byUser.entries()]
    .map(([uid, list]) => ({
      user: memberById[uid],
      stories: list,
      seen: uid === me || list.every((s) => s.viewed),
      latest: Math.max(...list.map((s) => s.created_at)),
    }))
    .sort((a, b) => (a.user.id === me ? -1 : b.user.id === me ? 1 : a.seen - b.seen || b.latest - a.latest));
  data.reels = reels;
  const mine = byUser.get(me) || [];

  // 24時間プレイリスト = 有効なストーリーの全曲
  const playlist = [];
  for (const s of stories) for (const t of s.tracks) playlist.push({ ...t, by: memberById[s.user_id], storyId: s.id });
  playlist.sort((a, b) => b.expiresAt - a.expiresAt); // 新しく聴かれた曲が上

  const hasSpotify = state.connections.includes('spotify');
  const hasApple = state.connections.includes('apple');
  const sync = data.sync;

  view.innerHTML = `
    <div class="row"><a href="#/" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">${esc(group.name)}</h1></div>
    <p class="lead" style="margin-top:8px">${members.length}人 · 招待コード <span class="invite">${esc(group.invite_code)}</span>
      <button class="btn ghost sm" id="copy">コピー</button></p>

    <div class="rings">
      <button class="ring-item add" id="add">
        <span class="ring">${avatar(state.user)}<span class="plus">+</span></span>
        <span class="who">追加</span>
      </button>
      ${reels
        .map(
          (r, i) => `
        <button class="ring-item ${r.seen ? 'seen' : ''}" data-reel="${i}">
          <span class="ring">${avatar(r.user)}</span>
          <span class="who">${r.user.id === me ? 'あなた' : esc(r.user.name)}</span>
          <span class="left">${shortLeft(Math.min(...r.stories.map((s) => s.expires_at)))}</span>
        </button>`
        )
        .join('')}
    </div>

    <h2 class="row"><span class="grow">24時間プレイリスト · ${playlist.length}曲</span></h2>
    ${
      playlist.length
        ? `<ul class="tracks card">${playlist
            .map(
              (t) =>
                `<li class="track">${trackRow(
                  t,
                  `<div class="by">${esc(t.by.name)} が聴いてた <span class="prov">${PROVIDER_LABEL[t.provider]}</span> · ${shortLeft(t.expiresAt)}</div>`
                )}</li>`
            )
            .join('')}</ul>`
        : `<div class="empty card">まだ誰も投稿していません。<br>最近聴いた曲をシェアしてみましょう 🎧</div>`
    }
    <p class="empty" style="padding:8px 0 0;text-align:left;font-size:13px">曲は<b>再生から24時間</b>で自動的に消えます（Apple Music の曲は投稿から24時間）</p>

    ${
      hasSpotify
        ? sync
          ? `<div class="card stack" style="margin-top:12px">
               <div><b>🔄 Spotify プレイリストを自動更新中</b><br>
               <small style="color:var(--muted)">曲が追加・失効するたびに中身が入れ替わります${sync.synced_at ? `（最終更新 ${timeAgo(sync.synced_at)}）` : ''}</small></div>
               <div class="row">
                 ${sync.url ? `<a class="btn spotify grow" href="${esc(sync.url)}" target="_blank" rel="noopener">Spotify で開く</a>` : ''}
                 <button class="btn ghost" id="sync-stop">停止</button>
               </div>
             </div>`
          : `<button class="btn spotify block" id="sync-start" style="margin-top:12px">Spotify に自動更新プレイリストを作る</button>`
        : '<p class="empty" style="padding:8px">Spotify を連携すると、24時間で自動的に入れ替わるプレイリストを作れます</p>'
    }
    ${hasApple && playlist.length ? '<button class="btn apple block" id="apple-export" style="margin-top:10px">Apple Music に保存（今の曲で1回だけ）</button>' : ''}

    ${
      mine.length
        ? `<h2>あなたのストーリー</h2>
           <div class="stack">${mine
             .map(
               (s) => `
             <div class="card row">
               <div class="grow"><div>${s.tracks.length}曲 · 既読 ${s.view_count}人</div>
               <small style="color:var(--muted)" class="countdown">${timeLeft(s.expires_at)}で消えます</small></div>
               <button class="btn ghost sm" data-delete="${s.id}">削除</button>
             </div>`
             )
             .join('')}</div>`
        : ''
    }`;

  $('#add').onclick = () => (location.hash = `#/g/${id}/new`);
  $('#copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(group.invite_code);
      toast('招待コードをコピーしました');
    } catch {
      toast(group.invite_code);
    }
  };
  view.querySelectorAll('[data-reel]').forEach((b) => (b.onclick = () => openViewer(Number(b.dataset.reel))));
  view.querySelectorAll('[data-delete]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm('このストーリーを削除しますか？')) return;
        await api(`/api/stories/${b.dataset.delete}`, { method: 'DELETE' });
        renderGroup(id);
      })
  );
  const syncStart = $('#sync-start');
  if (syncStart)
    syncStart.onclick = async () => {
      syncStart.disabled = true;
      syncStart.textContent = '作成中…';
      try {
        const r = await api(`/api/groups/${id}/spotify-sync`, { method: 'POST' });
        toast(`プレイリストを作成しました（${r.added}曲${r.missing ? `・${r.missing}曲は見つからず` : ''}）`);
        if (r.url) window.open(r.url, '_blank', 'noopener');
        renderGroup(id);
      } catch (err) {
        toast(err.message);
        syncStart.disabled = false;
        syncStart.textContent = 'Spotify に自動更新プレイリストを作る';
      }
    };
  const syncStop = $('#sync-stop');
  if (syncStop)
    syncStop.onclick = async () => {
      if (!confirm('自動更新を止めますか？（Spotify のプレイリスト自体は残ります）')) return;
      await api(`/api/groups/${id}/spotify-sync`, { method: 'DELETE' });
      renderGroup(id);
    };
  const appleBtn = $('#apple-export');
  if (appleBtn)
    appleBtn.onclick = async () => {
      appleBtn.disabled = true;
      try {
        const r = await api(`/api/groups/${id}/export`, { method: 'POST' });
        toast(`${r.added}曲を保存しました${r.missing ? `（${r.missing}曲は見つかりませんでした）` : ''}`);
      } catch (err) {
        toast(err.message);
      } finally {
        appleBtn.disabled = false;
      }
    };
}

// ---------- 投稿画面 ----------
async function renderCompose(groupId) {
  const available = ['spotify', 'apple', 'demo'].filter((p) => state.connections.includes(p));
  if (!available.length) {
    view.innerHTML = `
      <div class="row"><a href="#/g/${groupId}" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">ストーリーを追加</h1></div>
      <div class="empty card" style="margin-top:16px">先に音楽サービスを連携してください。<br><br><a class="btn primary" href="#/">連携する</a></div>`;
    return;
  }
  let provider = available[0];
  let tracks = [];
  const selected = new Set();

  view.innerHTML = `
    <div class="row"><a href="#/g/${groupId}" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">ストーリーを追加</h1></div>
    <p class="lead" style="margin-top:8px">最近聴いた曲から選んでください（最大10曲）。各曲は再生から24時間で自動的に消えます。</p>
    <div class="tabs" id="tabs">${available
      .map((p) => `<button data-p="${p}" class="${p === provider ? 'on' : ''}">${PROVIDER_LABEL[p]}</button>`)
      .join('')}</div>
    <ul class="tracks" id="list"><li class="empty">読み込み中…</li></ul>
    <textarea id="caption" placeholder="ひとこと（任意）" maxlength="140" style="margin-top:16px"></textarea>
    <div class="sticky-bottom"><div><button class="btn primary block" id="post" disabled>投稿する</button></div></div>`;

  const list = $('#list');
  const postBtn = $('#post');

  function update() {
    postBtn.disabled = selected.size === 0;
    postBtn.textContent = selected.size ? `${selected.size}曲を投稿する` : '曲を選んでください';
    list.querySelectorAll('.track').forEach((li) => {
      const on = selected.has(li.dataset.id);
      li.classList.toggle('selected', on);
      li.querySelector('.check').textContent = on ? [...selected].indexOf(li.dataset.id) + 1 : '';
    });
  }

  async function load() {
    list.innerHTML = '<li class="empty">読み込み中…</li>';
    selected.clear();
    update();
    try {
      ({ tracks } = await api(`/api/recent?provider=${provider}`));
    } catch (err) {
      list.innerHTML = `<li class="empty">${esc(err.message)}</li>`;
      return;
    }
    if (!tracks.length) {
      list.innerHTML = '<li class="empty">最近再生した曲が見つかりませんでした</li>';
      return;
    }
    list.innerHTML = tracks
      .map(
        (t) => `<li class="track selectable" data-id="${esc(t.id)}">${trackRow(
          t,
          `<div class="by">${t.playedAt ? `${timeAgo(t.playedAt)}に再生 · ` : ''}${timeLeft(t.expiresAt)}で消えます</div>`
        )}<span class="check"></span></li>`
      )
      .join('');
    list.querySelectorAll('.track').forEach(
      (li) =>
        (li.onclick = () => {
          const tid = li.dataset.id;
          if (selected.has(tid)) selected.delete(tid);
          else if (selected.size < 10) selected.add(tid);
          else toast('最大10曲までです');
          update();
        })
    );
    update();
  }

  $('#tabs').onclick = (e) => {
    const p = e.target.dataset?.p;
    if (!p || p === provider) return;
    provider = p;
    $('#tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
    load();
  };

  postBtn.onclick = async () => {
    postBtn.disabled = true;
    try {
      await api(`/api/groups/${groupId}/stories`, {
        body: { provider, trackIds: [...selected], caption: $('#caption').value },
      });
      toast('ストーリーを投稿しました 🎉');
      location.hash = `#/g/${groupId}`;
    } catch (err) {
      toast(err.message);
      postBtn.disabled = false;
    }
  };

  load();
}

// ---------- ストーリービューア ----------
const viewer = {
  reelIndex: 0,
  slides: [],
  slide: 0,
  elapsed: 0,
  last: 0,
  paused: false,
  raf: 0,
  sound: false,
};
const audio = $('#v-audio');

function buildSlides(reel) {
  const slides = [];
  for (const s of reel.stories) s.tracks.forEach((t, i) => slides.push({ story: s, track: t, first: i === 0 }));
  return slides;
}

function openViewer(reelIndex) {
  viewer.reelIndex = reelIndex;
  const reel = currentGroup.reels[reelIndex];
  viewer.slides = buildSlides(reel);
  // 未読のストーリーから再開
  const firstUnseen = viewer.slides.findIndex((s) => !s.story.viewed);
  viewer.slide = reel.user.id !== currentGroup.me && firstUnseen > 0 ? firstUnseen : 0;
  $('#bars').innerHTML = viewer.slides.map(() => '<div class="bar"><i></i></div>').join('');
  $('#viewer').hidden = false;
  document.body.style.overflow = 'hidden';
  showSlide();
  cancelAnimationFrame(viewer.raf);
  viewer.last = performance.now();
  viewer.raf = requestAnimationFrame(tick);
}

function closeViewer(refresh = true) {
  if ($('#viewer').hidden) return;
  $('#viewer').hidden = true;
  document.body.style.overflow = '';
  cancelAnimationFrame(viewer.raf);
  audio.pause();
  if (refresh && currentGroup && location.hash === `#/g/${currentGroup.group.id}`) renderGroup(currentGroup.group.id);
}

function showSlide() {
  const { story, track } = viewer.slides[viewer.slide];
  const reel = currentGroup.reels[viewer.reelIndex];
  viewer.elapsed = 0;
  $('#v-avatar').outerHTML = avatar(reel.user, 'sm').replace('<span', '<span id="v-avatar"');
  $('#v-name').textContent = reel.user.id === currentGroup.me ? 'あなた' : reel.user.name;
  $('#v-time').textContent = `${track.playedAt ? `${timeAgo(track.playedAt)}に再生` : timeAgo(story.created_at)} · ${timeLeft(track.expiresAt)}`;
  $('#viewer-bg').style.cssText = artStyle(track);
  const art = $('#v-art');
  art.style.cssText = artStyle(track);
  art.innerHTML = artLetter(track);
  $('#v-title').textContent = track.title;
  $('#v-artist').textContent = track.artist;
  const link = $('#v-link');
  link.hidden = !track.externalUrl;
  if (track.externalUrl) {
    link.href = track.externalUrl;
    link.textContent = `${PROVIDER_LABEL[track.provider]} で開く ↗`;
  }
  $('#v-caption').textContent = story.caption || '';
  renderReactions(story);
  [...$('#bars').children].forEach((b, i) => (b.firstChild.style.width = i < viewer.slide ? '100%' : '0'));

  audio.pause();
  if (track.previewUrl) {
    audio.src = track.previewUrl;
    if (viewer.sound) audio.play().catch(() => {});
  } else {
    audio.removeAttribute('src');
  }
  $('#v-sound').hidden = !track.previewUrl;

  if (!story.viewed && reel.user.id !== currentGroup.me) {
    story.viewed = true;
    api(`/api/stories/${story.id}/view`, { method: 'POST' }).catch(() => {});
  }
}

function renderReactions(story) {
  const box = $('#v-reactions');
  if (story.user_id === currentGroup.me) {
    // 自分のストーリーには誰がリアクションしたかを表示
    box.innerHTML = story.reactions.length
      ? story.reactions.map((r) => `<button disabled>${r.emoji}<span>${esc(r.name)}</span></button>`).join('')
      : `<span style="color:#fffa;font-size:13px">既読 ${story.view_count}人</span>`;
    return;
  }
  box.innerHTML = currentGroup.reactions
    .map((e) => {
      const on = story.reactions.some((r) => r.emoji === e && r.user_id === currentGroup.me);
      return `<button class="${on ? 'on' : ''}" data-emoji="${e}">${e}</button>`;
    })
    .join('');
  box.querySelectorAll('button').forEach(
    (b) =>
      (b.onclick = async (ev) => {
        ev.stopPropagation();
        const emoji = b.dataset.emoji;
        const r = await api(`/api/stories/${story.id}/react`, { body: { emoji } }).catch((err) => toast(err.message));
        if (!r) return;
        if (r.active) story.reactions.push({ emoji, user_id: currentGroup.me, name: state.user.name });
        else story.reactions = story.reactions.filter((x) => !(x.emoji === emoji && x.user_id === currentGroup.me));
        renderReactions(story);
      })
  );
}

function slideDuration() {
  // プレビュー再生中は30秒、それ以外は7秒
  return viewer.sound && audio.src && !Number.isNaN(audio.duration) && audio.duration > 0
    ? audio.duration * 1000
    : SLIDE_MS;
}

function tick(now) {
  const dt = now - viewer.last;
  viewer.last = now;
  if (!viewer.paused) viewer.elapsed += dt;
  const dur = slideDuration();
  const bar = $('#bars').children[viewer.slide]?.firstChild;
  if (bar) bar.style.width = `${Math.min(100, (viewer.elapsed / dur) * 100)}%`;
  if (viewer.elapsed >= dur) next();
  if (!$('#viewer').hidden) viewer.raf = requestAnimationFrame(tick);
}

function next() {
  if (viewer.slide < viewer.slides.length - 1) {
    viewer.slide++;
    showSlide();
  } else if (viewer.reelIndex < currentGroup.reels.length - 1) {
    openViewer(viewer.reelIndex + 1);
  } else {
    closeViewer();
  }
}

function prev() {
  if (viewer.slide > 0) {
    viewer.slide--;
    showSlide();
  } else if (viewer.reelIndex > 0) {
    openViewer(viewer.reelIndex - 1);
  } else {
    viewer.elapsed = 0;
  }
}

$('#tap-left').onclick = prev;
$('#tap-right').onclick = next;
$('#v-close').onclick = closeViewer;
$('#v-sound').onclick = () => {
  viewer.sound = !viewer.sound;
  $('#v-sound').textContent = viewer.sound ? '🔊' : '🔇';
  if (viewer.sound && audio.src) audio.play().catch(() => {});
  else audio.pause();
};
// 長押しで一時停止
for (const el of [$('#tap-left'), $('#tap-right')]) {
  el.addEventListener('pointerdown', () => (viewer.paused = true));
  el.addEventListener('pointerup', () => (viewer.paused = false));
  el.addEventListener('pointerleave', () => (viewer.paused = false));
}
document.addEventListener('keydown', (e) => {
  if ($('#viewer').hidden) return;
  if (e.key === 'ArrowRight') next();
  if (e.key === 'ArrowLeft') prev();
  if (e.key === 'Escape') closeViewer();
});

// ---------- 起動 ----------
(async () => {
  await loadMe();
  const params = new URLSearchParams(location.search);
  if (params.get('connected')) toast(`${PROVIDER_LABEL[params.get('connected')] || ''} と連携しました`);
  if (params.get('error')) toast('連携に失敗しました');
  if (params.size) history.replaceState(null, '', '/' + location.hash);
  route();
})();
