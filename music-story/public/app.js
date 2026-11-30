'use strict';
// きょうの1曲 フロントエンド (ビルド不要のバニラ JS)

const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const audio = $('#audio');
const SLIDE_MS = 15000;

let state = { user: null };

// ---------- ユーティリティ ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `エラー (${res.status})`), { status: res.status });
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

// 画像が読めない場合もグラデーションが見えるよう、背景に重ねる
function artStyle(t) {
  const h = hashHue(t.title + t.artist);
  const grad = `linear-gradient(135deg,hsl(${h} 80% 60%),hsl(${(h + 70) % 360} 70% 35%))`;
  return `background-image:${t.artworkUrl ? `url('${esc(t.artworkUrl)}'),` : ''}${grad}`;
}
const artLetter = (t) => (t.artworkUrl ? '' : esc([...(t.title || '♪')][0]));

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
  return h > 0 ? `あと${h}時間` : `あと${Math.floor(ms / 60000)}分`;
}

function musicLinks(t) {
  const q = encodeURIComponent(`${t.title} ${t.artist}`);
  return [
    t.appleUrl && `<a href="${esc(t.appleUrl)}" target="_blank" rel="noopener">Apple Music</a>`,
    `<a href="https://open.spotify.com/search/${q}" target="_blank" rel="noopener">Spotify</a>`,
    `<a href="https://music.youtube.com/search?q=${q}" target="_blank" rel="noopener">YouTube Music</a>`,
  ]
    .filter(Boolean)
    .join('');
}

// ---------- 試聴 (iTunes の30秒プレビュー) ----------
const player = { key: null, onEnd: null };

function play(key, url, onEnd) {
  if (!url) return;
  if (player.key === key && !audio.paused) {
    audio.pause();
    player.key = null;
    syncPlayButtons();
    return;
  }
  audio.src = url;
  audio.currentTime = 0;
  audio.play().catch(() => {});
  player.key = key;
  player.onEnd = onEnd || null;
  syncPlayButtons();
}

function stopAudio() {
  audio.pause();
  player.key = null;
  player.onEnd = null;
  syncPlayButtons();
}

audio.addEventListener('ended', () => {
  const cb = player.onEnd;
  player.key = null;
  syncPlayButtons();
  if (cb) cb();
});

function syncPlayButtons() {
  document.querySelectorAll('[data-play]').forEach((b) => {
    const on = b.dataset.play === player.key && !audio.paused;
    b.textContent = on ? '❚❚' : '▶';
    b.classList.toggle('on', on);
  });
}

// ---------- 曲の検索 (iTunes Search API をブラウザから直接) ----------
function normalizeItunes(r) {
  if (!r || r.kind !== 'song' || !r.trackId) return null;
  return {
    trackId: String(r.trackId),
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName || null,
    artworkUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '600x600bb') : null,
    previewUrl: r.previewUrl || null,
    appleUrl: r.trackViewUrl || null,
  };
}

async function searchSongs(term) {
  if (/^https?:\/\//.test(term.trim())) {
    return (await api(`/api/resolve?url=${encodeURIComponent(term.trim())}`)).tracks;
  }
  const qs = new URLSearchParams({ term, country: 'JP', entity: 'song', limit: '20', lang: 'ja_jp' });
  const res = await fetch(`https://itunes.apple.com/search?${qs}`);
  if (!res.ok) throw new Error('検索に失敗しました');
  return (await res.json()).results.map(normalizeItunes).filter(Boolean);
}

// ---------- ルーティング ----------
async function loadMe() {
  const home = await api('/api/home');
  state.user = home.user;
  $('#me').innerHTML = home.user ? `<a href="#/me" class="me-link">${avatar(home.user, 'sm')}</a>` : '';
  return home;
}

