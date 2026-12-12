/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { Parameter, Prediction, Signature, Value } from "../../types"
import { imageList, type ImageInput } from "./edits"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import { parseCompletionChunk } from "./completions"
import type { ChatCompletionChunk } from "./types"
import { FLOAT_DTYPES, getParameter, INTEGER_DTYPES, result } from "./_utils"

export interface TextBlock {
    type: "text";
    text: string;
}

export interface ThinkingBlock {
    type: "thinking";
    thinking: string;
    signature?: string;
}

export interface ToolUseBlock {
    type: "tool_use";
    id: string;
    name: string;
    input: Record<string, unknown>;
}

export interface ImageBlockParam {
    type: "image";
    source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string };
}

export interface ToolResultBlockParam {
    type: "tool_result";
    tool_use_id: string;
    content: string | (TextBlock | ImageBlockParam)[];
    is_error?: boolean;
}

export interface MessageParam {
    role: "user" | "assistant";
    content: string | (TextBlock | ThinkingBlock | ToolUseBlock | ImageBlockParam | ToolResultBlockParam)[];
}

export interface ToolParam {
    name: string;
    description?: string;
    input_schema: Record<string, unknown>;
}

export interface MessagesInputs {
    messages: MessageParam[];
    max_tokens: number;
    system?: string | TextBlock[];
    stop_sequences?: string[];
    temperature?: number;
    top_k?: number;
    top_p?: number;
    tools?: ToolParam[];
    extra?: Extra | null;
}

export interface MessageUsage {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
}

export type MessageStopReason = "end_turn" | "max_tokens" | "tool_use" | "refusal";

export interface Message {
    id: string;
    type: "message";
    role: "assistant";
    model: string;
    content: (TextBlock | ThinkingBlock | ToolUseBlock)[];
    stop_reason: MessageStopReason | null;
    stop_sequence: string | null;
    usage: MessageUsage;
}

export type MessageStreamEvent =
    { type: "message_start"; message: Message } |
    { type: "content_block_start"; index: number; content_block: TextBlock | ThinkingBlock | ToolUseBlock } |
    { type: "content_block_delta"; index: number; delta: { type: "text_delta"; text: string } | { type: "thinking_delta"; thinking: string } | { type: "input_json_delta"; partial_json: string } } |
    { type: "content_block_stop"; index: number } |
    { type: "message_delta"; delta: { stop_reason: MessageStopReason; stop_sequence: string | null }; usage: MessageUsage } |
    { type: "message_stop" };

/**
 * Anthropic requests bind to the same annotated predictor conversation wire.
 */
export class AnthropicMessagesAdapter {

    public readonly kind = "anthropic.messages.create";

