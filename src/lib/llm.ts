import OpenAI from 'openai';

let openaiClient: OpenAI | null = null;

export function getClient(): OpenAI {
    if (!openaiClient) {
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) {
            throw new Error('OPENAI_API_KEY environment variable is not set');
        }
        openaiClient = new OpenAI({ apiKey });
    }
    return openaiClient;
}

const MODEL = 'gpt-4o-mini';

// Cleaning echoes its input, so a chunk must fit in the reply: 12,000 characters is
// about 3,000 tokens, under CLEAN_MAX_TOKENS with room to spare.
const CLEAN_CHUNK_CHARS = 12000;
const CLEAN_MAX_TOKENS = 4096;

/**
 * Split a transcript into chunks of at most `max` characters without losing any
 * text. Breaks after a sentence when there is one, else at a space: auto-captions
 * often have no punctuation at all.
 */
export function splitForCleaning(text: string, max: number = CLEAN_CHUNK_CHARS): string[] {
    const chunks: string[] = [];
    let rest = text.trim();
    while (rest.length > max) {
        const window = rest.slice(0, max);
        const sentenceEnd = Math.max(...['. ', '! ', '? '].map((p) => window.lastIndexOf(p))) + 1;
        const cut = sentenceEnd > max / 2 ? sentenceEnd : window.lastIndexOf(' ');
        const end = cut > 0 ? cut : max;
        chunks.push(rest.slice(0, end).trim());
        rest = rest.slice(end).trim();
    }
    if (rest) chunks.push(rest);
    return chunks;
}

/**
 * Clean and format a raw transcript
 */
export async function cleanTranscript(rawText: string): Promise<string> {
    const client = getClient();
    const chunks = splitForCleaning(rawText);
    const cleanedChunks: string[] = [];

    for (const chunk of chunks) {
        const response = await client.chat.completions.create({
            model: MODEL,
            max_tokens: CLEAN_MAX_TOKENS,
            temperature: 0.3,
            messages: [
                {
                    role: 'user',
                    content: `Clean up the following transcript text:
- Fix grammar and punctuation
- Remove filler words (um, uh, like, you know) when excessive
- Format into readable paragraphs
- Preserve the original meaning and speaker's voice
- Do NOT add content that wasn't in the original
- Do NOT remove substantive content
- Keep technical terms and names exactly as spoken

Return only the cleaned transcript, no explanations.

---
${chunk}`,
                },
            ],
        });

        const choice = response.choices[0];
        // A reply cut off at the token limit is missing its end; keep the raw text.
        const complete = choice?.message?.content && choice.finish_reason !== 'length';
        cleanedChunks.push(complete ? choice.message.content! : chunk);
    }

    return cleanedChunks.join('\n\n');
}

/**
 * Generate a concise bullet-point summary of the transcript
 */
export async function generateSummary(text: string): Promise<string> {
    const client = getClient();

    const maxLength = 50000;
    const truncatedText = text.length > maxLength ? text.slice(0, maxLength) + '...' : text;

    const response = await client.chat.completions.create({
        model: MODEL,
        max_tokens: 1024,
        temperature: 0.3,
        messages: [
            {
                role: 'user',
                content: `Create a concise bullet-point summary of this video transcript.

Guidelines:
- Use 5-10 bullet points
- Focus on key topics, announcements, and insights
- Include any specific names, projects, or technical terms mentioned
- Be factual and objective
- Format each bullet point on its own line starting with "• "

Return only the bullet points, no introduction or conclusion.

---
${truncatedText}`,
            },
        ],
    });

    return response.choices[0]?.message?.content || '';
}

/**
 * Generate 5-10 relevant tags for the content
 */
export async function generateTags(text: string): Promise<string[]> {
    const client = getClient();

    const maxLength = 30000;
    const truncatedText = text.length > maxLength ? text.slice(0, maxLength) + '...' : text;

    const response = await client.chat.completions.create({
        model: MODEL,
        max_tokens: 256,
        temperature: 0.3,
        messages: [
            {
                role: 'user',
                content: `Generate 5-10 relevant tags for this video transcript.

Guidelines:
- Tags should be Title Case (e.g. "Smart Contracts", NOT "smart contracts")
- Tags should be short (1-3 words)
- Focus on specific names, projects, and distinct topics
- Avoid generic terms like "video", "update", "discussion"
- Return as a JSON array of strings, e.g. ["Tag One", "Tag Two"]

Return ONLY the JSON array, nothing else.

---
${truncatedText}`,
            },
        ],
    });

    try {
        const content = response.choices[0]?.message?.content || '[]';
        const match = content.match(/\[[\s\S]*\]/);
        if (match) {
            const tags: unknown = JSON.parse(match[0]);
            return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string' && !!t.trim()) : [];
        }
        return [];
    } catch {
        console.error('Failed to parse tags response');
        return [];
    }
}

/**
 * Process a transcript through the full LLM pipeline
 */
export async function processTranscript(rawText: string): Promise<{
    cleanedText: string;
    summary: string;
    tags: string[];
}> {
    const cleanedText = await cleanTranscript(rawText);

    const [summary, tags] = await Promise.all([
        generateSummary(cleanedText),
        generateTags(cleanedText),
    ]);

    return { cleanedText, summary, tags };
}

/**
 * Active embedding dimensionality. text-embedding-3-small is Matryoshka-trained,
 * so the API returns a re-normalized vector at any `dimensions`. We index/query at
 * 512 (corpus fits in RAM, ~1-3% MTEB-relative drop) once cut over; default 1536
 * keeps the current behaviour until the re-embed + EMBED_DIMS=512 flip is deployed.
 */
export const EMBED_DIMS = Number(process.env.EMBED_DIMS ?? 1536);

/**
 * Generate a vector embedding for the given text.
 * `dims` defaults to EMBED_DIMS; the re-embed script passes 512 explicitly.
 */
export async function generateEmbedding(text: string, dims: number = EMBED_DIMS): Promise<number[]> {
    const client = getClient();

    const cleanText = text.replace(/\n/g, ' ').trim();
    if (!cleanText) return [];

    const response = await client.embeddings.create({
        model: 'text-embedding-3-small',
        input: cleanText,
        dimensions: dims,
    });

    return response.data[0].embedding;
}

/**
 * Batch-embed many texts in a single request (OpenAI accepts an input array).
 * Used by the re-embed/ingest scripts — embedding 225k chunks one HTTP request
 * at a time would take hours; batches of a few hundred cut it to minutes.
 * Returns vectors in input order; empty inputs yield [].
 */
export async function generateEmbeddingsBatch(texts: string[], dims: number = EMBED_DIMS): Promise<number[][]> {
    const client = getClient();
    const cleaned = texts.map((t) => t.replace(/\n/g, ' ').trim());
    if (cleaned.every((t) => !t)) return cleaned.map(() => []);

    const response = await client.embeddings.create({
        model: 'text-embedding-3-small',
        input: cleaned,
        dimensions: dims,
    });

    // Re-order by `index` defensively (the API returns input order, but be safe).
    const byIndex = [...response.data].sort((a, b) => a.index - b.index);
    return byIndex.map((d) => d.embedding);
}
