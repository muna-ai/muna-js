/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { expect, use } from "chai"
import chaiAsPromised from "chai-as-promised"
import {
    AnthropicMessagesAdapter, OpenAICompletionsAdapter, OpenAIDepthAdapter,
    OpenAIEmbeddingsAdapter, OpenAIImageEditAdapter, OpenAIImageGenerationAdapter,
    OpenAIModel3DAdapter, OpenAISpeechAdapter, OpenAITranscriptionsAdapter,
    TypeSafeSystemOneAdapter
} from "../src/beta/adapters"
import { getParameter } from "../src/beta/annotations"
import { ChatCompletionService } from "../src/beta/openai/completions"
import { ImageService } from "../src/beta/openai/images"
import { SpeechService } from "../src/beta/openai/speech"
import { TranscriptionService } from "../src/beta/openai/transcriptions"
import type { ChatCompletionChunk } from "../src/beta/adapters/types"
import type { Parameter, Prediction, Signature } from "../src/types"
import * as native from "../src/c/loader"

use(chaiAsPromised);

const messages: Parameter = { name: "conversation", dtype: "list", denotation: "openai.chat.completions.messages" };
const chunkOutput: Parameter = { name: "chunk", dtype: "dict", schema: { title: "ChatCompletionChunk" } };
const prompt: Parameter = { name: "prompt", dtype: "string", denotation: "openai.images.prompt" };
const images: Parameter = { name: "images", dtype: "image_list", denotation: "openai.chat.completions.images" };
const imageOutput: Parameter = { name: "output", dtype: "image_list" };
const audio: Parameter = { name: "samples", dtype: "float32", denotation: "audio", sampleRate: 16000 };
const voice: Parameter = { name: "voice", dtype: "string", denotation: "openai.audio.speech.voice" };
const text: Parameter = { name: "text", dtype: "string" };
const pixel = { data: new Uint8ClampedArray([255, 0, 0]), width: 1, height: 1, channels: 3 };
const chat: Signature = { inputs: [messages], outputs: [chunkOutput] };
const fixtures: [{ name: string; fromSignature(signature: Signature): unknown }, Signature][] = [
    [OpenAICompletionsAdapter, chat],
    [AnthropicMessagesAdapter, chat],
    [OpenAIEmbeddingsAdapter, { inputs: [{ name: "texts", dtype: "list", denotation: "openai.embeddings.texts" }], outputs: [{ name: "vectors", dtype: "float32", denotation: "embedding" }] }],
    [OpenAIImageGenerationAdapter, { inputs: [prompt], outputs: [imageOutput] }],
    [OpenAIImageEditAdapter, { inputs: [prompt, images], outputs: [imageOutput] }],
    [OpenAIDepthAdapter, { inputs: [prompt, images], outputs: [{ name: "depth", dtype: "array_list", denotation: "depth_map" }] }],
    [OpenAIModel3DAdapter, { inputs: [prompt, images], outputs: [{ name: "asset", dtype: "binary", denotation: "3d" }] }],
    [OpenAISpeechAdapter, { inputs: [voice, { ...text, denotation: "openai.audio.speech.input" }], outputs: [audio] }],
    [OpenAITranscriptionsAdapter, { inputs: [audio], outputs: [text] }],
    [TypeSafeSystemOneAdapter, { inputs: [
        { name: "state", dtype: "list", denotation: "typesafe.systemone.state" },
        { name: "questions", dtype: "dict", denotation: "typesafe.systemone.questions" }
    ], outputs: [{ name: "answers", dtype: "dict", schema: { title: "SystemOneResponse" } }] }],
];

function prediction(results: unknown[], error?: string): Prediction {
    return { id: "pred", tag: "@owner/model", created: new Date("2026-12-03T00:00:00Z"), results, error };
}

function chunk(delta: ChatCompletionChunk.Choice.Delta, usage?: ChatCompletionChunk["usage"]): ChatCompletionChunk {
    return { object: "chat.completion.chunk", id: "chat", model: "@owner/model", created: 1,
        choices: [{ index: 0, delta, finish_reason: null }], ...(usage ? { usage } : {}) };
}

async function* stream(chunks: unknown[]) {
    for (const value of chunks) yield prediction([value]);
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
    const result: T[] = [];
    for await (const item of stream) result.push(item);
    return result;
}

