/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { decode } from "base64-arraybuffer"
import { getFxnc } from "../../c"
import { isTensor } from "../../types"
import type { Image, Parameter, Prediction, Signature, Tensor, Value } from "../../types"
import type {
    ChatCompletion, ChatCompletionChunk, ChatCompletionMessage,
    ChatCompletionFunctionTool, ChatCompletionToolChoice,
    ChatCompletionReasoningEffort
} from "./types"
import { readImage } from "./edits"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import { ChatCompletionChunkSchema, ChatCompletionMessageSchema } from "./_schema"
import { FLOAT_DTYPES, getParameter, INTEGER_DTYPES, result } from "./_utils"

export interface CompletionInputs {
    messages: ChatCompletionMessage[];
    tools?: ChatCompletionFunctionTool[] | null;
    tool_choice?: ChatCompletionToolChoice | null;
    response_format?: Record<string, object>;
    reasoning_effort?: ChatCompletionReasoningEffort | null;
    max_completion_tokens?: number | null;
    temperature?: number | null;
    top_p?: number | null;
    seed?: number | null;
    frequency_penalty?: number | null;
    presence_penalty?: number | null;
    stop?: string[] | null;
    extra?: Extra | null;
}

export interface OpenAICompletionsOptions {
    include_usage?: boolean;
}

export class OpenAICompletionsAdapter {

    public readonly kind = "openai.chat.completions.create";

    private constructor(
        public readonly messages: Parameter,
        public readonly output: number,
        public readonly images: Parameter | null,
        public readonly audios: Parameter | null,
        public readonly temperature: Parameter | null,
        public readonly top_p: Parameter | null,
        public readonly seed: Parameter | null,
        public readonly max_completion_tokens: Parameter | null,
        public readonly frequency_penalty: Parameter | null,
        public readonly presence_penalty: Parameter | null,
        public readonly response_format: Parameter | null,
        public readonly reasoning_effort: Parameter | null,
        public readonly tools: Parameter | null,
        public readonly stop: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAICompletionsAdapter | null {
        signature = structuredClone(signature);
        // Chat compatibility is explicitly opted in by the messages denotation.
        const [, messages] = getParameter(signature.inputs.filter(p => !p.optional), {
            dtype: "list",
            denotation: "openai.chat.completions.messages"
        });
        if (!messages)
            return null;
        const [, images] = getParameter(signature.inputs, {
            dtype: "image_list",
            denotation: "openai.chat.completions.images"
        });
        const [, audios] = getParameter(signature.inputs, {
            dtype: "array_list",
            denotation: "openai.chat.completions.audios"
        });
        if (audios && !(audios.sampleRate > 0))
            return null;
        const [, temperature] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.temperature"
        });
        const [, top_p] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.top_p"
        });
        const [, seed] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.chat.completions.seed"
        });
        const [, max_completion_tokens] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.chat.completions.max_output_tokens"
        });
        const [, frequency_penalty] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.frequency_penalty"
        });
        const [, presence_penalty] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.presence_penalty"
        });
        const [, response_format] = getParameter(signature.inputs, {
            dtype: "dict",
            denotation: "openai.chat.completions.response_format"
        });
        const [, reasoning_effort] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.chat.completions.reasoning_effort"
        });
        const [, tools] = getParameter(signature.inputs, {
            dtype: "list",
            denotation: "openai.chat.completions.tools"
        });
        const [, stop] = getParameter(signature.inputs, {
            dtype: "list",
            denotation: "openai.chat.completions.stop"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "openai.chat.completions.messages": messages,
                "openai.chat.completions.images": images,
                "openai.chat.completions.audios": audios,
                "openai.chat.completions.temperature": temperature,
                "openai.chat.completions.top_p": top_p,
                "openai.chat.completions.seed": seed,
                "openai.chat.completions.max_output_tokens": max_completion_tokens,
                "openai.chat.completions.frequency_penalty": frequency_penalty,
                "openai.chat.completions.presence_penalty": presence_penalty,
                "openai.chat.completions.response_format": response_format,
                "openai.chat.completions.reasoning_effort": reasoning_effort,
                "openai.chat.completions.tools": tools,
                "openai.chat.completions.stop": stop
            },
            [
                "messages", "temperature", "top_p", "seed",
                "max_completion_tokens", "max_output_tokens",
                "frequency_penalty", "presence_penalty",
                "response_format", "reasoning_effort",
                "tools", "tool_choice", "stop",
                "stop_sequences", "stream_options"
            ]
        );
        if (!additionalParameters)
            return null;
        // Preserve the original index if the predictor has other outputs.
        const outputs = signature.outputs
            .map((p, i) => ({ p, i }))
            .filter(({ p }) => p.dtype === "dict" && p.schema?.title === "ChatCompletionChunk");
        if (outputs.length !== 1)
            return null;
        return new OpenAICompletionsAdapter(
            messages,
            outputs[0].i,
            images,
            audios,
            temperature,
            top_p,
            seed,
            max_completion_tokens,
            frequency_penalty,
            presence_penalty,
            response_format,
            reasoning_effort,
            tools,
            stop,
            additionalParameters
        );
    }

    public async inputs(params: CompletionInputs): Promise<Record<string, Value>> {
        const conversation = await normalizeConversation(
            params.messages,
            this.images,
            this.audios
        );
        const inputs: Record<string, Value> = {
            [this.messages.name]: conversation.messages
        };
        if (conversation.images.length)
            inputs[this.images.name] = conversation.images;
        else if (this.images && !this.images.optional)
            throw new TypeError("This predictor requires image content");
        if (conversation.audios.length) inputs[this.audios.name] = conversation.audios;
        else if (this.audios && !this.audios.optional)
            throw new TypeError("This predictor requires audio content");
        const tools = params.tool_choice === "none" ? undefined : params.tools;
        if (tools?.length && !this.tools)
            throw new TypeError("This predictor does not support tool calling");
        if (tools != null && this.tools)
            inputs[this.tools.name] = tools;
        if (this.temperature && params.temperature != null)
            inputs[this.temperature.name] = params.temperature;
        if (this.top_p && params.top_p != null)
            inputs[this.top_p.name] = params.top_p;
        if (this.seed && params.seed != null)
            inputs[this.seed.name] = params.seed;
        if (this.max_completion_tokens && params.max_completion_tokens != null)
            inputs[this.max_completion_tokens.name] = params.max_completion_tokens;
        if (this.frequency_penalty && params.frequency_penalty != null)
            inputs[this.frequency_penalty.name] = params.frequency_penalty;
        if (this.presence_penalty && params.presence_penalty != null)
            inputs[this.presence_penalty.name] = params.presence_penalty;
        if (this.response_format && params.response_format != null)
            inputs[this.response_format.name] = params.response_format;
        if (this.reasoning_effort && params.reasoning_effort != null)
            inputs[this.reasoning_effort.name] = params.reasoning_effort;
        if (this.stop && params.stop != null)
            inputs[this.stop.name] = params.stop;
        return bindExtraInputs(inputs, params.extra, this.additionalParameters);
    }

    public async *adapt(
        predictions: AsyncIterable<Prediction>,
        { include_usage = false }: OpenAICompletionsOptions = {}
    ): AsyncGenerator<ChatCompletionChunk> {
        let last: ChatCompletionChunk | null = null;
        let usage: ChatCompletion.Usage | null = null;
        for await (const prediction of predictions) {
            const chunk = parseCompletionChunk(result(prediction, this.output));
            last = chunk;
            if (chunk.usage) {
                usage = {
                    prompt_tokens: (usage?.prompt_tokens ?? 0) + chunk.usage.prompt_tokens,
                    completion_tokens: (usage?.completion_tokens ?? 0) + chunk.usage.completion_tokens,
                    total_tokens: (usage?.total_tokens ?? 0) + chunk.usage.total_tokens,
                    prompt_tokens_details: chunk.usage.prompt_tokens_details ?? usage?.prompt_tokens_details,
                    completion_tokens_details: chunk.usage.completion_tokens_details ?? usage?.completion_tokens_details
                };
            }
            if (chunk.choices.length)
                yield { ...chunk, usage: null };
        }
        if (!last)
            throw new TypeError("Chat predictor did not return any chunks");
        if (include_usage && usage)
            yield { ...last, choices: [], usage };
    }
}

