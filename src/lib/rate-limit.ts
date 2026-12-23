/**
 * In-memory limits for the public endpoints that cost money or storage. One web
 * container serves the site (docker-compose.prod.yml), so process memory is enough;
 * counters reset on deploy. Move this to Postgres if a second instance is ever added.
 */

export interface LimitRule {
    limit: number;
    windowMs: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Questions that miss the cache, per visitor. Cached answers are free and not counted. */
export const ASK_CLIENT_RULES: LimitRule[] = [
    { limit: 15, windowMs: MINUTE },
    { limit: 200, windowMs: DAY },
];
/** Same, for the whole site: a ceiling on daily OpenAI spend whatever the source. */
export const ASK_GLOBAL_RULES: LimitRule[] = [{ limit: 1000, windowMs: DAY }];
/** Saved share links, per visitor. */
export const SHARE_CLIENT_RULES: LimitRule[] = [
    { limit: 10, windowMs: MINUTE },
    { limit: 100, windowMs: DAY },
];

const MAX_KEYS = 20_000;

export class RateLimiter {
    private counters = new Map<string, { count: number; resetAt: number }>();

    /** Count one hit against every rule. Returns false, counting nothing, if any rule is full. */
    take(key: string, rules: LimitRule[], now: number = Date.now()): boolean {
        const slots = rules.map((r) => {
            const id = `${key}|${r.windowMs}`;
            const hit = this.counters.get(id);
            const live = hit && hit.resetAt > now ? hit : { count: 0, resetAt: now + r.windowMs };
            return { id, live, limit: r.limit };
        });
        if (slots.some((s) => s.live.count >= s.limit)) return false;
        for (const s of slots) {
            s.live.count += 1;
            this.counters.delete(s.id); // re-insert, so pruning drops the least recently used
            this.counters.set(s.id, s.live);
        }
        if (this.counters.size > MAX_KEYS) this.prune(now);
        return true;
    }

    private prune(now: number) {
        for (const [id, c] of this.counters) if (c.resetAt <= now) this.counters.delete(id);
        // Still over after dropping expired windows: forget the oldest entries.
        for (const id of this.counters.keys()) {
            if (this.counters.size <= MAX_KEYS) break;
            this.counters.delete(id);
        }
    }
}

export const limiter = new RateLimiter();

/**
 * Identify a visitor. The app only listens on loopback behind the Cloudflare tunnel,
 * and Cloudflare overwrites CF-Connecting-IP, so it cannot be forged from outside.
 * Requests without it (dev, the pre-warm script) share one bucket. IPv6 visitors are
 * grouped by /64, the block a single subscriber controls.
 */
export function clientKey(headers: Headers): string {
    const ip = headers.get("cf-connecting-ip")?.trim().toLowerCase();
    if (!ip) return "local";
    if (!ip.includes(":")) return ip;
    const [head, tail] = ip.split("::");
    const groups = head ? head.split(":") : [];
    if (tail !== undefined) {
        const tailGroups = tail ? tail.split(":") : [];
        while (groups.length + tailGroups.length < 8) groups.push("0");
        groups.push(...tailGroups);
    }
    return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
