import type postgres from 'postgres';
import { toVectorLiteral } from './db';
import { generateEmbeddingsBatch } from './llm';
import { buildEmbedText } from './retrieval';
import type { Chunk } from './chunking';

const BATCH = 100;

export interface EmbeddedChunk extends Chunk {
    v1536: string;
    v512: string;
}

/**
 * Embed a video's chunks for BOTH the live 1536 column and the 512 shadow column,
 * so a video is searchable whatever EMBED_DIMS the web app runs with. The text is
 * prefixed with channel/title/date for the embedding only; the stored `content`
 * stays raw. Throws if any chunk cannot be embedded.
 */
export async function embedChunks(
    meta: { channel?: string | null; title?: string | null; publishedAt?: string | null },
    chunks: Chunk[],
): Promise<EmbeddedChunk[]> {
    const out: EmbeddedChunk[] = [];
    for (let i = 0; i < chunks.length; i += BATCH) {
        const batch = chunks.slice(i, i + BATCH);
        const texts = batch.map((c) => buildEmbedText(meta, c.text));
        const [e1536, e512] = await Promise.all([
            generateEmbeddingsBatch(texts, 1536),
            generateEmbeddingsBatch(texts, 512),
        ]);
        batch.forEach((c, j) => {
            if (!e1536[j]?.length || !e512[j]?.length) throw new Error('embedding missing from the response');
            out.push({ ...c, v1536: toVectorLiteral(e1536[j]), v512: toVectorLiteral(e512[j]) });
        });
    }
    return out;
}

/** Insert embedded chunks; pass a transaction so a video is never half-indexed. */
export async function insertChunks(tx: postgres.TransactionSql, videoId: string, rows: EmbeddedChunk[]): Promise<void> {
    for (const r of rows) {
        await tx`
            INSERT INTO transcript_chunks (video_id, content, start_time, end_time, embedding, embedding_v2)
            VALUES (${videoId}, ${r.text}, ${r.start}, ${r.end}, ${r.v1536}::vector, ${r.v512}::vector)
        `;
    }
}