async function route() {
  closeViewer(false);
  stopAudio();
  const hash = location.hash.slice(1) || '/';
  let m;
  if ((m = hash.match(/^\/join\/([A-Za-z0-9]+)$/))) return renderJoin(m[1]);
  if (!state.user) return renderLogin();
  if ((m = hash.match(/^\/pick(?:\?g=(\d+))?$/))) return renderPick(m[1] ? Number(m[1]) : null);
  if ((m = hash.match(/^\/g\/(\d+)$/))) return renderGroup(Number(m[1]));
  if (hash === '/me') return renderMe();
  return renderHome();
}

window.addEventListener('hashchange', route);

async function login(name) {
  await api('/api/login', { body: { name } });
  await loadMe();
}

// ---------- ログイン / 参加 ----------
function renderLogin() {
  view.innerHTML = `
    <div class="hero">
      <div class="hero-icon">🎧</div>
      <h1>今日いちばん良かった曲、<br>なに？</h1>
      <p class="lead">毎日1曲だけ、友達とシェア。<br>自分が出すまで、みんなの曲は見えない。<br>24時間で消える。</p>
    </div>
    <form class="card stack" id="login">
      <input name="name" placeholder="ニックネーム" maxlength="20" autocomplete="nickname" required />
      <button class="btn primary block">はじめる</button>
    </form>
    <p class="note">登録・パスワード不要。友達から招待リンクをもらった人はそのリンクを開いてね</p>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await login(e.target.name.value);
      route();
    } catch (err) {
      toast(err.message);
    }
  };
}

async function renderJoin(code) {
  let g;
  try {
    g = await api(`/api/invite/${code}`);
  } catch (err) {
    view.innerHTML = `<div class="empty card">${esc(err.message)}<br><br><a class="btn" href="#/">ホームへ</a></div>`;
    return;
  }
  view.innerHTML = `
    <div class="hero">
      <div class="hero-icon">💌</div>
      <h1>「${esc(g.name)}」に<br>招待されました</h1>
      <p class="lead">${g.member_count}人が参加中。毎日1曲、今日いちばん良かった曲をシェアしよう</p>
    </div>
    <form class="card stack" id="join">
      ${state.user ? '' : '<input name="name" placeholder="ニックネーム" maxlength="20" autocomplete="nickname" required />'}
      <button class="btn primary block">参加する</button>
    </form>`;
  $('#join').onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (!state.user) await login(e.target.name.value);
      const joined = await api(`/api/invite/${code}/join`, { method: 'POST' });
      location.hash = `#/g/${joined.id}`;
    } catch (err) {
      toast(err.message);
    }
  };
}

// ---------- ホーム ----------
function todayCard(home, groupId) {
  const p = home.myPost;
  const pickHref = groupId ? `#/pick?g=${groupId}` : '#/pick';
  const streak = home.streak ? `<span class="streak">🔥 ${home.streak}日連続</span>` : '';
  if (!p) {
    return `
      <a class="today-cta" href="${pickHref}">
        <div class="today-label">${streak || '今日まだ投稿していません'}</div>
        <div class="today-title">🎧 今日の1曲を選ぶ</div>
        <div class="today-sub">投稿するとみんなの曲が見られます</div>
      </a>`;
  }
  return `
    <div class="card today-done">
      <div class="today-label">あなたの今日の1曲 ${streak}</div>
      <div class="track">
        <div class="art" style="${artStyle(p)}">${artLetter(p)}</div>
        <div class="grow"><div class="t">${esc(p.title)}</div><div class="a">${esc(p.artist)}</div></div>
        ${p.previewUrl ? `<button class="play" data-play="mine" data-url="${esc(p.previewUrl)}">▶</button>` : ''}
      </div>
      ${p.caption ? `<div class="caption">${esc(p.caption)}</div>` : ''}
    </div>`;
}

function bindPlayButtons(root = view) {
  root.querySelectorAll('[data-play]').forEach(
    (b) =>
      (b.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        play(b.dataset.play, b.dataset.url);
      })
  );
}

