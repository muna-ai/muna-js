/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { getFxnc } from "../../c"
import { isTensor } from "../../types"
import type { Parameter, Prediction, Signature, Value } from "../../types"
import { FLOAT_DTYPES, getParameter, result, validateInputs } from "./_utils"

export type SpeechResponseFormat = "aac" | "flac" | "mp3" | "opus" | "pcm" | "wav";
export type SpeechStreamFormat = "audio" | "sse";
export interface OpenAISpeechOptions {
    response_format?: SpeechResponseFormat;
    stream_format?: SpeechStreamFormat;
}
export interface SpeechInputs { input: string; voice: string; speed?: number; }

export class OpenAISpeechAdapter {

    public readonly kind = "openai.audio.speech.create";

    private constructor(
        public readonly input: Parameter,
        public readonly voice: Parameter,
        public readonly output: number,
        public readonly sampleRate: number,
        public readonly speed: Parameter | null
    ) { }

    public static fromSignature(signature: Signature): OpenAISpeechAdapter | null {
        signature = structuredClone(signature);
        const required = signature.inputs.filter(p => !p.optional);
        // Voice is also a string; it must never be mistaken for the text.
        const [, voice] = getParameter(required, {
            dtype: "string",
            denotation: "openai.audio.speech.voice"
        });
        if (!voice)
            return null;
        const [, input] = getParameter(
            required.filter(p => p.name !== voice.name),
            { dtype: "string" }
        );
        if (!input)
            return null;
        const [, speed] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.audio.speech.speed"
        });
        if (!validateInputs(signature, [input, voice, speed]))
            return null;
        const [output, audio] = getParameter(signature.outputs, {
            dtype: "float32",
            denotation: "audio"
        });
        if (
            output == null ||
            !Number.isFinite(audio.sampleRate) ||
            !(audio.sampleRate > 0)
        )
            return null;
        return new OpenAISpeechAdapter(input, voice, output, audio.sampleRate, speed);
    }

    public inputs({ input, voice, speed = 1 }: SpeechInputs): Record<string, Value> {
        const inputs: Record<string, Value> = {
            [this.input.name]: input,
            [this.voice.name]: voice
        };
        if (this.speed) inputs[this.speed.name] = speed;
        return inputs;
    }

    public async adapt(
        prediction: Prediction,
        { response_format = "mp3", stream_format = "audio" }: OpenAISpeechOptions = {}
    ): Promise<Response> {
        if (stream_format !== "audio")
            throw new TypeError("Only audio speech responses are supported");
        if (!["aac", "flac", "mp3", "opus", "pcm", "wav"].includes(response_format))
            throw new TypeError("Unsupported speech format");
        const audio = result(prediction, this.output);
        if (
            !isTensor(audio) ||
            !(audio.data instanceof Float32Array) ||
            ![1, 2].includes(audio.shape.length) ||
            audio.shape.some(n => !Number.isSafeInteger(n) || n <= 0) ||
            audio.shape.reduce((a, b) => a * b, 1) !== audio.data.length
        )
            throw new TypeError("Speech output must be float32 PCM shaped [frames] or [frames, channels]");
        const channels = audio.shape[1] ?? 1;
        let content: ArrayBuffer;
        let contentType: string;
        if (response_format === "pcm") {
            // Copy exactly the view's bytes, not the entire underlying buffer.
            content = audio.data.slice().buffer as ArrayBuffer;
            contentType = `audio/pcm;rate=${this.sampleRate};channels=${channels};encoding=float;bits=32`;
        } else {
            const { FXNValue } = await getFxnc();
            const value = FXNValue.createArray(audio.data, audio.shape, 0);
            contentType = `audio/${response_format};rate=${this.sampleRate}`;
            try { content = value.serialize(contentType); }
            finally { value.dispose(); }
        }
        return new Response(content, {
            headers: {
                "Content-Type": contentType,
                "Content-Length": String(content.byteLength)
            }
        });
    }
}
