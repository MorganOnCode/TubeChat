import type { AskEvent } from "./ask-types";

export interface AskRequest {
  question: string;
  history?: { role: "user" | "assistant"; content: string }[];
  videoId?: string;
  /** One channel id, or several separated by commas. */
  channelId?: string;
  /** Date preset key from the ask box: 7d, 30d, 6m or 1y. */
  date?: string;
  /** "extracts" = no-LLM quote cards (free-tier / fallback); default "answer". */
  mode?: "answer" | "extracts";
}

/**
 * POST /api/ask and dispatch each newline-delimited JSON event to `onEvent`.
 * Throws on a non-OK response, an aborted/failed stream, or a stream that ends
 * before the server said `done` or `error`.
 */
export async function streamAsk(
  body: AskRequest,
  onEvent: (e: AskEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`Request failed: ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let finished = false;

  const flush = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const event = JSON.parse(trimmed) as AskEvent;
      if (event.type === "done" || event.type === "error") finished = true;
      onEvent(event);
    } catch {
      /* ignore malformed line */
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf("\n");
    while (idx !== -1) {
      flush(buf.slice(0, idx));
      buf = buf.slice(idx + 1);
      idx = buf.indexOf("\n");
    }
  }
  flush(buf);
  if (!finished) throw new Error("The answer stream ended early");
}
