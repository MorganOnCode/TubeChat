import { config } from 'dotenv';
config();

import { sql } from '../lib/db';
import { embedChunks, insertChunks } from '../lib/embed-chunks';
import { chunkSegments, normalizeSegments, splitText, type Chunk, type TimedSegment } from '../lib/chunking';

function getArg(name: string): string | null {
    const arg = process.argv.find(a => a.startsWith(`--${name}=`));
    return arg ? arg.split('=')[1] : null;
}

async function generateEmbeddings() {
    const limit = parseInt(getArg('limit') || '10', 10);
    const videoIdArg = getArg('video');

    console.log(`🧠 Generating Semantic Embeddings (Limit: ${limit})...`);

    // Completed videos that have a transcript but no chunks yet.
    const videos = await sql<{ id: string; title: string; published_at: string | null; channel_name: string | null; cleaned_text: string | null; raw_text: string | null }[]>`
        SELECT v.id, v.title, v.published_at, c.name AS channel_name, t.cleaned_text, t.raw_text
        FROM videos v
        JOIN transcripts t ON t.video_id = v.id
        LEFT JOIN channels c ON c.id = v.channel_id
        WHERE v.status = 'completed'
          AND NOT EXISTS (SELECT 1 FROM transcript_chunks tc WHERE tc.video_id = v.id)
          ${videoIdArg ? sql`AND v.id = ${videoIdArg}` : sql``}
        LIMIT ${limit}
    `;

    console.log(`Found ${videos.length} videos to process.`);
    let processedCount = 0;
    let failedCount = 0;

    for (const video of videos) {
        // Prefer timed caption cues (gives each chunk a start/end for deep-links);
        // fall back to char-windowing the cleaned text. The segments fetch is
        // defensive so it works before the `segments` column migration is applied.
        let segments: TimedSegment[] | null = null;
        try {
            const [row] = await sql<{ segments: TimedSegment[] | string | null }[]>`
                SELECT segments FROM transcripts WHERE video_id = ${video.id}
            `;
            segments = normalizeSegments(row?.segments);
        } catch {
            segments = null; // column not present yet
        }

        let chunks: Chunk[];
        if (segments) {
            chunks = chunkSegments(segments);
        } else {
            const textToChunk = video.cleaned_text || video.raw_text;
            if (!textToChunk) {
                console.log(`   ⚠️  No text found for video: ${video.title}`);
                continue;
            }
            chunks = splitText(textToChunk);
        }

        console.log(
            `   🎬 Processing: ${video.title} (${chunks.length} chunks${segments ? ', timed' : ''})`,
        );

        // All or nothing per video: a video that already has chunks is never picked
        // up again, so a partial save would leave a permanent hole in search.
        try {
            const rows = await embedChunks(
                { channel: video.channel_name, title: video.title, publishedAt: video.published_at },
                chunks,
            );
            if (!rows.length) continue;
            await sql.begin((tx) => insertChunks(tx, video.id, rows));
            processedCount++;
            console.log(`      ✅ ${rows.length} chunks saved.`);
        } catch (e) {
            failedCount++;
            console.error('      ❌ Embedding failed, video left for the next run:', e);
        }
    }

    console.log(`\n✅ Finished embedding generation. New videos processed: ${processedCount}`);
    if (failedCount) console.log(`❌ Failed: ${failedCount} (re-run to retry)`);
}

generateEmbeddings()
    .catch((e) => { console.error('Fatal error:', e); process.exitCode = 1; })
    .finally(() => sql.end());
