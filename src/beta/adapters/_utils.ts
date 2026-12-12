/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { Prediction, Value } from "../../types"
import { predictionErrorToError } from "../errors"

export { getParameter, FLOAT_DTYPES, INTEGER_DTYPES } from "../annotations"

/**
 * Read an output without hiding predictor failures or missing results.
 */
export function result(prediction: Prediction, index: number): Value {
    if (prediction.error)
        throw predictionErrorToError(prediction.error);
    if (!prediction.results || index >= prediction.results.length)
        throw new TypeError("Prediction did not return the adapter's output");
    return prediction.results[index];
}

export function created(prediction: Prediction): number {
    return Math.floor(new Date(prediction.created).getTime() / 1000);
}