export function parseCompletionChunk(value: unknown): ChatCompletionChunk {
    const parsed = ChatCompletionChunkSchema.safeParse(value);
    // Never embed model output (which may contain customer content) in errors.
    if (!parsed.success)
        throw new TypeError("Chat predictor must yield valid ChatCompletionChunk outputs");
    return parsed.data as ChatCompletionChunk;
}

async function normalizeConversation(
    messages: ChatCompletionMessage[],
    imagesParam: Parameter | null,
    audiosParam: Parameter | null
) {
    if (!messages?.length)
        throw new TypeError("messages must contain at least one message");
    const normalized: Record<string, unknown>[] = [];
    const images: Image[] = [];
    const audios: Tensor[] = [];
    for (const raw of messages) {
        const parsed = ChatCompletionMessageSchema.safeParse(raw);
        if (!parsed.success)
            throw new TypeError("Invalid chat message");
        const message = parsed.data;
        const wire: Record<string, unknown> = Object.fromEntries(Object.entries(message).filter(([, v]) => v != null));
        if (message.role === "assistant" && message.content == null)
            wire.content = "";
        if (
            message.role !== "assistant" &&
            message.role !== "tool" &&
            !(typeof message.content === "string" ? message.content.trim() : message.content?.some(part => part.type === "text" ? part.text.trim() : true))
        )
            throw new TypeError("Chat messages must have non-empty content");
        if (Array.isArray(message.content)) {
            const parts: unknown[] = [];
            for (const part of message.content) {
                if (part.type === "image_url") {
                    if (!imagesParam)
                        throw new TypeError("This predictor does not support image content");
                    images.push(await readImage(part.image_url.url));
                    parts.push({ type: "image" });
                } else if (part.type === "input_audio") {
                    if (!audiosParam)
                        throw new TypeError("This predictor does not support audio content");
                    const { FXNValue } = await getFxnc();
                    const value = FXNValue.createFromBuffer(decode(part.input_audio.data), `audio/${part.input_audio.format};rate=${audiosParam.sampleRate}`);
                    try {
                        const audio = value.toObject();
                        if (!isTensor(audio))
                            throw new TypeError("Failed to decode audio content");
                        audios.push(audio);
                    } finally { value.dispose(); }
                    parts.push({ type: "audio" });
                } else if (part.type === "file")
                    throw new TypeError("File content parts are not supported");
                else parts.push(part);
            }
            wire.content = parts;
        }
        normalized.push(wire);
    }
    return { messages: normalized, images, audios };
}
