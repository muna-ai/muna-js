/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { Parameter, Prediction, Signature, Value } from "../../types"
import { predictionErrorToError } from "../errors"

export { getParameter, FLOAT_DTYPES, INTEGER_DTYPES } from "../annotations"

/**
 * Reject duplicate names and required parameters the adapter cannot supply.
 */
export function validateInputs(signature: Signature, parameters: (Parameter | null)[]): boolean {
    const names = signature.inputs.map(p => p.name);
    const supported = new Set(parameters.filter(p => p != null).map(p => p.name));
    return new Set(names).size === names.length &&
        signature.inputs.every(p => p.optional || supported.has(p.name));
}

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