describe("Adapter discovery", () => {

    for (const [Adapter, source] of fixtures) {
        it(`${Adapter.name} discovers without native initialization and rejects unsupported required inputs`, () => {
            const original = native.getFxnc;
            (native as any).getFxnc = () => { throw new Error("discovery initialized native code"); };
            try {
                const signature = structuredClone(source) as Signature;
                expect(Adapter.fromSignature(signature)).not.to.be.null;
                expect(Adapter.fromSignature({ ...signature, inputs: [...signature.inputs, { name: "unsupported", dtype: "binary" }] })).to.be.null;
                expect(Adapter.fromSignature({ ...signature, inputs: [...signature.inputs, signature.inputs[0]] })).to.be.null;
                expect(Adapter.fromSignature({ inputs: [], outputs: [] })).to.be.null;
            } finally { (native as any).getFxnc = original; }
        });
    }

    it("requires explicit chat and image opt-ins and lists of input images", () => {
        const unannotated = { inputs: [{ name: "messages", dtype: "list" } as Parameter], outputs: [chunkOutput] };
        expect(OpenAICompletionsAdapter.fromSignature(unannotated)).to.be.null;
        expect(AnthropicMessagesAdapter.fromSignature(unannotated)).to.be.null;
        expect(OpenAIImageGenerationAdapter.fromSignature({ inputs: [{ ...prompt, denotation: undefined }], outputs: [imageOutput] })).to.be.null;
        for (const Adapter of [OpenAIImageEditAdapter, OpenAIDepthAdapter, OpenAIModel3DAdapter])
            expect(Adapter.fromSignature({ inputs: [prompt, { ...images, dtype: "image" }], outputs: [imageOutput] })).to.be.null;
    });

    it("rejects ambiguous matches and preserves output indices and owned bindings", () => {
        expect(getParameter([messages, { ...messages, name: "other" }], { dtype: "list" })).to.deep.equal([null, null]);
        expect(OpenAICompletionsAdapter.fromSignature({ inputs: [messages, { ...messages, name: "other" }], outputs: [chunkOutput] })).to.be.null;
        const signature = structuredClone(chat);
        signature.outputs.unshift({ name: "log", dtype: "string" });
        const adapter = OpenAICompletionsAdapter.fromSignature(signature);
        signature.inputs[0].name = "changed";
        expect(adapter.messages.name).to.equal("conversation");
        expect(adapter.output).to.equal(1);
        expect(OpenAICompletionsAdapter.fromSignature({ ...chat, outputs: [chunkOutput, chunkOutput] })).to.be.null;
    });
});