    private constructor(
        public readonly messages: Parameter,
        public readonly output: number,
        public readonly max_tokens: Parameter | null,
        public readonly stop_sequences: Parameter | null,
        public readonly temperature: Parameter | null,
        public readonly top_k: Parameter | null,
        public readonly top_p: Parameter | null,
        public readonly tools: Parameter | null,
        public readonly images: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): AnthropicMessagesAdapter | null {
        signature = structuredClone(signature);
        const [, messages] = getParameter(signature.inputs, {
            dtype: "list",
            denotation: "openai.chat.completions.messages"
        });
        if (!messages)
            return null;
        const [, max_tokens] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.chat.completions.max_output_tokens"
        });
        const [, stop_sequences] = getParameter(signature.inputs, {
            dtype: "list",
            denotation: "openai.chat.completions.stop"
        });
        const [, temperature] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.temperature"
        });
        const [, top_k] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "anthropic.messages.top_k"
        });
        const [, top_p] = getParameter(signature.inputs, {
            dtype: FLOAT_DTYPES,
            denotation: "openai.chat.completions.top_p"
        });
        const [, tools] = getParameter(signature.inputs, {
            dtype: "list",
            denotation: "openai.chat.completions.tools"
        });
        const [, images] = getParameter(signature.inputs, {
            dtype: "image_list",
            denotation: "openai.chat.completions.images"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "openai.chat.completions.messages": messages,
                "openai.chat.completions.images": images,
                "openai.chat.completions.audios": null,
                "openai.chat.completions.temperature": temperature,
                "openai.chat.completions.top_p": top_p,
                "openai.chat.completions.seed": null,
                "openai.chat.completions.max_output_tokens": max_tokens,
                "openai.chat.completions.frequency_penalty": null,
                "openai.chat.completions.presence_penalty": null,
                "openai.chat.completions.response_format": null,
                "openai.chat.completions.reasoning_effort": null,
                "openai.chat.completions.tools": tools,
                "openai.chat.completions.stop": stop_sequences,
                "anthropic.messages.top_k": top_k
            },
            [
                "messages", "temperature", "top_p", "seed", "max_completion_tokens",
                "max_output_tokens", "frequency_penalty", "presence_penalty",
                "response_format", "reasoning_effort", "tools", "tool_choice", "stop",
                "stop_sequences", "stream_options", "max_tokens", "system", "top_k"
            ]
        );
        if (!additionalParameters)
            return null;
        const [output, chunk] = getParameter(signature.outputs, { dtype: "dict" });
        if (output == null || chunk.schema?.title !== "ChatCompletionChunk")
            return null;
        return new AnthropicMessagesAdapter(
            messages,
            output,
            max_tokens,
            stop_sequences,
            temperature,
            top_k,
            top_p,
            tools,
            images,
            additionalParameters
        );
    }

    public async inputs(params: MessagesInputs): Promise<Record<string, Value>> {
        if (!params.messages?.length)
            throw new TypeError("messages must contain at least one message");
        const conversation: Record<string, unknown>[] = [];
        const images: ImageInput[] = [];
        if (params.system != null)
            conversation.push({
                role: "system",
                content: flattenText(params.system)
            });
        const imagePart = (block: ImageBlockParam) => {
            if (!this.images)
                throw new TypeError("This predictor does not support image content");
            const source = block.source;
            if (source.type !== "url" && source.type !== "base64")
                throw new TypeError("Unsupported image source");
            images.push(source.type === "url" ? source.url : `data:${source.media_type};base64,${source.data}`);
            return { type: "image" };
        };
        for (const message of params.messages) {
            const { role, content } = message;
            if (role !== "assistant" && role !== "user")
                throw new TypeError("Anthropic messages require user or assistant roles");
            if (typeof content === "string") {
                if (role !== "assistant" && !content.trim())
                    throw new TypeError("Messages must have non-empty content");
                conversation.push({ role, content });
                continue;
            }
            const parts: Record<string, unknown>[] = [], calls: Record<string, unknown>[] = [], thinking: string[] = [];
            const results: Record<string, unknown>[] = [];
            // Tool results come first on the predictor wire, including their images.
            const blocks = [...content].sort((a, b) => Number(b.type === "tool_result") - Number(a.type === "tool_result"));
            for (const block of blocks) {
                if (block.type === "text")
                    parts.push({ type: "text", text: block.text });
                else if (block.type === "image")
                    parts.push(imagePart(block));
                else if (block.type === "thinking" && role === "assistant")
                    thinking.push(block.thinking);
                else if (block.type === "tool_use" && role === "assistant")
                    calls.push({
                    id: block.id,
                    type: "function",
                    function: { name: block.name, arguments: JSON.stringify(block.input) }
                });
                else if (block.type === "tool_result" && role === "user") {
                    let value: string | Record<string, unknown>[] = typeof block.content === "string" ? block.content
                        : block.content.map(part => part.type === "image" ? imagePart(part) : { type: "text", text: part.text });
                    if (block.is_error)
                        value = typeof value === "string" ? `Error: ${value}` : [{ type: "text", text: "Error:" }, ...value];
                    results.push({ role: "tool", tool_call_id: block.tool_use_id, content: value });
                } else throw new TypeError("Unsupported Anthropic content block");
            }
            if (role === "user" && !results.length && !parts.some(part => part.type !== "text" || String(part.text).trim()))
                throw new TypeError("Messages must have non-empty content");
            conversation.push(...results);
            if (parts.length || calls.length || thinking.length || !results.length) conversation.push({
                role, content: parts.every(part => part.type === "text") ? parts.map(part => part.text).join("") : parts,
                ...(calls.length ? { tool_calls: calls } : {}),
                ...(thinking.length ? { reasoning_content: thinking.join("") } : {})
            });
        }
        const inputs: Record<string, Value> = { [this.messages.name]: conversation };
        if (images.length) inputs[this.images.name] = await imageList(images);
        else if (this.images && !this.images.optional)
            throw new TypeError("This predictor requires image content");
        if (this.max_tokens) inputs[this.max_tokens.name] = params.max_tokens;
        if (this.stop_sequences && params.stop_sequences != null) inputs[this.stop_sequences.name] = params.stop_sequences;
        if (this.temperature && params.temperature != null) inputs[this.temperature.name] = params.temperature;
        if (this.top_k && params.top_k != null) inputs[this.top_k.name] = params.top_k;
        if (this.top_p && params.top_p != null) inputs[this.top_p.name] = params.top_p;
        if (params.tools?.length && !this.tools)
            throw new TypeError("This predictor does not support tool calling");
        if (this.tools && params.tools != null) inputs[this.tools.name] = params.tools.map(tool => ({
            type: "function",
            function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.input_schema
            }
        }));
        return bindExtraInputs(inputs, params.extra, this.additionalParameters);
    }

    public async *adapt(predictions: AsyncIterable<Prediction>): AsyncGenerator<MessageStreamEvent> {
        const output = this.output;
        async function* chunks() {
            for await (const prediction of predictions)
                yield parseCompletionChunk(result(prediction, output));
        }
        yield* messageEvents(chunks());
    }
}

