/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { ChatCompletion, ChatCompletionChunk, ChatCompletionMessageFunctionToolCall } from "../adapters/types"

export async function collectCompletion(chunks: AsyncIterable<ChatCompletionChunk>): Promise<ChatCompletion> {
    const collected: ChatCompletionChunk[] = [];
    for await (const chunk of chunks) collected.push(chunk);
    return mergeChunks(collected);
}

function mergeChunks(chunks: ChatCompletionChunk[]): ChatCompletion {
    if (chunks.length === 0)
        throw new Error("Failed to parse chat completion because model did not return any outputs");
    const choicesMap = new Map<number, ChatCompletionChunk.Choice[]>();
    for (const chunk of chunks)
        for (const choice of chunk.choices) {
            if (!choicesMap.has(choice.index))
                choicesMap.set(choice.index, []);
            choicesMap.get(choice.index)!.push(choice);
        }
    const choices = Array
        .from(choicesMap.entries())
        .map(([index, streamChoices]) => createChatCompletionChoice(index, streamChoices));
    const chunkUsages = chunks
        .map(chunk => chunk.usage)
        .filter((usage): usage is ChatCompletion.Usage => usage != null);
    // Engines report token details (e.g. cached or reasoning tokens) on the
    // final usage-bearing chunk; sums would double-count, so take the last.
    const lastDetail = <K extends keyof ChatCompletion.Usage>(key: K) => chunkUsages
        .map(usage => usage[key])
        .reverse()
        .find(detail => detail != null);
    const usage: ChatCompletion.Usage = {
        prompt_tokens: chunkUsages.reduce((sum, u) => sum + u.prompt_tokens, 0),
        completion_tokens: chunkUsages.reduce((sum, u) => sum + u.completion_tokens, 0),
        total_tokens: chunkUsages.reduce((sum, u) => sum + u.total_tokens, 0),
        ...withoutNullish({
            prompt_tokens_details: lastDetail("prompt_tokens_details"),
            completion_tokens_details: lastDetail("completion_tokens_details")
        })
    };
    return {
        object: "chat.completion",
        id: chunks[0].id,
        model: chunks[0].model,
        created: chunks[0].created,
        choices,
        usage
    };
}

function createChatCompletionChoice(
    index: number,
    choices: ChatCompletionChunk.Choice[]
): ChatCompletion.Choice {
    const deltas = choices.map(choice => choice.delta).filter(delta => delta != null);
    const role = deltas.find(delta => delta.role)?.role ?? "assistant";
    const content = deltas.map(delta => delta.content ?? "").join("");
    const reasoningContent = deltas.map(delta => delta.reasoning_content ?? "").join("");
    const toolCalls = mergeToolCalls(deltas);
    const message: ChatCompletion.Message = { role, content };
    if (reasoningContent)
        message.reasoning_content = reasoningContent;
    if (toolCalls)
        message.tool_calls = toolCalls;
    const finish_reason = choices
        .map(choice => choice.finish_reason)
        .find(reason => reason != null) ?? "stop";
    return { index, message, finish_reason, logprobs: null };
}

/**
 * Accumulate streamed tool call fragments into completed tool calls, keyed by
 * fragment index: the first fragment carries the id and function name;
 * subsequent fragments append argument text.
 */
function mergeToolCalls(
    deltas: ChatCompletionChunk.Choice.Delta[]
): ChatCompletionMessageFunctionToolCall[] | null {
    const calls = new Map<number, { id: string, name: string, arguments: string }>();
    for (const delta of deltas)
        for (const fragment of delta.tool_calls ?? []) {
            if (!calls.has(fragment.index))
                calls.set(fragment.index, { id: "", name: "", arguments: "" });
            const call = calls.get(fragment.index)!;
            if (fragment.id)
                call.id = fragment.id;
            if (fragment.function?.name)
                call.name = fragment.function.name;
            if (fragment.function?.arguments)
                call.arguments += fragment.function.arguments;
        }
    if (calls.size === 0)
        return null;
    return Array
        .from(calls.entries())
        .sort(([a], [b]) => a - b)
        .map(([, call]) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments }
        }));
}

function withoutNullish<T extends object>(value: T): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v != null));
}
