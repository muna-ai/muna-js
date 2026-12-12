/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import { OpenAIEmbeddingsAdapter, type EmbeddingInputs, type OpenAIEmbeddingsOptions } from "../adapters/embeddings"
import type { Extra } from "../adapters/extra"
import type { CreateEmbeddingResponse } from "../adapters/types"

export interface EmbeddingCreateParams extends Omit<EmbeddingInputs, "extra">, OpenAIEmbeddingsOptions {
    model: string;
    acceleration?: Acceleration;
    [name: string]: unknown;
}

export class EmbeddingService {

    private readonly adapters = new Map<string, OpenAIEmbeddingsAdapter>();

    public constructor(
        private readonly predictors: PredictorService,
        private readonly predictions: PredictionService
    ) { }

    public async create(params: EmbeddingCreateParams): Promise<CreateEmbeddingResponse> {
        const {
            model: tag,
            acceleration = "local_auto",
            input,
            dimensions,
            encoding_format,
            ...extra
        } = params;
        let adapter = this.adapters.get(tag);
        if (!adapter) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            adapter = OpenAIEmbeddingsAdapter.fromSignature(predictor.signature);
            if (!adapter)
                throw new TypeError(`${tag} has an incompatible signature for embeddings`);
            this.adapters.set(tag, adapter);
        }
        const inputs = await adapter.inputs({
            input,
            dimensions,
            extra: extra as Extra
        });
        const prediction = await this.predictions.create({
            tag,
            inputs,
            acceleration
        });
        return adapter.adapt(prediction, { encoding_format });
    }
}
