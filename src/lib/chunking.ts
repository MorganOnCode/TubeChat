/**
 * Transcript chunking shared by the embedding and timestamp-backfill scripts.
 */

const CHUNK_SIZE = 1000;
const CHUNK_OVERLAP = 100;

export interface Chunk {
    text: string;
    start: number | null; // seconds
    end: number | null;   // seconds
}

export interface TimedSegment {
    text: string;
    offset: number;   // ms
    duration: number; // ms
}

/** Untimed fallback: overlapping ~CHUNK_SIZE windows, preferring sentence ends. */
export function splitText(text: string): Chunk[] {
    const chunks: Chunk[] = [];
    if (!text) return chunks;
    const normalized = text.replace(/\s+/g, ' ').trim();

    let start = 0;
    while (start < normalized.length) {
        let end = start + CHUNK_SIZE;
        if (end < normalized.length) {
            const boundary = normalized.slice(start, end + 50).lastIndexOf('.');
            if (boundary > CHUNK_SIZE * 0.8) end = start + boundary + 1;
        }
        chunks.push({ text: normalized.slice(start, end).trim(), start: null, end: null });
        if (end >= normalized.length) break; // the rest would only repeat the overlap
        start = end - CHUNK_OVERLAP;
    }
    return chunks;
}

/**
 * Coerce the stored `transcripts.segments` value into a timed-segment array.
 * Accepts a real jsonb array (correct, current writes) and also recovers from a
 * legacy jsonb *string* (double-encoded by the old `${JSON.stringify(x)}::jsonb`
 * pattern). Returns null when there are no usable timed segments.
 */
export function normalizeSegments(value: TimedSegment[] | string | null | undefined): TimedSegment[] | null {
    let segs: unknown = value;
    if (typeof segs === 'string') {
        try { segs = JSON.parse(segs); } catch { return null; }
    }
    return Array.isArray(segs) && segs.length ? (segs as TimedSegment[]) : null;
}

/** Group timed caption cues into ~CHUNK_SIZE windows, carrying start/end seconds. */
export function chunkSegments(segments: TimedSegment[]): Chunk[] {
    const out: Chunk[] = [];
    let text = '';
    let start: number | null = null;
    let end = 0;
    for (const seg of segments) {
        const t = (seg.text || '').replace(/\s+/g, ' ').trim();
        if (!t) continue;
        if (start === null) start = Math.floor((seg.offset || 0) / 1000);
        text += (text ? ' ' : '') + t;
        end = Math.ceil(((seg.offset || 0) + (seg.duration || 0)) / 1000);
        if (text.length >= CHUNK_SIZE) {
            out.push({ text, start, end });
            text = '';
            start = null;
        }
    }
    if (text.trim() && start !== null) out.push({ text, start, end });
    return out;
}
