# Backend Playground

バックエンドの基礎概念を「実際に動かして、画面で観察しながら」学ぶローカル専用の Playground です。
各モジュールは独立したページで、**① 概念の短い説明 → ② 操作 → ③ 可視化パネル → ④ 試してみよう** の順に進みます。

参考: Keycloak の認証まわりの概念を動かしながら学ぶ Playground。

## 起動

前提: [mise](https://mise.jdx.dev/)、pnpm、Docker Desktop（または Docker Engine + Compose）。

```bash
mise install          # Node 24 を用意
pnpm install
cp .env.example .env  # 任意（無くてもデフォルト値で動く）
```

その後、ターミナルを2つ使って:

```bash
# ターミナル1: Postgres / Redis / Jaeger
docker compose up

# ターミナル2: アプリ（http://localhost:3010）
pnpm dev
```

初回は Postgres の初期化（10万件のサンプルデータ投入）に数秒かかります。`docker compose ps` で postgres が healthy になってから `pnpm dev` を起動してください。

| 用途 | URL |
| --- | --- |
| Playground | http://localhost:3010 |
| Jaeger UI | http://localhost:16686 |
| OpenAPI ドキュメント | http://localhost:3010/api/rest/openapi.json |
| Swagger UI | http://localhost:3010/m/rest/swagger |

終了は `pnpm dev` を Ctrl+C、`docker compose down`（データも消すなら `docker compose down -v`）。

## モジュール一覧と観察できること

| # | ページ | 観察できること |
| --- | --- | --- |
| 1 | [HTTPの中身](/m/http) | 任意メソッド・ヘッダー・ボディを送り、サーバーが見た生のリクエストとレスポンスを並べて表示。ETag による 200 → 304、CORS プリフライトの許可/拒否（`Access-Control-Allow-Origin` の有無） |
| 2 | [REST APIとOpenAPI](/m/rest) | TODO API の一覧/作成/更新/削除。バリデーション 400、存在しない ID 404、重複タイトル 409 の使い分け。Swagger UI から同じ API を実行 |
| 3 | [データベース](/m/db) | 同じ SELECT をインデックス無し/有りで `EXPLAIN ANALYZE`。Seq Scan / Index Scan、Execution Time の差。RC / RR / RU の2セッション操作で非再現リード・ファントム・ダーティリードの有無。N+1 の SQL 本数（21本）と JOIN（1本） |
| 4 | [認証・認可](/m/auth) | セッション + Cookie（Redis）と JWT + リフレッシュトークンを並べて比較。Set-Cookie、Authorization ヘッダー、JWT のデコード結果、Redis の中身、401（未認証/期限切れ）と 403（ロール不足）、リフレッシュトークンのローテーション |
| 5 | [キャッシュ](/m/cache) | 500ms 待つ API に Redis キャッシュ。ヒット/ミス、レイテンシの棒グラフ、TTL、無効化後の再ミス |
| 6 | [非同期処理とキュー](/m/queue) | BullMQ の waiting / active / completed / failed。1秒ごとの自動更新、リトライ（失敗 → 再試行 → 成功）、試行回数の上限で failed になる挙動 |
| 7 | [レート制限](/m/ratelimit) | 固定ウィンドウとトークンバケットの2方式。10回連打時の 200/429 タイムライン、`RateLimit-*` と `Retry-After` ヘッダー |
| 8 | [オブザーバビリティ](/m/observability) | API → Postgres → Redis の1リクエストを OpenTelemetry でトレース。traceId から Jaeger のスパン木へリンク。trace_id 入りの構造化 JSON ログ |

各ページの「試してみよう」に、観察ポイントを1〜2問置いています。

## 構成

```text
.
├── docker-compose.yml       # postgres / redis / jaeger(all-in-one + OTLP receiver)
├── db/init.sql              # 10万件の items / books ほかサンプルデータ
├── src/
│   ├── index.ts             # 起動、tracing 初期化、graceful shutdown
│   ├── app.tsx              # Hono アプリ、手動 SERVER スパン、静的配信、ページ一覧
│   ├── config.ts            # 環境変数（デフォルト付き）
│   ├── services.ts          # pg Pool / ioredis / クエリ計測
│   ├── logger.ts            # 構造化 JSON ログ + リングバッファ
│   ├── tracing.ts           # OTel NodeSDK（OTLP → Jaeger）
│   ├── views/layout.tsx     # 共通レイアウト
│   └── modules/*.tsx        # 各モジュール（サーバー側 + ページ）
├── public/app.js            # 画面操作（フレームワークなし）
├── public/style.css
└── tests/*.test.ts          # Vitest（Hono の app.request でAPIを検証）
```

サーバー側はモジュールごとに1ファイルです。フロントはビルド不要の素の JS + CSS で、Hono が HTML（JSX）と静的ファイルを配信します。

## テスト

Postgres / Redis を使うテストがあるため、先に `docker compose up -d` を実行してください。

```bash
pnpm test
pnpm typecheck
```

- HTTP: エコー、304、CORS 許可/拒否
- REST: 201 / 400 / 404 / 409、OpenAPI JSON
- DB: インデックス有無の実行計画、N+1 の SQL 本数、RC と RR の分離レベル差、ダーティリードが起きないこと
- 認証: Cookie セッション、401/403、期限切れ JWT、リフレッシュトークンのローテーション
- キャッシュ: ミス 500ms / ヒット高速 / 無効化
- キュー: 完了、リトライ後の成功、試行上限での失敗
- レート制限: 固定ウィンドウとトークンバケットの 429
- オブザーバビリティ: ワークフロー、キャッシュヒット、構造化ログ
- ページ: 全モジュールの HTML と Swagger UI のローカル配信

## 環境変数

`.env.example` を参照。すべてダミー値で、秘密情報は含みません。

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `PORT` | `3010` | アプリのポート |
| `DATABASE_URL` | `postgres://playground:playground@localhost:5432/playground` | Postgres |
| `REDIS_URL` | `redis://localhost:6379` | Redis |
| `JWT_SECRET` | ダミー | HS256 の署名鍵 |
| `JWT_ACCESS_TTL_SECONDS` | `20` | アクセストークンの寿命（期限切れを観察しやすく短い） |
| `JWT_REFRESH_TTL_SECONDS` | `3600` | リフレッシュトークンの寿命 |
| `SESSION_TTL_SECONDS` | `1800` | セッションの寿命 |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3010,http://localhost:5173` | CORS 許可オリジン |
| `OTEL_SDK_DISABLED` | `false` | `true` でトレース停止 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP HTTP の送信先 |
| `JAEGER_UI_URL` | `http://localhost:16686` | 画面に出す Jaeger へのリンク |

## 実装を見送った点・既知の制限

- **Jaeger は all-in-one**（UI / query / collector / OTLP receiver 入り）を使っています。独立した `otel-collector` コンテナは立てていません。
- **HTTP の SERVER スパンは手動計装**です。ESM + tsx では `node:http` の auto-instrumentation がフックできなかったため、`src/app.tsx` のミドルウェアで `SpanKind.SERVER` を作っています。`pg` は自動計装が効きます。**Redis のクライアントスパンはモジュール8で手動**に作っており、他モジュールの Redis 呼び出しには個別の Redis スパンは付きません（HTTP スパンの下にまとまります）。
- **アイソレーション**: Postgres は `READ UNCOMMITTED` を `READ COMMITTED` として扱うため、ダーティリードは原理的に再現しません（そのことを観察するデモにしています）。`REPEATABLE READ` では Postgres のスナップショットによりファントムも防がれます。`SERIALIZABLE` の直列化失敗（40001）はシナリオ化していません。
- **N+1 の SQL 本数**はアプリが発行したクエリを数えています。Postgres の `log_statement` を使った計測ではありません。
- **TODO API はインメモリ**です。サーバー再起動で初期データに戻り、409 の重複判定はプロセス内だけです。
- **キューのワーカーは API と同一プロセス**で動きます（`concurrency: 1`）。別プロセスのワーカーや、SSE/WebSocket によるプッシュは使わず、画面は1秒ごとのポーリングです。
- **レート制限のキーは画面で入力する `key`** で、IP アドレスではありません（再現性のため）。`RateLimit-*` ヘッダーはドラフト相当の簡易実装です。
- **キャッシュ**はシンプルな get/set で、stampede 対策や stale-while-revalidate はありません。遅い API は 500ms の sleep で模擬しています。
- **認証**は学習用です。パスワードは固定の `password`、Cookie に `Secure` なし、CSRF 対策なし、セッション ID やリフレッシュトークンを画面に表示するために API でそのまま返しています。本番では絶対に真似しないでください。
- **アプリ自体の Dockerfile はありません**。アプリはホストの Node で動かし、依存サービスだけを compose で起動します。
- **テストは Testcontainers ではなく**、起動済みの compose サービスに接続します。DB のインデックスやキューを共有するため、テストファイルは直列実行です。
- **モジュール1の CORS** は、ブラウザの代わりに `OPTIONS` を送ってサーバーの判断（ACAO ヘッダーの有無）を表示しています。同一オリジンからの fetch なので、ブラウザ自身の CORS 強制は働きません。HTTP/1.1 のリクエストラインは Node アダプタ越しの再構成です。
- ログはプロセス内のリングバッファ（最大200件）で、ログ収集基盤には送っていません。メトリクス（Prometheus 等）は対象外です。
- 一覧 API のページネーション、TODO の DB 永続化、ユーザー登録、パスワード変更、OIDC 連携は未実装です。