async function renderHome() {
  const home = await loadMe();
  view.innerHTML = `
    ${todayCard(home)}
    <h2>グループ</h2>
    ${
      home.groups.length
        ? home.groups
            .map(
              (g) => `
        <a class="group-item" href="#/g/${g.id}">
          <div class="grow">
            <div class="name">${esc(g.name)}</div>
            <small>今日 ${g.posted_today}/${g.member_count}人が投稿</small>
          </div>
          <div class="progress"><i style="width:${Math.round((g.posted_today / g.member_count) * 100)}%"></i></div>
        </a>`
            )
            .join('')
        : '<div class="empty">まだグループがありません。<br>作って友達に招待リンクを送ろう</div>'
    }
    <form class="row" id="create" style="margin-top:12px">
      <input class="grow" name="name" placeholder="新しいグループ名" maxlength="30" required />
      <button class="btn">作成</button>
    </form>`;
  bindPlayButtons();
  $('#create').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const g = await api('/api/groups', { body: { name: e.target.name.value } });
      location.hash = `#/g/${g.id}`;
    } catch (err) {
      toast(err.message);
    }
  };
}

async function renderMe() {
  view.innerHTML = `
    <div class="row"><a href="#/" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">設定</h1></div>
    <form class="card stack" id="rename" style="margin-top:16px">
      <label class="note" style="text-align:left;margin:0">ニックネーム</label>
      <input name="name" value="${esc(state.user.name)}" maxlength="20" required />
      <button class="btn block">変更</button>
    </form>
    <div class="card stack" style="margin-top:16px">
      <div class="note" style="text-align:left;margin:0">📱 ホーム画面に追加するとアプリのように使えます<br>
      iPhone: 共有ボタン → 「ホーム画面に追加」</div>
    </div>
    <p class="note">ログアウトすると、このアカウントには戻れません</p>
    <p style="text-align:center"><button class="btn ghost sm" id="logout">ログアウト</button></p>`;
  $('#rename').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/me', { method: 'PATCH', body: { name: e.target.name.value } });
      await loadMe();
      toast('変更しました');
    } catch (err) {
      toast(err.message);
    }
  };
  $('#logout').onclick = async () => {
    if (!confirm('ログアウトしますか？このアカウントには戻れません')) return;
    await api('/api/logout', { method: 'POST' });
    await loadMe();
    location.hash = '#/';
    route();
  };
}

// ---------- 曲を選ぶ ----------
function renderPick(groupId) {
  const back = groupId ? `#/g/${groupId}` : '#/';
  view.innerHTML = `
    <div class="row"><a href="${back}" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">今日の1曲</h1></div>
    <p class="lead" style="margin-top:8px">今日いちばん良かった曲は？</p>
    <input id="q" type="search" placeholder="曲名・アーティスト名、または Spotify / Apple Music のリンク" autocomplete="off" enterkeyhint="search" />
    <ul class="tracks" id="results"><li class="empty">🔍 検索してね</li></ul>
    <div class="sheet" id="sheet" hidden>
      <div class="sheet-inner">
        <div class="track" id="chosen"></div>
        <textarea id="caption" placeholder="ひとこと（任意）" maxlength="100"></textarea>
        <div class="row">
          <button class="btn ghost" id="cancel">戻る</button>
          <button class="btn primary grow" id="post">これにする</button>
        </div>
      </div>
    </div>`;
  const q = $('#q');
  const results = $('#results');
  let tracks = [];
  let chosen = null;
  let seq = 0;
  q.focus();

  async function doSearch() {
    const term = q.value.trim();
    if (!term) return;
    const my = ++seq;
    results.innerHTML = '<li class="empty">検索中…</li>';
    try {
      const found = await searchSongs(term);
      if (my !== seq) return;
      tracks = found;
      results.innerHTML = tracks.length
        ? tracks
            .map(
              (t, i) => `
          <li class="track selectable" data-i="${i}">
            <div class="art" style="${artStyle(t)}">${artLetter(t)}</div>
            <div class="grow"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</div></div>
            ${t.previewUrl ? `<button class="play" data-play="r${t.trackId}" data-url="${esc(t.previewUrl)}">▶</button>` : ''}
          </li>`
            )
            .join('')
        : '<li class="empty">見つかりませんでした</li>';
      bindPlayButtons(results);
      results.querySelectorAll('.track').forEach((li) => (li.onclick = () => choose(tracks[Number(li.dataset.i)])));
    } catch (err) {
      if (my === seq) results.innerHTML = `<li class="empty">${esc(err.message)}</li>`;
    }
  }

  let timer;
  q.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(doSearch, /^https?:/.test(q.value) ? 0 : 350);
  };
  q.onkeydown = (e) => {
    if (e.key === 'Enter') {
      clearTimeout(timer);
      doSearch();
    }
  };

  function choose(t) {
    chosen = t;
    $('#chosen').innerHTML = `
      <div class="art" style="${artStyle(t)}">${artLetter(t)}</div>
      <div class="grow"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}</div></div>`;
    $('#sheet').hidden = false;
    if (t.previewUrl) play(`r${t.trackId}`, t.previewUrl);
  }
  $('#cancel').onclick = () => {
    $('#sheet').hidden = true;
    stopAudio();
  };
  $('#post').onclick = async () => {
    const btn = $('#post');
    btn.disabled = true;
    try {
      const r = await api('/api/posts', { body: { trackId: chosen.trackId, caption: $('#caption').value } });
      toast(r.streak > 1 ? `🔥 ${r.streak}日連続！みんなの曲を見てみよう` : '投稿しました！みんなの曲を見てみよう');
      location.hash = back;
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
      if (err.status === 409) location.hash = back;
    }
  };
}

