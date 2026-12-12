/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { expect, use } from "chai"
import chaiAsPromised from "chai-as-promised"
import {
    AnthropicMessagesAdapter, OpenAICompletionsAdapter, OpenAIDepthAdapter,
    OpenAIEmbeddingsAdapter, OpenAIImageEditAdapter, OpenAIImageGenerationAdapter,
    OpenAIModel3DAdapter, OpenAISpeechAdapter, OpenAITranscriptionsAdapter, TypeSafeSystemOneAdapter,
    type Extra, type SpeechInputs
} from "../src/beta/adapters"
import { bindExtraInputs, extraParameters } from "../src/beta/adapters/extra"
import { ChatCompletionService, type ChatCompletionCreateParamsBase } from "../src/beta/openai/completions"
import { EmbeddingService } from "../src/beta/openai/embeddings"
import { ImageService, type ImageEditParams } from "../src/beta/openai/images"
import { SpeechService, type SpeechCreateParams } from "../src/beta/openai/speech"
import { TranscriptionService } from "../src/beta/openai/transcriptions"
import type { Dtype, Parameter, Prediction, Signature, Tensor } from "../src/types"
import * as native from "../src/c/loader"

use(chaiAsPromised);

// Extensible client types must preserve their declared fields, including after Omit.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type InputTypeChecks = [
    Assert<Equal<ImageEditParams["model"], string>>,
    Assert<Equal<SpeechCreateParams["input"], string>>,
    Assert<Equal<ChatCompletionCreateParamsBase["stream"], boolean | null | undefined>>,
    Assert<Equal<string extends keyof SpeechInputs ? true : false, false>>
];

const messages: Parameter = { name: "conversation", dtype: "list", denotation: "openai.chat.completions.messages" };
const prompt: Parameter = { name: "text", dtype: "string", denotation: "openai.images.prompt" };
const images: Parameter = { name: "pixels", dtype: "image_list", denotation: "openai.chat.completions.images" };
const audio: Parameter = { name: "waveform", dtype: "float32", denotation: "audio", sampleRate: 24000 };
const chunk: Parameter = { name: "chunk", dtype: "dict", schema: { title: "ChatCompletionChunk" } };
const pixel = { data: new Uint8ClampedArray([255, 0, 0]), width: 1, height: 1, channels: 3 };
const audioInput = { samples: new Float32Array(240), sampleRate: 24000, channelCount: 1 };
const limit: Parameter = { name: "max_new_tokens", dtype: "int32", optional: true, min: 1, max: 2047 };
const conversation = [{ role: "user" as const, content: "Hello" }];
const specs = [
    { Adapter: OpenAICompletionsAdapter, signature: { inputs: [messages], outputs: [chunk] }, params: { messages: conversation } },
    { Adapter: AnthropicMessagesAdapter, signature: { inputs: [messages], outputs: [chunk] }, params: { messages: conversation, max_tokens: 16 } },
    {
        Adapter: OpenAIEmbeddingsAdapter,
        signature: {
            inputs: [{ name: "texts", dtype: "list", denotation: "openai.embeddings.texts" }],
            outputs: [{ name: "vectors", dtype: "float32", denotation: "embedding" }]
        },
        params: { input: "Hello" }
    },
    { Adapter: OpenAIImageGenerationAdapter, signature: { inputs: [prompt], outputs: [{ name: "output", dtype: "image_list" }] }, params: { prompt: "Hello" } },
    { Adapter: OpenAIImageEditAdapter, signature: { inputs: [prompt, images], outputs: [{ name: "output", dtype: "image_list" }] }, params: { images: [pixel], prompt: "Hello" } },
    { Adapter: OpenAIDepthAdapter, signature: { inputs: [prompt, images], outputs: [{ name: "depth", dtype: "array_list", denotation: "depth_map" }] }, params: { images: [pixel], prompt: "" } },
    { Adapter: OpenAIModel3DAdapter, signature: { inputs: [prompt, images], outputs: [{ name: "asset", dtype: "binary", denotation: "3d" }] }, params: { images: [pixel], prompt: "" } },
    { Adapter: OpenAISpeechAdapter, signature: { inputs: [{ name: "text", dtype: "string", denotation: "openai.audio.speech.input" }], outputs: [audio] }, params: { input: "Hello" } },
    { Adapter: OpenAITranscriptionsAdapter, signature: { inputs: [audio], outputs: [{ name: "text", dtype: "string" }] }, params: { file: audioInput } },
    { Adapter: TypeSafeSystemOneAdapter, signature: { inputs: [
        { name: "context", dtype: "list", denotation: "typesafe.systemone.state" },
        { name: "queries", dtype: "dict", denotation: "typesafe.systemone.questions" }
    ], outputs: [{ name: "answers", dtype: "dict", schema: { title: "SystemOneResponse" } }] }, params: {
        state: "Hello", questions: { safe: { type: "noul", instructions: "Is this safe?" } }
    } },
];