function flattenText(content: string | TextBlock[]): string {
    if (typeof content === "string")
        return content;
    if (content.some(block => block.type !== "text"))
        throw new TypeError("System content must contain text blocks");
    return content.map(block => block.text).join("");
}

interface ToolState {
    block: number | null;
    id: string;
    name: string;
    arguments: string[];
}

/**
 * Invocation-local stream state, including buffered tool headers and usage.
 */
async function* messageEvents(chunks: AsyncIterable<ChatCompletionChunk>): AsyncGenerator<MessageStreamEvent> {
    let started = false, blockIndex = -1;
    let textBlock: number | null = null;
    let textKind: "thinking" | "text" | null = null;
    const tools = new Map<number, ToolState>();
    let inputTokens = 0, outputTokens = 0;
    let cacheRead: number | undefined, cacheWrite: number | undefined;
    let stopReason: MessageStopReason = "end_turn";
    for await (const chunk of chunks) {
        if (chunk.choices.length > 1 || chunk.choices.some(choice => choice.index !== 0))
            throw new TypeError("Anthropic messages require a single completion choice");
        if (!started) {
            started = true;
            yield {
                type: "message_start",
                message: {
                    id: chunk.id,
                    type: "message",
                    role: "assistant",
                    model: chunk.model,
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 0, output_tokens: 0 }
                }
            };
        }
        if (chunk.usage) {
            inputTokens += chunk.usage.prompt_tokens;
            outputTokens += chunk.usage.completion_tokens;
            cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ?? cacheRead;
            cacheWrite = chunk.usage.prompt_tokens_details?.cache_write_tokens ?? cacheWrite;
        }
        const choice = chunk.choices[0];
        if (!choice)
            continue;
        if (choice.finish_reason) stopReason = choice.finish_reason === "length" ? "max_tokens"
            : choice.finish_reason === "tool_calls" || choice.finish_reason === "function_call" ? "tool_use"
            : choice.finish_reason === "content_filter" ? "refusal" : "end_turn";
        const delta = choice.delta;
        if (!delta)
            continue;
        for (const [kind, text] of [["thinking", delta.reasoning_content], ["text", delta.content]] as const) {
            if (!text)
                continue;
            if (textKind !== kind) {
                if (textBlock != null)
                    yield { type: "content_block_stop", index: textBlock };
                textBlock = ++blockIndex;
                textKind = kind;
                yield {
                    type: "content_block_start",
                    index: textBlock,
                    content_block: kind === "thinking" ? { type: "thinking", thinking: "" } : { type: "text", text: "" }
                };
            }
            yield {
                type: "content_block_delta",
                index: textBlock,
                delta: kind === "thinking" ? { type: "thinking_delta", thinking: text } : { type: "text_delta", text }
            };
        }
        for (const call of delta.tool_calls ?? []) {
            if (textBlock != null) {
                yield { type: "content_block_stop", index: textBlock };
                textBlock = textKind = null;
            }
            const state = tools.get(call.index) ?? { block: null, id: "", name: "", arguments: [] };
            tools.set(call.index, state);
            state.id += call.id ?? "";
            state.name += call.function?.name ?? "";
            if (call.function?.arguments) state.arguments.push(call.function.arguments);
            if (state.block == null && state.id && state.name) {
                state.block = ++blockIndex;
                yield { type: "content_block_start", index: state.block,
                    content_block: { type: "tool_use", id: state.id, name: state.name, input: {} } };
            }
            if (state.block != null) {
                for (const argument of state.arguments)
                    yield {
                        type: "content_block_delta",
                        index: state.block,
                        delta: {
                            type: "input_json_delta",
                            partial_json: argument
                        }
                    };
                state.arguments = [];
            }
        }
    }
    if (!started)
        throw new TypeError("Message predictor did not return any chunks");
    if (textBlock != null)
        yield { type: "content_block_stop", index: textBlock };
    for (const state of tools.values()) {
        if (state.block == null)
            throw new TypeError("Tool call did not provide an id and name");
        yield { type: "content_block_stop", index: state.block };
    }
    yield { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: {
        input_tokens: inputTokens - (cacheRead ?? 0) - (cacheWrite ?? 0), output_tokens: outputTokens,
        ...(cacheRead == null ? {} : { cache_read_input_tokens: cacheRead }),
        ...(cacheWrite == null ? {} : { cache_creation_input_tokens: cacheWrite })
    } };
    yield { type: "message_stop" };
}
