/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import { OpenAICompletionsAdapter, type CompletionInputs } from "../adapters/completions"
import type { Extra } from "../adapters/extra"
import type { ChatCompletion, ChatCompletionChunk } from "../adapters/types"
import { collectCompletion } from "./_completions"

export interface ChatCompletionCreateParamsBase extends Omit<CompletionInputs, "extra"> {
    model: string;
    acceleration?: Acceleration;
    stream_options?: { include_usage?: boolean } | null;
    stream?: boolean | null;
    [name: string]: unknown;
}

export interface ChatCompletionCreateParamsNonStreaming extends ChatCompletionCreateParamsBase {
    stream?: false | null;
}

export interface ChatCompletionCreateParamsStreaming extends ChatCompletionCreateParamsBase {
    stream: true;
}

export type ChatCompletionCreateParams =    |
    ChatCompletionCreateParamsNonStreaming  |
    ChatCompletionCreateParamsStreaming;

export class ChatCompletionService {

    private readonly adapters = new Map<string, OpenAICompletionsAdapter>();

    public constructor(
        private readonly predictors: PredictorService,
        private readonly predictions: PredictionService
    ) { }

    public create(params: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion>;
    public create(params: ChatCompletionCreateParamsStreaming): Promise<AsyncGenerator<ChatCompletionChunk>>;
    public create(params: ChatCompletionCreateParamsBase): Promise<ChatCompletion | AsyncGenerator<ChatCompletionChunk>>;
    public async create(params: ChatCompletionCreateParams): Promise<ChatCompletion | AsyncGenerator<ChatCompletionChunk>> {
        const {
            model: tag,
            acceleration = "local_auto",
            messages,
            tools,
            tool_choice,
            response_format,
            reasoning_effort,
            max_completion_tokens,
            temperature,
            top_p,
            seed,
            frequency_penalty,
            presence_penalty,
            stop,
            stream,
            stream_options,
            ...extra
        } = params;
        let adapter = this.adapters.get(tag);
        if (!adapter) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            adapter = OpenAICompletionsAdapter.fromSignature(predictor.signature);
            if (!adapter)
                throw new TypeError(`${tag} has an incompatible signature for chat completions (ChatCompletionChunk)`);
            this.adapters.set(tag, adapter);
        }
        const inputs = await adapter.inputs({
            messages,
            tools,
            tool_choice,
            response_format,
            reasoning_effort,
            max_completion_tokens,
            temperature,
            top_p,
            seed,
            frequency_penalty,
            presence_penalty,
            stop,
            extra: extra as Extra
        });
        const predictions = this.predictions.stream({ tag, inputs, acceleration });
        const chunks = adapter.adapt(predictions, {
            include_usage: !stream || stream_options?.include_usage
        });
        return stream ? chunks : collectCompletion(chunks);
    }
}
