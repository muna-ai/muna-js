/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { Dtype, Parameter, Signature, TypedArray, Value } from "../../types"

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Additional JSON arguments, keyed by predictor parameter name. */
export type Extra = Record<string, JsonValue>;

const RESERVED = new Set([
    "model", "stream", "stream_format", "response_format",
    "devices", "device_ids", "acceleration"
]);
// The SDK's native and remote serializers do not support half-precision arrays.
const JSON_DTYPES = new Set<Dtype>([
    "null", "bool", "string", "list", "dict", "float32", "float64",
    "int8", "int16", "int32", "int64", "uint8", "uint16", "uint32", "uint64"
]);

/**
 * Discover unbound JSON parameters without bypassing protocol binding rules.
 */
export function extraParameters(
    signature: Signature,
    bindings: Record<string, Parameter | null>,
    reserved: string[]
): Record<string, Parameter> | null {
    const names = signature.inputs.map(p => p.name);
    if (new Set(names).size !== names.length)
        return null;
    const bound = new Set(Object.values(bindings).filter(p => p != null).map(p => p.name));
    const additional: Record<string, Parameter> = Object.create(null);
    for (const parameter of signature.inputs) {
        if (bound.has(parameter.name))
            continue;
        if (
            Object.prototype.hasOwnProperty.call(bindings, parameter.denotation) ||
            RESERVED.has(parameter.name) ||
            reserved.includes(parameter.name) ||
            !JSON_DTYPES.has(parameter.dtype)
        ) {
            if (!parameter.optional)
                return null;
            continue;
        }
        additional[parameter.name] = parameter;
    }
    return additional;
}

/**
 * Bind declared extras; omitted optional arguments keep the predictor's defaults.
 */
export function bindExtraInputs(
    inputs: Record<string, Value>,
    extra: Extra | null | undefined,
    parameters: Record<string, Parameter>
): Record<string, Value> {
    extra = extra ?? {};
    if (!isObject(extra))
        throw new TypeError("extra must be an object containing JSON values");
    assertJson(extra);
    const result = { ...inputs };
    for (const [name, value] of Object.entries(extra)) {
        if (Object.prototype.hasOwnProperty.call(inputs, name))
            throw new TypeError(`Extra argument \`${name}\` cannot override an adapted input`);
        if (RESERVED.has(name) || !Object.prototype.hasOwnProperty.call(parameters, name))
            throw new TypeError(`Unsupported predictor argument: ${name}`);
        // Data properties also preserve predictor arguments named __proto__.
        Object.defineProperty(result, name, {
            value: convert(parameters[name], value), enumerable: true, writable: true, configurable: true
        });
    }
    for (const [name, parameter] of Object.entries(parameters))
        if (!parameter.optional && !Object.prototype.hasOwnProperty.call(result, name))
            throw new TypeError(`Missing required predictor argument: ${name}`);
    return result;
}

function convert(parameter: Parameter, value: JsonValue): Value {
    const { name, dtype } = parameter;
    if (value === null) {
        if (dtype === "null" || parameter.optional)
            return null;
        throw new TypeError(`Predictor argument \`${name}\` cannot be null`);
    }
    let data: TypedArray | undefined;
    if (Object.prototype.hasOwnProperty.call(INTEGERS, dtype)) {
        const [min, max, array] = INTEGERS[dtype];
        // JSON numbers beyond this range have already lost integer precision.
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
            throw new TypeError(`Predictor argument \`${name}\` must be a safe ${dtype} integer without overflow`);
        data = array(value);
    } else if (dtype === "float32" || dtype === "float64") {
        if (typeof value !== "number" || !Number.isFinite(value) ||
            (dtype === "float32" && Math.abs(value) > FLOAT32_MAX))
            throw new TypeError(`Predictor argument \`${name}\` must be a finite ${dtype} number without overflow`);
        data = dtype === "float32" ? new Float32Array([value]) : new Float64Array([value]);
    } else if (!(
        (dtype === "bool" && typeof value === "boolean") ||
        (dtype === "string" && typeof value === "string") ||
        (dtype === "list" && Array.isArray(value)) ||
        (dtype === "dict" && isObject(value))
    )) {
        throw new TypeError(`Predictor argument \`${name}\` must have type ${dtype}`);
    }
    if (data) {
        if (parameter.min != null && (value as number) < parameter.min)
            throw new TypeError(`Predictor argument \`${name}\` must be at least ${parameter.min}`);
        if (parameter.max != null && (value as number) > parameter.max)
            throw new TypeError(`Predictor argument \`${name}\` must be at most ${parameter.max}`);
    }
    if (parameter.enumeration && !parameter.enumeration.some(member => member.value === value))
        throw new TypeError(`Predictor argument \`${name}\` must match a declared enumeration value`);
    // A rank-zero tensor preserves the signature's numeric width and signedness.
    return data ? { data, shape: [] } : structuredClone(value);
}

function isObject(value: unknown): value is Record<string, JsonValue> {
    return value !== null && typeof value === "object" &&
        (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function assertJson(value: unknown, parents = new Set<object>()): asserts value is JsonValue {
    if (value === null || typeof value === "string" || typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)))
        return;
    if ((Array.isArray(value) || isObject(value)) && !parents.has(value)) {
        parents.add(value);
        try {
            if (Reflect.ownKeys(value).some(key => typeof key !== "string"))
                throw new TypeError("extra must contain JSON values with string keys and finite numbers");
            for (const child of Array.isArray(value) ? value : Object.values(value))
                assertJson(child, parents);
            return;
        } finally { parents.delete(value); }
    }
    throw new TypeError("extra must contain JSON values with string keys and finite numbers");
}

const FLOAT32_MAX = 3.4028234663852886e38;
const INTEGERS: Record<string, [number, number, (value: number) => TypedArray]> = {
    int8: [-128, 127, value => new Int8Array([value])],
    int16: [-32768, 32767, value => new Int16Array([value])],
    int32: [-(2 ** 31), 2 ** 31 - 1, value => new Int32Array([value])],
    int64: [-(2 ** 63), 2 ** 63 - 1, value => new BigInt64Array([BigInt(value)])],
    uint8: [0, 255, value => new Uint8Array([value])],
    uint16: [0, 65535, value => new Uint16Array([value])],
    uint32: [0, 2 ** 32 - 1, value => new Uint32Array([value])],
    uint64: [0, 2 ** 64 - 1, value => new BigUint64Array([BigInt(value)])]
};