function signature(index: number, additional: Parameter[] = [limit]): Signature {
    const base = structuredClone(specs[index].signature) as Signature;
    return { ...base, inputs: [...base.inputs, ...additional] };
}

function parameters(...inputs: Parameter[]): Record<string, Parameter> {
    return extraParameters({ inputs, outputs: [] }, {}, []);
}

function tensor(value: unknown): Tensor { return value as Tensor; }

function prediction(results: unknown[]): Prediction {
    return { id: "pred", tag: "@owner/model", created: new Date(), results };
}

const completion = { object: "chat.completion.chunk", id: "chat", model: "@owner/model", created: 1,
    choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: "stop" }] };

async function* predictions() { yield prediction([completion]); }

describe("Adapter extras", () => {
    for (const [index, { Adapter, params }] of specs.entries()) {
        it(`${Adapter.name} discovers and binds declared required and optional extras`, async () => {
            const source = signature(index, [limit, { name: "style", dtype: "string" }]);
            const original = native.getFxnc;
            (native as any).getFxnc = () => { throw new Error("discovery initialized native code"); };
            let adapter: any;
            try { adapter = Adapter.fromSignature(source); }
            finally { (native as any).getFxnc = original; }
            expect(adapter).not.to.be.null;
            expect(Object.keys(adapter.additionalParameters)).to.deep.equal(["max_new_tokens", "style"]);
            await expect(Promise.resolve().then(() => adapter.inputs(params))).to.be.rejectedWith("Missing required predictor argument: style");
            const inputs = await adapter.inputs({ ...params, extra: { max_new_tokens: 96, style: "calm" } });
            expect(inputs.style).to.equal("calm");
            expect(inputs.max_new_tokens).to.deep.equal({ data: new Int32Array([96]), shape: [] });
            const defaults = await adapter.inputs({ ...params, extra: { style: "bright" } });
            expect(defaults).not.to.have.property("max_new_tokens");
            source.inputs[source.inputs.length - 1].name = "changed";
            expect(adapter.additionalParameters.style.name).to.equal("style");
            const bound = source.inputs[0].name;
            await expect(Promise.resolve().then(() => adapter.inputs({ ...params, extra: { [bound]: "override", style: "calm" } })))
                .to.be.rejectedWith("cannot override");
        });
    }

    it("keeps protocol aliases and unbound annotated roles out of extras", () => {
        for (const name of ["model", "stream", "stream_format", "response_format", "devices", "device_ids", "acceleration"])
            expect(extraParameters({ inputs: [{ name, dtype: "string" }], outputs: [] }, {}, [])).to.be.null;
        const unbound = { name: "delivery", dtype: "bool" as const, denotation: "openai.audio.speech.instructions", optional: true };
        expect(Object.keys(extraParameters({ inputs: [unbound], outputs: [] }, { "openai.audio.speech.instructions": null }, []))).to.deep.equal([]);
        expect(OpenAISpeechAdapter.fromSignature(signature(7, [unbound]))).to.be.null;
        const adapter = OpenAISpeechAdapter.fromSignature(signature(7, [{ name: "voice", dtype: "string", optional: true }]));
        expect(Object.keys(adapter.additionalParameters)).to.deep.equal([]);
        expect(() => adapter.inputs({ input: "hi", extra: { delivery: true } })).to.throw("Unsupported predictor argument");
        expect(() => adapter.inputs({ input: "hi", extra: { voice: "alloy" } })).to.throw("Unsupported predictor argument");
        for (const dtype of ["binary", "image", "array_list", "float16", "bfloat16", undefined] as Dtype[])
            expect(OpenAISpeechAdapter.fromSignature(signature(7, [{ name: "custom", dtype }]))).to.be.null;
        expect(OpenAISpeechAdapter.fromSignature(signature(7, [limit, { ...limit }]))).to.be.null;
    });

    it("preserves numeric widths, signedness, and rank-zero shape", () => {
        for (const [dtype, value, ArrayType] of [
            ["int8", -128, Int8Array], ["int16", -32768, Int16Array], ["int32", 2147483647, Int32Array],
            ["int64", Number.MIN_SAFE_INTEGER, BigInt64Array], ["uint8", 255, Uint8Array],
            ["uint16", 65535, Uint16Array], ["uint32", 4294967295, Uint32Array],
            ["uint64", Number.MAX_SAFE_INTEGER, BigUint64Array], ["float32", 2, Float32Array], ["float64", 2.5, Float64Array]
        ] as const) {
            const output = bindExtraInputs({}, { custom: value }, parameters({ name: "custom", dtype }));
            expect(tensor(output.custom).data).to.be.instanceOf(ArrayType);
            expect(tensor(output.custom).shape).to.deep.equal([]);
            expect(Number(tensor(output.custom).data[0])).to.equal(value);
        }
    });

    it("rejects dtype coercion, overflow, unsafe integers, bounds and enum violations", () => {
        const cases: [Parameter, unknown][] = [
            [{ name: "x", dtype: "int8" }, 128], [{ name: "x", dtype: "uint8" }, -1],
            [{ name: "x", dtype: "int32" }, 2 ** 31], [{ name: "x", dtype: "uint32" }, 2 ** 32],
            [{ name: "x", dtype: "int64" }, Number.MAX_SAFE_INTEGER + 1], [{ name: "x", dtype: "uint64" }, -1],
            [{ name: "x", dtype: "int32" }, 1.5], [{ name: "x", dtype: "int32" }, true],
            [{ name: "x", dtype: "float32" }, 3.5e38], [{ name: "x", dtype: "float64" }, "1"],
            [{ name: "x", dtype: "bool" }, 1], [{ name: "x", dtype: "string" }, false],
            [{ name: "x", dtype: "list" }, {}], [{ name: "x", dtype: "dict" }, []],
            [{ name: "x", dtype: "int32", min: 1 }, 0], [{ name: "x", dtype: "float64", max: 2 }, 3],
            [{ name: "x", dtype: "string", enumeration: [{ name: "Calm", value: "calm" }] }, "loud"],
            [{ name: "x", dtype: "bool", enumeration: [{ name: "One", value: 1 }] }, true],
            [{ name: "x", dtype: "string" }, null],
        ];
        for (const [parameter, value] of cases)
            expect(() => bindExtraInputs({}, { x: value as any }, parameters(parameter)), `${parameter.dtype}: ${String(value)}`).to.throw(TypeError);
    });

    it("validates nested JSON, nullability and defaults without aliasing caller data", () => {
        const schema = parameters({ name: "settings", dtype: "dict", optional: true }, { name: "nothing", dtype: "null", optional: true });
        const cycle: any = {}; cycle.self = cycle;
        for (const value of [NaN, Infinity, undefined, BigInt(1), () => 1, new Date(), new Uint8Array([1]), cycle])
            expect(() => bindExtraInputs({}, { settings: { nested: [value] } } as any, schema)).to.throw(TypeError);
        for (const value of [[], 42, "hello", { [Symbol("key")]: 1 }] as unknown[])
            expect(() => bindExtraInputs({}, value as any, schema)).to.throw(TypeError);
        const extra: Extra = { settings: { nested: [1, false, null, { value: "hello" }] }, nothing: null };
        const before = structuredClone(extra);
        const output = bindExtraInputs({ text: "hi" }, extra, schema);
        (output.settings as any).nested.push("changed");
        expect(extra).to.deep.equal(before);
        expect(output.nothing).to.be.null;
        expect(bindExtraInputs({}, { settings: null }, schema).settings).to.be.null;
        expect(bindExtraInputs({}, null, schema)).to.deep.equal({});
        expect(() => bindExtraInputs({}, { unknown: 1 }, schema)).to.throw("Unsupported predictor argument");
    });

    it("binds JSON primitives and containers while preserving explicit null", () => {
        const schema = parameters({ name: "flag", dtype: "bool" }, { name: "items", dtype: "list" },
            { name: "empty", dtype: "null" }, { name: "mode", dtype: "string", enumeration: [{ name: "Calm", value: "calm" }] });
        const inputs: Extra = { flag: true, items: [1, "two", false, null, { nested: [] }], empty: null, mode: "calm" };
        expect(bindExtraInputs({}, inputs, schema)).to.deep.equal(inputs);
    });

    it("handles prototype-named arguments as own data without changing prototypes", () => {
        const schema = parameters({ name: "__proto__", dtype: "dict" }, { name: "constructor", dtype: "string" });
        const output = bindExtraInputs({}, JSON.parse('{"__proto__":{"polluted":true},"constructor":"value"}'), schema);
        expect(Object.getPrototypeOf(output)).to.equal(Object.prototype);
        expect(Object.prototype.hasOwnProperty.call(output, "__proto__")).to.equal(true);
        expect(output.constructor).to.equal("value");
        expect(({} as any).polluted).to.be.undefined;
    });
});

