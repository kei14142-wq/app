# きょうの1曲 🎧

**今日いちばん良かった曲を、毎日1曲だけ友達とシェアする**音楽版 BeReal 的アプリ。

- 友達から届いた**招待リンクを開いてニックネームを入れるだけ**で参加 (登録・パスワード・音楽サービス連携なし)
- **1日1曲** (日本時間で日付が変わる)。曲名で検索するか、Spotify / Apple Music の共有リンクを貼って投稿
- 1回の投稿が、参加している全グループに表示される
- **自分が今日投稿するまで、友達の曲はロックされて見えない** (中身はサーバーから送らない)
- ストーリー形式で表示し、30秒の試聴が自動再生。🔥連続投稿日数、リアクション、既読人数
- 「Apple Music / Spotify / YouTube Music で開く」リンク
- 投稿は**24時間で消える** (連続記録のために投稿した日付だけ残す)
- グループの作成者はメンバーを外せる。誰でもグループを抜けられる
- ホーム画面に追加するとアプリのように使える (PWA)

## 費用: 0円

| 部分 | 使うもの | 費用 |
|---|---|---|
| サーバー | Cloudflare Workers (無料プラン: 1日10万リクエストまで) | 0円 |
| データベース | Cloudflare D1 (無料プラン: 5GBまで) | 0円 |
| 期限切れの削除 (毎時) | Cloudflare Cron Triggers | 0円 |
| 曲の検索・ジャケット・試聴 | iTunes Search API (キー不要) | 0円 |
| Spotify リンクの読み取り | Spotify oEmbed (認証不要) | 0円 |

## 試す (Node.js だけで動く)

Node.js 22.13 以上が必要です。

```bash
cd music-story
npm install
npm run dev:node   # http://127.0.0.1:8787  (データは .data/dev.db)
npm test
```

## 公開する (Cloudflare 無料プラン)

1. [Cloudflare](https://dash.cloudflare.com/sign-up) に無料登録 (クレジットカード不要)
2. ログインしてデータベースを作成
   ```bash
   npx wrangler login
   npx wrangler d1 create kyou-no-ikkyoku
   ```
3. 表示された `database_id` を `wrangler.toml` の `database_id` に貼り付け
4. テーブル作成と公開
   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```
5. `https://kyou-no-ikkyoku.<あなたのサブドメイン>.workers.dev` が URL になります。グループを作って「招待」から友達にリンクを送れば OK

Cloudflare 上でのローカル確認は `npm run db:migrate:local && npm run dev` (wrangler) でもできます。

## 構成

```
src/index.js        Cloudflare Workers のエントリ (API + 毎時の削除)
src/app.js          API (Hono)
src/itunes.js       iTunes Search API / Spotify・Apple Music リンクの解決
src/time.js         日本時間の日付・連続日数
migrations/         D1 のスキーマ
public/             画面 (ビルド不要のバニラ JS・PWA)
scripts/dev-node.js Node.js だけで起動する開発用サーバー
test/               API テスト (D1 を Node の SQLite で再現)
```

## 安全面の方針
- 集めるのはニックネームだけ。公開プロフィール・検索・DM なし (招待リンクを知っている人だけが参加)
- 招待コードは10文字のランダム文字列 (総当たりは現実的に不可能)
- 曲情報はクライアントから受け取らず、サーバーが iTunes から取り直す (改ざん防止)
- ログイン Cookie は HttpOnly・SameSite=Lax・HTTPS では Secure

## 今後
- 毎日のリマインド通知 (Web プッシュ。iPhone はホーム画面に追加した場合のみ)
- アカウントの引き継ぎ (別の端末でログイン)
- 通報・ブロック
