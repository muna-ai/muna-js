/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { MunaClient } from "../client"
import type { Prediction } from "../types"
import type { CreatePredictionInput, DeletePredictionInput } from "./predictions"

export { createNodePredictionCacheStorage as createPredictionCacheStorage } from "./prediction-cache-node"

export interface LocalPredictionLike {
    create(input: CreatePredictionInput): Promise<Prediction>;
    stream(input: CreatePredictionInput): AsyncGenerator<Prediction>;
    delete(input: DeletePredictionInput): Promise<boolean>;
}

/**
 * Node runs native predictions directly, without a browser worker.
 */
export function createLocalPredictionWorker(client: MunaClient): LocalPredictionLike | null {
    return null;
}