// ---------- グループ ----------
let currentGroup = null;

async function renderGroup(id) {
  let data;
  let home;
  try {
    [data, home] = await Promise.all([api(`/api/groups/${id}`), api('/api/home')]);
  } catch (err) {
    toast(err.message);
    location.hash = '#/';
    return;
  }
  currentGroup = data;
  const { group, members, posts, me, unlocked } = data;
  const byId = Object.fromEntries(members.map((m) => [m.id, m]));
  const postedIds = new Set(posts.filter((p) => p.day === data.today).map((p) => p.user_id));
  const visible = posts.filter((p) => !p.locked);
  // 未読を先に、自分は最後
  data.slides = [...visible].sort(
    (a, b) => (a.user_id === me) - (b.user_id === me) || a.viewed - b.viewed || b.created_at - a.created_at
  );
  const isOwner = group.created_by === me;
  const inviteUrl = `${location.origin}/#/join/${group.invite_code}`;

  view.innerHTML = `
    <div class="row"><a href="#/" class="btn ghost sm">←</a><h1 class="grow" style="margin:0">${esc(group.name)}</h1>
      <button class="btn sm primary" id="invite">招待</button></div>

    <div style="margin-top:16px">${unlocked ? '' : todayCard(home, id)}</div>

    <div class="rings">
      ${posts
        .map((p) => {
          const u = byId[p.user_id];
          if (!u) return '';
          const cls = p.locked ? 'locked' : p.viewed ? 'seen' : '';
          return `
          <button class="ring-item ${cls}" data-post="${p.id}">
            <span class="ring">${avatar(u)}${p.locked ? '<span class="lock">🔒</span>' : ''}</span>
            <span class="who">${u.id === me ? 'あなた' : esc(u.name)}</span>
            <span class="left">${timeAgo(p.created_at)}</span>
          </button>`;
        })
        .join('') || '<div class="empty" style="padding:12px">今日はまだ誰も投稿していません</div>'}
    </div>

    ${
      unlocked && visible.length
        ? `<h2 class="row"><span class="grow">みんなの1曲</span><button class="btn sm" id="play-all">▶ 全部試聴</button></h2>
           <ul class="tracks card">${visible
             .map((p) => {
               const u = byId[p.user_id];
               return `<li class="track" data-open="${p.id}">
                 <div class="art" style="${artStyle(p)}">${artLetter(p)}</div>
                 <div class="grow"><div class="t">${esc(p.title)}</div><div class="a">${esc(p.artist)}</div>
                 <div class="by">${u ? esc(u.name) : ''} · ${timeLeft(p.expires_at)}で消える</div></div>
                 ${p.previewUrl ? `<button class="play" data-play="p${p.id}" data-url="${esc(p.previewUrl)}">▶</button>` : ''}
               </li>`;
             })
             .join('')}</ul>`
        : ''
    }

    <h2>メンバー · ${members.length}人</h2>
    <div class="card">${members
      .map(
        (m) => `
      <div class="member">
        ${avatar(m, 'sm')}
        <span class="grow">${esc(m.name)}${m.id === me ? '（あなた）' : ''}${m.id === group.created_by ? ' 👑' : ''}</span>
        ${m.streak ? `<span class="streak">🔥${m.streak}</span>` : ''}
        <span class="check-mark">${postedIds.has(m.id) ? '✅' : '・'}</span>
        ${isOwner && m.id !== me ? `<button class="btn ghost sm" data-kick="${m.id}">外す</button>` : ''}
      </div>`
      )
      .join('')}</div>
    <p style="text-align:center;margin-top:24px"><button class="btn ghost sm" id="leave">グループを抜ける</button></p>`;

  bindPlayButtons();
  view.querySelectorAll('[data-post]').forEach(
    (b) =>
      (b.onclick = () => {
        const p = posts.find((x) => x.id === Number(b.dataset.post));
        if (p.locked) return toast('今日の1曲を投稿すると見られます 🔒');
        openViewer(data.slides.findIndex((s) => s.id === p.id));
      })
  );
  view.querySelectorAll('[data-open]').forEach(
    (li) => (li.onclick = () => openViewer(data.slides.findIndex((s) => s.id === Number(li.dataset.open))))
  );
  const playAll = $('#play-all');
  if (playAll) {
    playAll.onclick = () => {
      const queue = visible.filter((p) => p.previewUrl);
      const next = (i) => {
        if (i >= queue.length) return;
        play(`p${queue[i].id}`, queue[i].previewUrl, () => next(i + 1));
      };
      next(0);
    };
  }
  $('#invite').onclick = async () => {
    const text = `「${group.name}」で毎日1曲シェアしよう 🎧`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'きょうの1曲', text, url: inviteUrl });
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      toast('招待リンクをコピーしました');
    } catch {
      prompt('招待リンク', inviteUrl);
    }
  };
  view.querySelectorAll('[data-kick]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm(`${byId[b.dataset.kick].name} をグループから外しますか？`)) return;
        await api(`/api/groups/${id}/members/${b.dataset.kick}`, { method: 'DELETE' });
        renderGroup(id);
      })
  );
  $('#leave').onclick = async () => {
    if (!confirm('このグループを抜けますか？')) return;
    await api(`/api/groups/${id}/members/${me}`, { method: 'DELETE' });
    location.hash = '#/';
  };
}