describe("OpenAI flat predictor arguments", () => {
    const additional = { max_new_tokens: 96 };
    const cases: { name: string; index: number; results: unknown[]; call: (metadata: any, predictions: any) => Promise<unknown> }[] = [
        { name: "embeddings", index: 2, results: [{ data: new Float32Array([1]), shape: [1, 1] }],
            call: (m, p) => new EmbeddingService(m, p).create({ model: "model", input: "hi", dimensions: 1, encoding_format: "float", acceleration: "remote_auto", ...additional }) },
        { name: "image generation", index: 3, results: [[pixel]],
            call: (m, p) => new ImageService(m, p).generate({ model: "model", prompt: "hi", output_format: "raw", background: "auto", size: "auto", n: 1, output_compression: 90, ...additional }) },
        { name: "image editing", index: 4, results: [[pixel]],
            call: (m, p) => new ImageService(m, p).edit({ model: "model", image: [pixel], prompt: "", output_format: "raw", background: "auto", size: "auto", n: 1, output_compression: 90, ...additional }) },
        { name: "depth editing", index: 5, results: [[{ data: new Float32Array([1]), shape: [1, 1] }]],
            call: (m, p) => new ImageService(m, p).edit({ model: "model", image: [pixel], prompt: "", output_format: "npy", ...additional }) },
        { name: "3D editing", index: 6, results: [new TextEncoder().encode("ply\nformat ascii 1.0\nend_header\n")],
            call: (m, p) => new ImageService(m, p).edit({ model: "model", image: [pixel], prompt: "", output_format: "ply", ...additional }) },
        { name: "speech", index: 7, results: [{ data: new Float32Array([0]), shape: [1] }],
            call: (m, p) => new SpeechService(m, p).create({ model: "model", input: "hi", voice: "alloy", speed: 1, instructions: "Calm", response_format: "pcm", stream_format: "audio", ...additional }) },
        { name: "transcriptions", index: 8, results: ["hello"],
            call: (m, p) => new TranscriptionService(m, p).create({ model: "model", file: audioInput, language: "en", prompt: "Context", temperature: 0, ...additional }) },
    ];
    for (const { name, index, results, call } of cases)
        it(`forwards flat arguments through ${name}`, async () => {
            let request: any;
            const declared: Parameter[] = [{ ...limit, optional: false }];
            if (index === 7)
                declared.push({ name: "delivery", dtype: "string", optional: true, denotation: "openai.audio.speech.instructions" });
            const metadata = { retrieve: async () => ({ signature: signature(index, declared) }) };
            await call(metadata, { create: async (params: any) => { request = params; return prediction(results); } });
            expect(request.inputs.max_new_tokens).to.deep.equal({ data: new Int32Array([96]), shape: [] });
            expect(request.inputs).not.to.have.property("extra");
            expect(request.inputs).not.to.have.property("extra_body");
            expect(request.inputs).not.to.have.property("response_format");
            expect(request.inputs).not.to.have.property("encoding_format");
            expect(request.inputs).not.to.have.property("acceleration");
            if (index === 7)
                expect(request.inputs.delivery).to.equal("Calm");
            expect(request.tag).to.equal("model");
            expect(request.acceleration).to.equal(index === 2 ? "remote_auto" : "local_auto");
            expect(additional).to.deep.equal({ max_new_tokens: 96 });
        });

    for (const stream of [false, true] as const)
        it(`forwards flat chat arguments with stream=${stream}`, async () => {
            let request: any;
            const client = new ChatCompletionService({ retrieve: async () => ({ signature: signature(0) }) } as any,
                { stream: (params: any) => { request = params; return predictions(); } } as any);
            if (stream) {
                const chunks = await client.create({ model: "model", messages: conversation, stream: true, stream_options: { include_usage: true }, temperature: 0, top_p: 1, seed: 1, ...additional });
                for await (const _ of chunks) { }
            } else {
                await client.create({ model: "model", messages: conversation, tools: [], max_completion_tokens: 16, reasoning_effort: "low", frequency_penalty: 0, presence_penalty: 0, stop: [], ...additional });
            }
            expect(request.inputs.max_new_tokens).to.deep.equal({ data: new Int32Array([96]), shape: [] });
            expect(request.inputs).not.to.have.property("extra");
            expect(request.inputs).not.to.have.property("extra_body");
        });

    it("rejects invalid extras before invoking a predictor and isolates cached calls", async () => {
        const requests: any[] = [];
        const client = new SpeechService({ retrieve: async () => ({ signature: signature(7) }) } as any,
            { create: async (params: any) => { requests.push(params); return prediction([{ data: new Float32Array([0]), shape: [1] }]); } } as any);
        const params = { model: "model", input: "Hello", response_format: "pcm" as const };
        for (const extra of [
            { max_new_tokens: 2048 }, { unknown: 1 }, { text: "override" }, { max_new_tokens: "96" },
            { devices: ["cuda:0"] }, { extra_body: { max_new_tokens: 96 } }, { extraBody: { max_new_tokens: 96 } }
        ])
            await expect(client.create({ ...params, ...extra })).to.be.rejectedWith(TypeError);
        expect(requests).to.have.length(0);
        await client.create({ ...params, max_new_tokens: 96 });
        await client.create(params);
        expect(requests[0].inputs).to.have.property("max_new_tokens");
        expect(requests[1].inputs).not.to.have.property("max_new_tokens");
    });
});
