/**
 * Validation for values that arrive from the public internet. Pure functions, no
 * db or SDK imports, so they are cheap to unit test (tests/request-guards.test.ts).
 */
import { timingSafeEqual, createHash } from "node:crypto";
import type { AskSource } from "./ask-types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YOUTUBE_ID_RE = /^[\w-]{1,32}$/;

export function isUuid(value: unknown): value is string {
    return typeof value === "string" && UUID_RE.test(value);
}

/** Parse an integer query param, falling back on garbage and clamping to [min, max]. */
export function clampInt(value: string | null | undefined, fallback: number, min: number, max: number): number {
    const n = parseInt(value ?? "", 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Constant-time secret check. An unset or empty expected secret never matches. */
export function secretMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
    if (!given || !expected) return false;
    const digest = (s: string) => createHash("sha256").update(s).digest();
    return timingSafeEqual(digest(given), digest(expected));
}

// ---------------------------------------------------------------------------
// Ask
// ---------------------------------------------------------------------------

export interface ChatTurn {
    role: "user" | "assistant";
    content: string;
}

const MAX_HISTORY_TURNS = 10;
// An answer is capped at 2000 tokens (about 8000 chars), so real history fits.
const MAX_HISTORY_CHARS = 8000;

/** Keep only non-empty user/assistant turns, newest last, each bounded in size. */
export function sanitizeHistory(raw: unknown): ChatTurn[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .slice(-MAX_HISTORY_TURNS)
        .filter((m): m is ChatTurn =>
            !!m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim() !== "")
        .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_HISTORY_CHARS) }));
}

/** Date presets offered by the ask box (ScopeFilters.tsx), in days. */
const DATE_PRESET_DAYS: Record<string, number> = { "7d": 7, "30d": 30, "6m": 183, "1y": 365 };

export interface AskScope {
    videoId: string | null;
    channelIds: string[] | null;
    /** Earliest publish day, YYYY-MM-DD (day precision so it can sit in a cache key). */
    since: string | null;
}

/** Read the ask scope. `channelId` is one channel id or a comma-separated list. */
export function parseAskScope(
    raw: { videoId?: unknown; channelId?: unknown; date?: unknown },
    now: Date = new Date(),
): AskScope {
    const days = typeof raw.date === "string" ? DATE_PRESET_DAYS[raw.date] : undefined;
    return {
        videoId: typeof raw.videoId === "string" && raw.videoId ? raw.videoId : null,
        channelIds:
            typeof raw.channelId === "string" && raw.channelId
                ? [...new Set(raw.channelId.split(",").filter(isUuid))].sort()
                : null,
        since: days ? new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10) : null,
    };
}

// ---------------------------------------------------------------------------
// Shared answers
// ---------------------------------------------------------------------------

const MAX_SHARED_SOURCES = 12;

/**
 * Rebuild the sources of a shared answer from known-good fields. The payload comes
 * from the browser and is rendered on a public page, so the link is derived from
 * the video id instead of trusting `url`, and malformed entries are dropped.
 */
export function sanitizeSources(raw: unknown): AskSource[] {
    if (!Array.isArray(raw)) return [];
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    const out: AskSource[] = [];
    for (const s of raw.slice(0, MAX_SHARED_SOURCES)) {
        if (!s || typeof s !== "object" || typeof s.videoId !== "string" || !YOUTUBE_ID_RE.test(s.videoId)) continue;
        const startSeconds =
            typeof s.startSeconds === "number" && Number.isFinite(s.startSeconds)
                ? Math.max(0, Math.floor(s.startSeconds))
                : null;
        out.push({
            videoId: s.videoId,
            channelId: isUuid(s.channelId) ? s.channelId : null,
            title: text(s.title, 300),
            channel: text(s.channel, 200),
            publishedAt: text(s.publishedAt, 40) || null,
            similarity: typeof s.similarity === "number" && Number.isFinite(s.similarity) ? s.similarity : 0,
            snippet: text(s.snippet, 400),
            startSeconds,
            url: `/v/${s.videoId}${startSeconds != null ? `?t=${startSeconds}` : ""}`,
        });
    }
    return out;
}
