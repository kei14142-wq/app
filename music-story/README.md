# Music Story 🎧

Spotify / Apple Music で**最近聴いた曲**を、仲間内の**グループ**に**24時間限定のストーリー**として投稿するアプリです。

- 最近再生した曲から最大10曲を選んで、ひとことと一緒に投稿
- グループのメンバーはストーリー形式 (タップで送る・長押しで一時停止・30秒プレビュー) で閲覧
- 既読 / 未読リング、絵文字リアクション、既読人数
- 24時間以内の全員の曲 = **グループの24hプレイリスト**。自分の Spotify / Apple Music に保存可能
  - Spotify ユーザーの曲を Apple Music に保存する (またはその逆) ときは ISRC → 曲名で自動マッチング
- 24時間を過ぎたストーリーは表示されなくなり、10分ごとに DB から削除
- 投稿時にサーバー側で「最近の再生履歴」を再取得して照合するので、聴いていない曲は投稿できない
- API キーなしで試せる**デモモード** (架空の曲)

## 起動

Node.js 22.13 以上が必要です (組み込みの `node:sqlite` を使用、ネイティブ依存なし)。

```bash
cd music-story
npm install
cp .env.example .env   # 必要に応じて編集。空のままでもデモモードで動きます
npm start              # http://127.0.0.1:3000
npm test
```

## 音楽サービスの設定

### Spotify
1. [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) でアプリを作成 (Web API)
2. Redirect URI に `http://127.0.0.1:3000/auth/spotify/callback` (本番は `https://<ドメイン>/auth/spotify/callback`) を登録
3. Client ID / Secret を `.env` に設定
4. Development mode のアプリは、ダッシュボードの User Management に登録したユーザーしかログインできません。一般公開するには Spotify の Extended Quota Mode の審査が必要です
5. 新しく作った Spotify アプリでは `preview_url` (30秒プレビュー) が返されないことがあります。その場合、ビューアにはアートワークだけが表示されます

### Apple Music
1. Apple Developer Program (有料) で Identifiers > Media IDs を作成し、Keys で MusicKit を有効にしたキー (.p8) を発行
2. Team ID・Key ID・.p8 の中身を `.env` に設定
3. サーバーがデベロッパートークン (ES256 JWT) を発行し、ブラウザの MusicKit JS でユーザーが認可します
4. MusicKit JS の認可には HTTPS (または localhost) が必要です。また Apple Music のサブスクリプションがないと再生履歴は取得できません

## 構成

```
server.js                 エントリポイント (.env 読み込み)
src/app.js                Express の API・認証・ストーリーの処理
src/db.js                 SQLite スキーマと期限切れの削除
src/providers/spotify.js  OAuth・最近再生した曲・プレイリスト作成
src/providers/apple.js    デベロッパートークン・最近再生した曲・ライブラリにプレイリスト作成
src/providers/demo.js     デモ用の架空カタログ
public/                   フロントエンド (ビルド不要のバニラ JS)
test/                     node:test による API テスト
```

### 主な API
| メソッド | パス | 内容 |
|---|---|---|
| POST | `/api/login` | ニックネームでセッション作成 |
| GET | `/auth/spotify` | Spotify OAuth 開始 |
| POST | `/api/apple/connect` | MusicKit のユーザートークンを登録 |
| GET | `/api/recent?provider=` | 最近再生した曲 |
| POST | `/api/groups` / `/api/groups/join` | グループ作成 / 招待コードで参加 |
| GET | `/api/groups/:id` | メンバー・有効なストーリー・既読・リアクション |
| POST | `/api/groups/:id/stories` | ストーリー投稿 (24時間で失効) |
| POST | `/api/stories/:id/view` / `react` | 既読 / リアクション |
| POST | `/api/groups/:id/export` | 24hプレイリストを Spotify / Apple Music に保存 |

## 今後の拡張アイデア
- 本格的なアカウント (Sign in with Apple など)。現状はニックネームだけの簡易セッションです
- 新しいストーリーのプッシュ通知 (Web Push)
- ネイティブアプリ化 (iOS は MusicKit を使うと Apple Music 連携がよりスムーズになります)
- 定期的に再生履歴を取得して「今日のトップ曲」を自動で提案
- アクセストークンの暗号化保存