describe("Chat adapters", () => {

    it("aggregates predictor token deltas once and emits usage only when requested", async () => {
        const adapter = OpenAICompletionsAdapter.fromSignature(chat);
        const chunks = [
            chunk({ role: "assistant", content: "Hello" }, { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 }),
            chunk({ content: " world!" }, { prompt_tokens: 0, completion_tokens: 4, total_tokens: 4,
                prompt_tokens_details: { cached_tokens: 3 } }),
            { ...chunk({}), choices: [] }
        ];
        const withUsage = await collect(adapter.adapt(stream(chunks), { include_usage: true }));
        expect(withUsage).to.have.length(3);
        expect(withUsage[0].usage).to.be.null;
        expect(withUsage[2].choices).to.deep.equal([]);
        expect(withUsage[2].usage).to.include({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
        expect(withUsage[2].usage.prompt_tokens_details.cached_tokens).to.equal(3);
        const withoutUsage = await collect(adapter.adapt(stream(chunks)));
        expect(withoutUsage).to.have.length(2);
        expect(withoutUsage.every(chunk => chunk.usage === null)).to.equal(true);
    });

    it("propagates cancellation and keeps customer output out of parse errors", async () => {
        const adapter = OpenAICompletionsAdapter.fromSignature(chat);
        let closed = false;
        async function* predictions() {
            try { yield prediction([chunk({ content: "hi" })]); yield prediction([chunk({ content: "bye" })]); }
            finally { closed = true; }
        }
        for await (const _ of adapter.adapt(predictions())) break;
        expect(closed).to.equal(true);
        const error = await collect(adapter.adapt(stream([{ secret: "private user content" }]))).catch(error => error);
        expect(error.message).to.include("ChatCompletionChunk").and.not.include("private user content");
        await expect(collect(adapter.adapt(stream([])))).to.be.rejectedWith("did not return");
        await expect(collect(adapter.adapt((async function* () { yield prediction([], "failed"); })()))).to.be.rejectedWith("failed");
    });

    it("adapts Anthropic system, tools, reasoning and fragmented tool calls with final cache usage", async () => {
        const adapter = AnthropicMessagesAdapter.fromSignature({ ...chat, inputs: [messages,
            { name: "tools", dtype: "list", optional: true, denotation: "openai.chat.completions.tools" }] });
        const inputs = await adapter.inputs({ system: "Be concise", max_tokens: 100, messages: [
            { role: "assistant", content: [{ type: "tool_use", id: "call", name: "weather", input: { city: "Paris" } }] },
            { role: "user", content: [{ type: "tool_result", tool_use_id: "call", content: "sunny" }] }
        ], tools: [{ name: "weather", input_schema: { type: "object" } }] });
        const conversation = inputs.conversation as Record<string, unknown>[];
        expect(conversation[0]).to.deep.equal({ role: "system", content: "Be concise" });
        expect(conversation[2]).to.deep.equal({ role: "tool", tool_call_id: "call", content: "sunny" });
        const events = await collect(adapter.adapt(stream([
            chunk({ reasoning_content: "thinking" }),
            chunk({ tool_calls: [{ index: 0, function: { arguments: "{\"city\":" } }] }),
            chunk({ tool_calls: [{ index: 0, id: "call", function: { name: "weather", arguments: "\"Paris\"}" } }] }),
            { ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: {
                prompt_tokens: 12, completion_tokens: 5, total_tokens: 17, prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 2 }
            } }
        ])));
        expect(events[0].type).to.equal("message_start");
        expect(events[events.length - 1].type).to.equal("message_stop");
        const toolStart = events.find(event => event.type === "content_block_start" && event.content_block.type === "tool_use");
        expect(toolStart).to.include({ type: "content_block_start" });
        const args = events.filter(event => event.type === "content_block_delta" && event.delta.type === "input_json_delta")
            .map(event => (event as any).delta.partial_json).join("");
        expect(JSON.parse(args)).to.deep.equal({ city: "Paris" });
        expect(events[events.length - 2]).to.deep.include({ delta: { stop_reason: "tool_use", stop_sequence: null }, usage: {
            input_tokens: 6, output_tokens: 5, cache_read_input_tokens: 4, cache_creation_input_tokens: 2
        } });
    });
});

describe("Image, audio and decision adapters", () => {

    it("maps image lists and returns native image outputs without invoking a codec", async () => {
        const adapter = OpenAIImageEditAdapter.fromSignature({ inputs: [prompt, images], outputs: [imageOutput] });
        expect(await adapter.inputs({ images: [pixel], prompt: "edit" })).to.deep.equal({ images: [pixel], prompt: "edit" });
        await expect(adapter.inputs({ images: pixel as any })).to.be.rejectedWith("list");
        const response = await adapter.adapt(prediction([[pixel]]), { format: "raw" });
        expect(response.data[0].image).to.equal(pixel);
        expect(response.created).to.equal(1796256000);
    });

    it("encodes depth as NumPy with the tensor view's exact values", async () => {
        const adapter = OpenAIDepthAdapter.fromSignature(fixtures[5][1] as Signature);
        const values = new Float32Array([999, 1, 2, 3, 4, 999]);
        const response = await adapter.adapt(prediction([[{ data: values.subarray(1, 5), shape: [2, 2] }]]), { format: "npy" });
        const bytes = Buffer.from(response.data[0].b64_json, "base64");
        expect([...bytes.subarray(0, 8)]).to.deep.equal([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]);
        const offset = 10 + bytes.readUInt16LE(8);
        expect(offset % 64).to.equal(0);
        expect(bytes.subarray(10, offset).toString()).to.include("'shape': (2, 2)").and.include("'<f4'");
        expect([0, 1, 2, 3].map(i => bytes.readFloatLE(offset + i * 4))).to.deep.equal([1, 2, 3, 4]);
        await expect(adapter.adapt(prediction([[{ data: values, shape: [2, 2] }]]))).to.be.rejectedWith("tensor");
    });

    it("passes PLY bytes through without assuming every Model3D output is PLY", () => {
        const adapter = OpenAIModel3DAdapter.fromSignature(fixtures[6][1] as Signature);
        const all = Buffer.from("unusedply\nformat ascii 1.0\nend_header\nunused");
        const asset = all.subarray(6, all.length - 6);
        const response = adapter.adapt(prediction([asset]));
        expect(Buffer.from(response.data[0].b64_json, "base64")).to.deep.equal(asset);
        expect(() => adapter.adapt(prediction([new TextEncoder().encode("glTF")]))).to.throw("does not convert");
    });

    it("discovers explicitly annotated fixed-voice speech with optional delivery instructions", () => {
        const prompt: Parameter = { ...text, denotation: "openai.audio.speech.input" };
        const instructions: Parameter = { name: "delivery", dtype: "string", optional: true, denotation: "openai.audio.speech.instructions" };
        const signature: Signature = { inputs: [prompt, instructions,
            { name: "max_new_tokens", dtype: "int32", optional: true, min: 1, max: 2047 }], outputs: [audio] };
        const adapter = OpenAISpeechAdapter.fromSignature(signature);
        expect(adapter).not.to.be.null;
        expect(adapter.voice).to.be.null;
        expect(adapter.inputs({ input: "Hello" })).to.deep.equal({ text: "Hello" });
        expect(adapter.inputs({ input: "Hello", voice: "alloy", instructions: "Speak calmly" }))
            .to.deep.equal({ text: "Hello", delivery: "Speak calmly" });
        expect(OpenAISpeechAdapter.fromSignature({ inputs: [text, voice], outputs: [audio] })).to.be.null;
        for (const role of ["voice", "speed", "instructions"]) {
            const parameter: Parameter = { name: role, dtype: role === "speed" ? "float32" : "string",
                optional: true, denotation: `openai.audio.speech.${role}` };
            expect(OpenAISpeechAdapter.fromSignature({ inputs: [prompt, parameter, { ...parameter, name: "duplicate" }], outputs: [audio] })).to.be.null;
            expect(OpenAISpeechAdapter.fromSignature({ inputs: [prompt, { ...parameter, dtype: "bool" }], outputs: [audio] })).to.be.null;
        }
    });

    it("requires mandatory speech roles and preserves optional defaults", () => {
        const prompt: Parameter = { ...text, denotation: "openai.audio.speech.input" };
        const instructions: Parameter = { name: "delivery", dtype: "string", denotation: "openai.audio.speech.instructions" };
        const adapter = OpenAISpeechAdapter.fromSignature({ inputs: [prompt, instructions], outputs: [audio] });
        expect(() => adapter.inputs({ input: "Hello" })).to.throw("requires instructions");
        expect(adapter.inputs({ input: "Hello", instructions: "" })).to.deep.equal({ text: "Hello", delivery: "" });
        const withVoice = OpenAISpeechAdapter.fromSignature(fixtures[7][1] as Signature);
        expect(() => withVoice.inputs({ input: "Hello" })).to.throw("requires a voice");
        expect(() => withVoice.inputs({ input: "Hello", voice: "a", instructions: "Whisper" })).to.throw("does not support instructions");
        const optional = OpenAISpeechAdapter.fromSignature({ inputs: [prompt, { ...voice, optional: true }], outputs: [audio] });
        expect(optional.inputs({ input: "Hello" })).to.deep.equal({ text: "Hello" });
    });

    it("keeps speech text distinct from voice and serializes only PCM view bytes", async () => {
        const adapter = OpenAISpeechAdapter.fromSignature(fixtures[7][1] as Signature);
        expect(adapter.inputs({ input: "Hello", voice: "a" })).to.deep.equal({ text: "Hello", voice: "a" });
        const values = new Float32Array([999, 0.25, 0.5, 999]);
        const response = await adapter.adapt(prediction([{ data: values.subarray(1, 3), shape: [2] }]), { response_format: "pcm" });
        expect([...new Float32Array(await response.arrayBuffer())]).to.deep.equal([0.25, 0.5]);
        expect(response.headers.get("content-length")).to.equal("8");
    });

    it("uses returned audio usage, falling back to stereo frames and never latency", async () => {
        const adapter = OpenAITranscriptionsAdapter.fromSignature(fixtures[8][1] as Signature);
        const inputs = await adapter.inputs({ file: { samples: new Float32Array(32000), channelCount: 2, sampleRate: 16000 } });
        expect(adapter.duration(inputs)).to.equal(1);
        const response = adapter.adapt({ ...prediction(["hello"]), latency: 0.01 }, { duration: adapter.duration(inputs) });
        expect(response.usage).to.deep.equal({ type: "duration", seconds: 1 });
        expect(() => adapter.adapt(prediction(["hello"]))).to.throw("usage");
        const withUsage = OpenAITranscriptionsAdapter.fromSignature({ inputs: [audio], outputs: [text,
            { name: "usage", dtype: "dict", schema: { title: "Usage" } }] });
        const usage = { type: "tokens", input_tokens: 10, output_tokens: 2, total_tokens: 12,
            input_token_details: { audio_tokens: 9, text_tokens: 1 } };
        expect(withUsage.adapt(prediction(["hello", usage]), { duration: 999 }).usage).to.deep.equal(usage);
    });

    it("validates typed decision questions and answers", () => {
        const adapter = TypeSafeSystemOneAdapter.fromSignature(fixtures[9][1] as Signature);
        expect(adapter.inputs({ state: "hello", questions: { safe: { type: "noul", instructions: "Is this safe?" } } }).state).to.deep.equal(["hello"]);
        expect(() => adapter.inputs({ state: [], questions: {} })).to.throw("Invalid decision");
        const response = adapter.adapt(prediction([{ answers: { safe: { type: "noul", noul: 0.9 } }, usage: { input_tokens: 4 } }]));
        expect(response.model).to.equal("@owner/model");
        expect(response.answers.safe).to.deep.equal({ type: "noul", noul: 0.9 });
    });
});

describe("Clients reuse adapters", () => {

    it("lazily reuses an adapter and retries a failed lookup", async () => {
        let lookups = 0;
        const predictors = { async retrieve() {
            lookups++;
            if (lookups === 1) throw new Error("temporary metadata outage");
            return { signature: chat };
        } };
        const predictions = { stream: () => stream([chunk({ content: "hello" })]) };
        const client = new ChatCompletionService(predictors as any, predictions as any);
        const params = { model: "@owner/model", messages: [{ role: "user" as const, content: "hi" }] };
        await expect(client.create(params)).to.be.rejectedWith("temporary metadata outage");
        const a = await client.create(params);
        const b = await client.create(params);
        expect(a.choices[0].message.content).to.equal("hello");
        expect(b.choices[0].message.content).to.equal("hello");
        expect(lookups).to.equal(2);
    });

    it("routes image generation and depth editing through adapters", async () => {
        const signatures = { generation: fixtures[3][1], depth: fixtures[5][1] };
        const inputs: Record<string, unknown>[] = [];
        const predictors = { retrieve: async ({ tag }: { tag: keyof typeof signatures }) => ({ signature: signatures[tag] }) };
        const predictions = { async create(params: { tag: string; inputs: Record<string, unknown> }) {
            inputs.push(params.inputs);
            return prediction([params.tag === "generation" ? [pixel] : [{ data: new Float32Array([1]), shape: [1, 1] }]]);
        } };
        const client = new ImageService(predictors as any, predictions as any);
        expect((await client.generate({ model: "generation", prompt: "hello", output_format: "raw" })).data[0].image).to.equal(pixel);
        expect((await client.edit({ model: "depth", image: [pixel], prompt: "", output_format: "npy" })).data[0].b64_json).to.be.a("string");
        expect(inputs[1]).to.deep.equal({ prompt: "", images: [pixel] });
    });

    it("routes speech and transcriptions through adapters", async () => {
        const speech = new SpeechService({ retrieve: async () => ({ signature: fixtures[7][1] }) } as any,
            { create: async () => prediction([{ data: new Float32Array([0]), shape: [1] }]) } as any);
        expect((await speech.create({ model: "speech", input: "hi", voice: "a", response_format: "pcm" })).status).to.equal(200);
        const transcription = new TranscriptionService({ retrieve: async () => ({ signature: fixtures[8][1] }) } as any,
            { create: async () => prediction(["hello"]) } as any);
        expect((await transcription.create({ model: "transcription", file: {
            samples: new Float32Array(16000), sampleRate: 16000, channelCount: 1
        } })).usage).to.deep.equal({ type: "duration", seconds: 1 });
    });
});
