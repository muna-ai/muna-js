/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { getFxnc } from "../../c"
import { isTensor } from "../../types"
import type { Parameter, Prediction, Signature, Value } from "../../types"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import { FLOAT_DTYPES, getParameter, result } from "./_utils"

export type SpeechResponseFormat = "aac" | "flac" | "mp3" | "opus" | "pcm" | "wav";
export type SpeechStreamFormat = "audio" | "sse";

export interface OpenAISpeechOptions {
    response_format?: SpeechResponseFormat;
    stream_format?: SpeechStreamFormat;
}

export interface SpeechInputs {
    input: string;
    voice?: string;
    speed?: number;
    instructions?: string;
    extra?: Extra | null;
}

export class OpenAISpeechAdapter {

    public readonly kind = "openai.audio.speech.create";

    private constructor(
        public readonly input: Parameter,
        public readonly voice: Parameter | null,
        public readonly output: number,
        public readonly sampleRate: number,
        public readonly speed: Parameter | null,
        public readonly instructions: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAISpeechAdapter | null {
        signature = structuredClone(signature);
        // Explicit prompt annotations opt in; fixed-voice models need no voice input.
        const [, input] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.audio.speech.input"
        });
        const [, voice] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.audio.speech.voice"
        });
        const [, speed] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.audio.speech.speed"
        });
        const [, instructions] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.audio.speech.instructions"
        });
        // Optional roles must still be unambiguous and have the correct dtype.
        for (const [role, matched] of Object.entries({ input, voice, speed, instructions })) {
            const count = signature.inputs.filter(p => p.denotation === `openai.audio.speech.${role}`).length;
            if (count > 1 || (count > 0 && !matched))
                return null;
        }
        const additionalParameters = extraParameters(
            signature, {
                "openai.audio.speech.input": input,
                "openai.audio.speech.voice": voice,
                "openai.audio.speech.speed": speed,
                "openai.audio.speech.instructions": instructions
            },
            ["input", "voice", "speed", "instructions"]
        );
        if (!input || !additionalParameters)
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
        return new OpenAISpeechAdapter(
            input,
            voice,
            output,
            audio.sampleRate,
            speed,
            instructions,
            additionalParameters
        );
    }

    public inputs({
        input,
        voice,
        speed = 1,
        instructions,
        extra
    }: SpeechInputs): Record<string, Value> {
        const inputs: Record<string, Value> = {
            [this.input.name]: input
        };
        if (this.voice) {
            if (voice != null)
                inputs[this.voice.name] = voice;
            else if (!this.voice.optional)
                throw new TypeError("This speech predictor requires a voice");
        }
        if (this.instructions) {
            if (instructions != null)
                inputs[this.instructions.name] = instructions;
            else if (!this.instructions.optional)
                throw new TypeError("This speech predictor requires instructions");
        } else if (instructions?.trim()) {
            throw new TypeError("This speech predictor does not support instructions");
        }
        if (this.speed)
            inputs[this.speed.name] = speed;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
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
