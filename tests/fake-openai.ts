import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Words the fake embedding understands; each one is an axis of the vector. */
const AXES = ['alpha', 'beta', 'gamma'];

function embed(text: string, dims: number): number[] {
    const v = new Array(dims).fill(0);
    AXES.forEach((w, i) => { if (text.toLowerCase().includes(w)) v[i] = 1; });
    if (!v.some(Boolean)) v[AXES.length] = 1;
    return v;
}

interface ChatBody {
    model: string;
    stream?: boolean;
    messages: { role: string; content: string }[];
}

export const defaultReply = (body: ChatBody) => ({
    content: body.messages[0].content.includes('suggest 3 natural follow-up') ? '{"followups":["More?"]}' : 'Answer [Source 1].',
    finish_reason: 'stop',
});

/** A local stand-in for the OpenAI API: no key, no network, no spend. */
export async function startFakeOpenAI() {
    const fake = {
        url: '',
        chats: [] as ChatBody[],
        embeddingCalls: 0,
        /** Embedding requests whose input contains this text answer 400. */
        failEmbeddingsContaining: null as string | null,
        chatReply: defaultReply,
        close: () => new Promise((r) => server.close(r)),
    };
    const read = async (req: IncomingMessage) => {
        let s = '';
        for await (const c of req) s += c;
        return JSON.parse(s);
    };
    const server = createServer(async (req, res) => {
        const body = await read(req);
        const json = (status: number, value: unknown) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(value));
        };
        if (req.url?.endsWith('/embeddings')) {
            fake.embeddingCalls++;
            const input: string[] = [body.input].flat();
            const bad = fake.failEmbeddingsContaining;
            if (bad && input.some((t) => t.includes(bad))) return json(400, { error: { message: 'fake failure' } });
            // The SDK asks for base64 unless told otherwise.
            const data = input.map((t, index) => {
                const v = embed(t, body.dimensions);
                return {
                    index,
                    embedding: body.encoding_format === 'base64'
                        ? Buffer.from(new Float32Array(v).buffer).toString('base64')
                        : v,
                };
            });
            return json(200, { data });
        }
        fake.chats.push(body);
        const { content, finish_reason } = fake.chatReply(body);
        if (!body.stream) return json(200, { choices: [{ message: { role: 'assistant', content }, finish_reason }] });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { total_tokens: 42 } })}\n\n`);
        res.end('data: [DONE]\n\n');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    server.unref();
    fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    return fake;
}
