import { readFileSync } from 'node:fs';
import postgres from 'postgres';

/**
 * Database tests need a disposable Postgres with pgvector and run only when
 * TEST_DATABASE_URL is set. Its tables are wiped, so the name must contain "test".
 */
export const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !new URL(TEST_DB).pathname.includes('test')) {
    throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name');
}
if (process.env.CI && !TEST_DB) throw new Error('TEST_DATABASE_URL is required in CI');
export const skipDb = TEST_DB ? false : 'TEST_DATABASE_URL is not set';

export const CHANNEL_A = '00000000-0000-4000-8000-00000000000a';
export const CHANNEL_B = '00000000-0000-4000-8000-00000000000b';
export const CHANNEL_C = '00000000-0000-4000-8000-00000000000c';

/** Apply docker/init-db.sql, empty every table and add three channels. */
export async function resetDb(): Promise<ReturnType<typeof postgres>> {
    const db = postgres(TEST_DB!, { max: 2, onnotice: () => {} });
    await db.unsafe(readFileSync('docker/init-db.sql', 'utf8'));
    await db`TRUNCATE channels, videos, transcripts, tags, video_tags, transcript_chunks, answers,
             query_cache, query_logs, ingestion_logs CASCADE`;
    for (const [id, name] of [[CHANNEL_A, 'A'], [CHANNEL_B, 'B'], [CHANNEL_C, 'C']]) {
        await db`INSERT INTO channels (id, youtube_id, name, slug) VALUES (${id}, ${'UC' + name}, ${name}, ${name.toLowerCase()})`;
    }
    return db;
}

export async function addVideo(
    db: ReturnType<typeof postgres>,
    v: { youtubeId: string; channel: string; title?: string; published?: string; rawText?: string },
): Promise<string> {
    const [{ id }] = await db<{ id: string }[]>`
        INSERT INTO videos (youtube_id, channel_id, title, published_at, status)
        VALUES (${v.youtubeId}, ${v.channel}, ${v.title ?? v.youtubeId}, ${v.published ?? '2026-01-01'}, 'completed')
        RETURNING id`;
    if (v.rawText !== undefined) {
        await db`INSERT INTO transcripts (video_id, raw_text, cleaned_text) VALUES (${id}, ${v.rawText}, ${v.rawText})`;
    }
    return id;
}
