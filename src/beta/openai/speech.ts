/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import type { Extra } from "../adapters/extra"
import { OpenAISpeechAdapter, type OpenAISpeechOptions, type SpeechInputs } from "../adapters/speech"

export type { SpeechResponseFormat, SpeechStreamFormat } from "../adapters/speech"

export interface SpeechCreateParams extends Omit<SpeechInputs, "extra">, OpenAISpeechOptions {
    model: string;
    acceleration?: Acceleration;
    [name: string]: unknown;
}

export class SpeechService {

    private readonly adapters = new Map<string, OpenAISpeechAdapter>();

    public constructor(
        private readonly predictors: PredictorService,
        private readonly predictions: PredictionService
    ) { }

    public async create(params: SpeechCreateParams): Promise<Response> {
        const {
            model: tag,
            acceleration = "local_auto",
            input,
            voice,
            speed,
            instructions,
            response_format,
            stream_format,
            ...extra
        } = params;
        let adapter = this.adapters.get(tag);
        if (!adapter) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            adapter = OpenAISpeechAdapter.fromSignature(predictor.signature);
            if (!adapter)
                throw new TypeError(`${tag} has an incompatible signature for speech generation`);
            this.adapters.set(tag, adapter);
        }
        const inputs = adapter.inputs({
            input,
            voice,
            speed,
            instructions,
            extra: extra as Extra
        });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        return adapter.adapt(prediction, { response_format, stream_format });
    }
}
