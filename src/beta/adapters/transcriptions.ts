/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { getFxnc } from "../../c"
import { isTensor } from "../../types"
import type { Parameter, Prediction, Signature, Tensor, Value } from "../../types"
import { isAudio, type Audio } from "../types"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import type { Transcription } from "./types"
import { FLOAT_DTYPES, getParameter, result } from "./_utils"

export interface TranscriptionInputs {
    file: Blob | ArrayBuffer | Uint8Array | Audio;
    language?: string;
    prompt?: string;
    temperature?: number;
    extra?: Extra | null;
}

export interface OpenAITranscriptionsOptions {
    /**
     * Input audio duration; used only when the predictor returns no usage.
     */
    duration?: number;
}

export class OpenAITranscriptionsAdapter {

    public readonly kind = "openai.audio.transcriptions.create";

    private constructor(
        public readonly audio: Parameter,
        public readonly output: number,
        public readonly usage: number | null,
        public readonly language: Parameter | null,
        public readonly prompt: Parameter | null,
        public readonly temperature: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAITranscriptionsAdapter | null {
        signature = structuredClone(signature);
        // Exactly one required audio input with its decoding sample rate.
        const [, audio] = getParameter(signature.inputs.filter(p => !p.optional), {
            dtype: ["float32", "array_list"], denotation: "audio"
        });
        if (!audio || !Number.isFinite(audio.sampleRate) || !(audio.sampleRate > 0))
            return null;
        const [, language] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.audio.transcriptions.language"
        });
        const [, prompt] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.audio.transcriptions.prompt"
        });
        const [, temperature] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.temperature"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "audio": audio,
                "openai.audio.transcriptions.language": language,
                "openai.audio.transcriptions.prompt": prompt,
                "openai.chat.completions.temperature": temperature
            },
            ["file", "language", "prompt", "temperature"]
        );
        if (!additionalParameters)
            return null;
        const [output] = getParameter(signature.outputs, { dtype: ["string", "list"] });
        if (output == null)
            return null;
        const usages = signature.outputs.filter(p => p.dtype === "dict" && p.schema?.title === "Usage");
        const usage = usages.length === 1 ? signature.outputs.indexOf(usages[0]) : null;
        return new OpenAITranscriptionsAdapter(audio, output, usage, language, prompt, temperature, additionalParameters);
    }

    public async inputs({ file, language, prompt, temperature = 0, extra }: TranscriptionInputs): Promise<Record<string, Value>> {
        const samples = await readAudioSamples(file, this.audio.sampleRate);
        const inputs: Record<string, Value> = { [this.audio.name]: this.audio.dtype === "array_list" ? [samples] : samples };
        if (this.language && language != null) inputs[this.language.name] = language;
        if (this.prompt && prompt != null) inputs[this.prompt.name] = prompt;
        if (this.temperature) inputs[this.temperature.name] = temperature;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
    }

    public duration(inputs: Record<string, Value>): number {
        const value = inputs[this.audio.name];
        const audio = this.audio.dtype === "array_list" && Array.isArray(value) ? value[0] : value;
        if (!isTensor(audio))
            throw new TypeError("Expected prepared audio samples");
        // Frames, not interleaved sample count: stereo must not double duration.
        return audio.shape[0] / this.audio.sampleRate;
    }

    public adapt(
        prediction: Prediction,
        options: OpenAITranscriptionsOptions = {}
    ): Transcription {
        let text = result(prediction, this.output);
        if (Array.isArray(text)) text = text[0];
        if (typeof text !== "string")
            throw new TypeError("Transcription output must be a string or nonempty string list");
        // Returned token/duration usage is canonical; native latency is never audio usage.
        const usage = this.usage == null
            ? { type: "duration", seconds: options.duration }
            : result(prediction, this.usage);
        if (!validUsage(usage))
            throw new TypeError("Transcription requires valid returned usage or the input audio duration");
        return { text, usage };
    }
}

function validUsage(value: unknown): value is Transcription.Usage {
    if (!value || typeof value !== "object")
        return false;
    const usage = value as Transcription.Usage;
    if (usage.type === "duration")
        return Number.isFinite(usage.seconds) && usage.seconds >= 0;
    if (usage.type !== "tokens")
        return false;
    return [usage.input_tokens, usage.output_tokens, usage.total_tokens,
        usage.input_token_details?.text_tokens, usage.input_token_details?.audio_tokens]
        .every(n => Number.isInteger(n) && n >= 0);
}

async function readAudioSamples(file: TranscriptionInputs["file"], sampleRate: number): Promise<Tensor> {
    if (isAudio(file)) {
        if (file.sampleRate !== sampleRate)
            throw new TypeError(`Expected audio at ${sampleRate}Hz`);
        const frames = file.samples.length / file.channelCount;
        if (!Number.isInteger(frames) || frames <= 0)
            throw new TypeError("Invalid audio sample count");
        return { data: file.samples, shape: file.channelCount === 1 ? [frames] : [frames, file.channelCount] };
    }
    const buffer = file instanceof ArrayBuffer ? file : file instanceof Uint8Array
        ? Uint8Array.from(file).buffer : file instanceof Blob ? await file.arrayBuffer() : null;
    if (!buffer)
        throw new TypeError("Expected encoded audio or an Audio buffer");
    const { FXNValue } = await getFxnc();
    const value = FXNValue.createFromBuffer(buffer, `audio/*;rate=${sampleRate}`);
    try {
        const samples = value.toObject();
        if (
            !isTensor(samples) ||
            !(samples.data instanceof Float32Array) ||
            ![1, 2].includes(samples.shape.length) ||
            samples.shape.some(n => !Number.isSafeInteger(n) || n <= 0) ||
            samples.shape.reduce((a, b) => a * b, 1) !== samples.data.length
        )
            throw new TypeError("Failed to decode audio into PCM samples");
        return samples;
    } finally { value.dispose(); }
}
