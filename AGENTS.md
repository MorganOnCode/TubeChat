# AGENTS.md

tubechat: transcript search and a cited "Ask" chat over YouTube collections. Next.js 16 App Router, Postgres 16 + pgvector, OpenAI. See `README.md` for setup and `MIGRATION_RUNBOOK.md` for the VPS.

## Commands

| Command | Notes |
| --- | --- |
| `npm ci` | Node 20 or newer; production runs Node 20 |
| `npm run lint` / `npm run typecheck` | Two `<img>` warnings are expected, no errors |
| `npm test` | Unit tests always run. Database tests need `TEST_DATABASE_URL` (tables are wiped; the name must contain "test"). Backup tests need `restic` |
| `npm run build` | Downloads Google fonts, so it needs network. Needs no database or secrets |

Tests replace OpenAI with `tests/fake-openai.ts`. Nothing in the checks may call a paid API.

## Layout

- `src/app/api/ask/route.ts`: the Ask pipeline (cache, limits, reformulate, retrieve, stream). Newline-delimited JSON events, typed in `src/lib/ask-types.ts`.
- `src/lib/db.ts`: the only Postgres client, with the SQL helpers. `src/lib/retrieval.ts`: rank fusion and cache keys.
- `src/lib/request-guards.ts`, `src/lib/rate-limit.ts`: validation and limits for public input.
- `src/scripts/`: ingest, enrich, embed. Run from a laptop over an SSH tunnel, because YouTube blocks the VPS address. `scripts/sync.sh` runs all three.
- `docker/init-db.sql`: schema for a fresh database. `db/migrations/`: applied to production by hand. A schema change needs both.

## Sharp edges

- `[Source N]` in an answer means `sources[N-1]`. Build the prompt context and the source list from the same array.
- Two embedding columns are live: `embedding` (1536) and `embedding_v2` (512). `EMBED_DIMS` picks the one that is read. Always write both (`src/lib/embed-chunks.ts`) and read through `matchChunks` or `matchChunksInVideos`.
- `generate-embeddings` skips any video that already has chunks, so save a video's chunks in one transaction.
- Write jsonb with `sql.json(value)`. `${JSON.stringify(value)}::jsonb` stores a string.
- Cache keys must be built from the parsed scope (`askScopeKey`), never the raw request.
- Next prerenders `/`, `/channels`, `/topics`, `/videos` and `/digest` during `docker build`, where there is no database, so they are empty until the first revalidation after a deploy.
- Rate limits live in process memory and rely on Cloudflare setting `CF-Connecting-IP`. They assume one web container that only the tunnel can reach.
- `scripts/restore-from-backup.mjs` loads an old export. Real recovery is the restic dump (README, Backups).

## Done means

Lint, typecheck, tests (including the database tests) and build pass. Bug fixes come with a test that failed before. No deploys, production database writes or paid API calls without the owner asking.
