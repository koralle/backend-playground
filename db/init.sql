-- 学習用サンプルデータ。初回の docker compose up 時に一度だけ実行される。
-- モジュール3が items(category) のインデックスを張ったり消したりするので、
-- ここでは意図的に category のインデックスを作らない。

CREATE TABLE items (
  id          serial PRIMARY KEY,
  category    text NOT NULL,
  name        text NOT NULL,
  price       int NOT NULL,
  created_at  timestamptz NOT NULL
);

INSERT INTO items (category, name, price, created_at)
SELECT
  'cat-' || lpad((i % 10000)::text, 4, '0'),
  'item ' || i,
  100 + (i % 5000),
  now() - (i || ' seconds')::interval
FROM generate_series(1, 100000) AS i;

ANALYZE items;

-- N+1 用: 500人の著者と、1人あたり200冊（合計10万冊）の本
CREATE TABLE authors (
  id   serial PRIMARY KEY,
  name text NOT NULL
);

INSERT INTO authors (name)
SELECT 'author ' || i FROM generate_series(1, 500) AS i;

CREATE TABLE books (
  id        serial PRIMARY KEY,
  author_id int NOT NULL REFERENCES authors(id),
  title     text NOT NULL,
  year      int NOT NULL
);

INSERT INTO books (author_id, title, year)
SELECT 1 + (i % 500), 'book ' || i, 1950 + (i % 70)
FROM generate_series(1, 100000) AS i;

CREATE INDEX books_author_id_idx ON books (author_id);

ANALYZE authors;
ANALYZE books;

-- トランザクション分離レベルのデモ用（小さなテーブル）
CREATE TABLE demo_accounts (
  id      int PRIMARY KEY,
  balance int NOT NULL
);

INSERT INTO demo_accounts VALUES (1, 1000), (2, 1000);

CREATE TABLE demo_events (
  id         bigserial PRIMARY KEY,
  note       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
