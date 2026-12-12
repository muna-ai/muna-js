/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { Extra } from "../adapters/extra"
import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import { OpenAITranscriptionsAdapter, type TranscriptionInputs } from "../adapters/transcriptions"
import type { Transcription } from "../adapters/types"

export interface TranscriptionCreateParams extends Omit<TranscriptionInputs, "extra"> {
    model: string;
    acceleration?: Acceleration;
    [name: string]: unknown;
}

export class TranscriptionService {

    private readonly adapters = new Map<string, OpenAITranscriptionsAdapter>();

    public constructor(
        private readonly predictors: PredictorService,
        private readonly predictions: PredictionService
    ) { }

    public async create(params: TranscriptionCreateParams): Promise<Transcription> {
        const {
            model: tag,
            acceleration = "local_auto",
            file,
            language,
            prompt,
            temperature,
            ...extra
        } = params;
        let adapter = this.adapters.get(tag);
        if (!adapter) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            adapter = OpenAITranscriptionsAdapter.fromSignature(predictor.signature);
            if (!adapter)
                throw new TypeError(`${tag} has an incompatible signature for audio transcription`);
            this.adapters.set(tag, adapter);
        }
        const inputs = await adapter.inputs({
            file,
            language,
            prompt,
            temperature,
            extra: extra as Extra
        });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        return adapter.adapt(prediction, {
            duration: adapter.duration(inputs)
        });
    }
}