// ---------- ストーリービューア ----------
const viewer = { i: 0, elapsed: 0, last: 0, paused: false, raf: 0, sound: true };

function openViewer(index) {
  if (index < 0 || !currentGroup) return;
  viewer.i = index;
  $('#bars').innerHTML = currentGroup.slides.map(() => '<div class="bar"><i></i></div>').join('');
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
  stopAudio();
  if (refresh && currentGroup && location.hash === `#/g/${currentGroup.group.id}`) renderGroup(currentGroup.group.id);
}

function showSlide() {
  const p = currentGroup.slides[viewer.i];
  const u = currentGroup.members.find((m) => m.id === p.user_id) || { name: '?', color: '#888' };
  viewer.elapsed = 0;
  $('#v-avatar').innerHTML = avatar(u, 'sm');
  $('#v-name').textContent = (u.id === currentGroup.me ? 'あなた' : u.name) + (u.streak ? ` 🔥${u.streak}` : '');
  $('#v-time').textContent = `${timeAgo(p.created_at)} · ${timeLeft(p.expires_at)}で消える`;
  $('#viewer-bg').style.cssText = artStyle(p);
  const art = $('#v-art');
  art.style.cssText = artStyle(p);
  art.innerHTML = artLetter(p);
  $('#v-title').textContent = p.title;
  $('#v-artist').textContent = p.artist;
  $('#v-links').innerHTML = musicLinks(p);
  $('#v-caption').textContent = p.caption || '';
  renderReactions(p);
  [...$('#bars').children].forEach((b, i) => (b.firstChild.style.width = i < viewer.i ? '100%' : '0'));
  $('#v-sound').hidden = !p.previewUrl;
  if (p.previewUrl && viewer.sound) play(`v${p.id}`, p.previewUrl);
  else stopAudio();
  if (!p.viewed && p.user_id !== currentGroup.me) {
    p.viewed = true;
    api(`/api/posts/${p.id}/view`, { method: 'POST' }).catch(() => {});
  }
}

function renderReactions(p) {
  const box = $('#v-reactions');
  const me = currentGroup.me;
  if (p.user_id === me) {
    box.innerHTML = p.reactions.length
      ? p.reactions.map((r) => `<button disabled>${r.emoji}<span>${esc(r.name)}</span></button>`).join('')
      : `<span class="v-seen">既読 ${p.view_count}人</span>`;
    return;
  }
  box.innerHTML = currentGroup.reactions
    .map((e) => `<button class="${p.reactions.some((r) => r.emoji === e && r.user_id === me) ? 'on' : ''}" data-emoji="${e}">${e}</button>`)
    .join('');
  box.querySelectorAll('button').forEach(
    (b) =>
      (b.onclick = async (ev) => {
        ev.stopPropagation();
        const emoji = b.dataset.emoji;
        const r = await api(`/api/posts/${p.id}/react`, { body: { emoji } }).catch((err) => toast(err.message));
        if (!r) return;
        if (r.active) p.reactions.push({ emoji, user_id: me, name: state.user.name });
        else p.reactions = p.reactions.filter((x) => !(x.emoji === emoji && x.user_id === me));
        renderReactions(p);
      })
  );
}

function tick(now) {
  const dt = now - viewer.last;
  viewer.last = now;
  if (!viewer.paused) viewer.elapsed += dt;
  const bar = $('#bars').children[viewer.i]?.firstChild;
  if (bar) bar.style.width = `${Math.min(100, (viewer.elapsed / SLIDE_MS) * 100)}%`;
  if (viewer.elapsed >= SLIDE_MS) next();
  if (!$('#viewer').hidden) viewer.raf = requestAnimationFrame(tick);
}

function next() {
  if (viewer.i < currentGroup.slides.length - 1) {
    viewer.i++;
    showSlide();
  } else {
    closeViewer();
  }
}

function prev() {
  if (viewer.i > 0) {
    viewer.i--;
    showSlide();
  } else {
    viewer.elapsed = 0;
  }
}

$('#tap-left').onclick = prev;
$('#tap-right').onclick = next;
$('#v-close').onclick = () => closeViewer();
$('#v-sound').onclick = () => {
  viewer.sound = !viewer.sound;
  $('#v-sound').textContent = viewer.sound ? '🔊' : '🔇';
  const p = currentGroup.slides[viewer.i];
  if (viewer.sound && p.previewUrl) play(`v${p.id}`, p.previewUrl);
  else stopAudio();
};
for (const el of [$('#tap-left'), $('#tap-right')]) {
  el.addEventListener('pointerdown', () => {
    viewer.paused = true;
    audio.pause();
  });
  const resume = () => {
    if (!viewer.paused) return;
    viewer.paused = false;
    if (player.key && viewer.sound) audio.play().catch(() => {});
  };
  el.addEventListener('pointerup', resume);
  el.addEventListener('pointerleave', resume);
}
document.addEventListener('keydown', (e) => {
  if ($('#viewer').hidden) return;
  if (e.key === 'ArrowRight') next();
  if (e.key === 'ArrowLeft') prev();
  if (e.key === 'Escape') closeViewer();
});

// ---------- 起動 ----------
loadMe().then(route, () => route());
