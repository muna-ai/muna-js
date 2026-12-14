/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { decode, encode } from "base64-arraybuffer"
import { getFxnc, type FXNC } from "../c"
import type { MunaClient } from "../client"
import { BoolArray, isImage, isTensor, isTypedArray } from "../types"
import type {
    Acceleration, Dtype, Image, Prediction, RemotePrediction,
    RemotePredictionEvent, RemoteValue, Tensor, TypedArray, Value
} from "../types"
import { hfFileUrl, loadHfManifest, parseHfTag, type HfTag } from "./hf"
import {
    createLocalPredictionWorker,
    createPredictionCacheStorage,
    type LocalPredictionLike
} from "./local-platform"
import {
    createPredictionCacheKey,
    parseJwtPayload,
    PredictionCache,
    type PredictionCacheKey,
    type PredictionCacheStorage,
    type PredictionResolution
} from "./prediction-cache"

export interface CreatePredictionInput {
    /**
     * Predictor tag.
     */
    tag: string;
    /**
     * Input values.
     */
    inputs?: Record<string, Value>;
    /**
     * Prediction acceleration.
     */
    acceleration?: Acceleration;
    /**
     * Target triple.
     * Specify this to override the current target.
     */
    target?: string;
    /**
     * GPU compute architecture (e.g. `sm_100`, `gfx942`, `metal4`).
     * Specify this to override the current compute architecture.
     */
    computeArchitecture?: string;
    /**
     * Configuration identifier.
     * Specify this to override the current client configuration identifier.
     */
    configurationId?: string;
}

export interface DeletePredictionInput {
    /**
     * Predictor tag.
     */
    tag: string;
}

interface PredictorCacheEntry {
    tag: string;
    predictor: FXNPredictor;
    refreshAt: number | null;
}

interface PreloadEntry {
    tag: string;
    acceleration: Acceleration;
    metadata: string;
}

/**
 * Make local and remote predictions.
 */
export class PredictionService {

    private readonly client: MunaClient;
    private readonly cache: Map<string, PredictorCacheEntry>;
    private readonly locks: Map<string, Promise<void>>;
    private readonly predictionCache: PredictionCache;
    private worker: LocalPredictionLike | null | undefined;
    private readonly loadFxnc: typeof getFxnc;

    public constructor(
        client: MunaClient,
        cacheStorage?: PredictionCacheStorage,
        loadFxnc: typeof getFxnc = getFxnc
    ) {
        this.client = client;
        this.cache = new Map<string, PredictorCacheEntry>();
        this.locks = new Map<string, Promise<void>>();
        this.predictionCache = new PredictionCache(cacheStorage ?? createPredictionCacheStorage());
        // An explicit storage instance is also used by the worker itself.
        // Otherwise defer worker creation until the first local request.
        this.worker = cacheStorage ? null : undefined;
        this.loadFxnc = loadFxnc;
    }

    /**
     * Create a prediction.
     * When `inputs` is empty, the predictor resources are downloaded without
     * loading the predictor or running a prediction.
     * @param input Prediction input.
     * @returns Prediction.
     */
    public async create(input: CreatePredictionInput): Promise<Prediction> {
        const { inputs, acceleration = "local_auto" } = input;
        // Missing inputs resolve metadata; empty inputs only stage resources.
        // Both stay local even when remote acceleration was requested.
        if (!inputs || Object.keys(inputs).length === 0 || acceleration.startsWith("local_")) {
            const worker = this.getLocalWorker();
            return worker ? worker.create(input) : this.createLocalPrediction(input);
        }
        return this.createRemotePrediction(input);
    }

    /**
     * Create a streaming prediction.
     * @param input Prediction input.
     * @returns Prediction stream.
     */
    public async * stream(input: CreatePredictionInput): AsyncGenerator<Prediction> {
        const { acceleration = "local_auto" } = input;
        if (acceleration.startsWith("local_")) {
            const worker = this.getLocalWorker();
            yield* worker ? worker.stream(input) : this.streamLocalPrediction(input);
        } else
            yield* this.streamRemotePrediction(input);
    }

    /**
     * Delete a predictor that is loaded in memory.
     * @param input Input arguments.
     * @returns Whether the predictor was successfully deleted from memory.
     */
    public async delete(input: DeletePredictionInput): Promise<boolean> {
        if (this.worker)
            return this.worker.delete(input);
        const { tag } = input;
        let deleted = false;
        for (const [key, entry] of this.cache)
            if (entry.tag === tag) {
                this.cache.delete(key);
                entry.predictor.dispose();
                deleted = true;
            }
        return deleted;
    }

    /**
     * Start the browser worker only when a local request needs it.
     * Node and worker-internal services keep running predictions in process.
     */
    private getLocalWorker(): LocalPredictionLike | null {
        if (this.worker === undefined)
            this.worker = createLocalPredictionWorker(this.client);
        return this.worker;
    }

    /**
     * Run a prediction with an in-process native predictor.
     */
    private async createLocalPrediction(input: CreatePredictionInput): Promise<Prediction> {
        const { tag, inputs } = input;
        if (!inputs)
            return this.createRawPrediction(input);
        if (Object.keys(inputs).length === 0)
            return this.createDownloadPrediction(input);
        const predictor = await this.getPredictor(input);
        let inputMap: FXNValueMap;
        let prediction: FXNPrediction;
        try {
            inputMap = await toValueMap(inputs);
            prediction = predictor.createPrediction(inputMap);
            return toPrediction(tag, prediction);
        } finally {
            prediction?.dispose();
            inputMap?.dispose();
        }
    }

    /**
     * Read native prediction frames until the predictor finishes.
     */
    private async * streamLocalPrediction(input: CreatePredictionInput): AsyncGenerator<Prediction> {
        const { tag, inputs } = input;
        assert(!!inputs, `Failed to stream ${tag} prediction because prediction inputs were not provided`);
        const predictor = await this.getPredictor(input);
        let inputMap: FXNValueMap;
        let stream: FXNPredictionStream;
        try {
            inputMap = await toValueMap(inputs);
            stream = predictor.streamPrediction(inputMap);
            while (true) {
                const prediction = stream.readNext();
                if (!prediction)
                    break;
                yield toPrediction(tag, prediction);
                prediction.dispose();
            }
        } finally {
            stream?.dispose();
            inputMap?.dispose();
        }
    }

    /**
     * Serialize inputs and send them to the configured inference endpoint.
     */
    private async createRemotePrediction(input: CreatePredictionInput): Promise<Prediction> {
        const { tag, inputs, acceleration = "remote_auto" } = input;
        const inputMap = Object.fromEntries(await Promise.all(Object
            .entries(inputs)
            .map(async ([name, object]) => [
                name,
                await createRemoteValue(object)
            ] satisfies [string, RemoteValue])
        ));
        const fxnc = await this.loadFxnc();
        const target = fxnc?.FXNConfiguration.getTarget() ?? "node";
        const prediction = await this.client.request<RemotePrediction>({
            path: "/predictions",
            baseUrl: this.client.inferenceUrl,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: { tag, inputs: inputMap, acceleration, target }
        });
        return parseRemotePrediction(prediction);
    }

    /**
     * Decode prediction events from a remote inference stream.
     */
    private async * streamRemotePrediction(input: CreatePredictionInput): AsyncGenerator<Prediction> {
        const { tag, inputs, acceleration = "remote_auto" } = input;
        const inputMap = Object.fromEntries(await Promise.all(Object
            .entries(inputs)
            .map(async ([name, object]) => [
                name,
                await createRemoteValue(object)
            ] satisfies [string, RemoteValue])
        ));
        const fxnc = await this.loadFxnc();
        const target = fxnc?.FXNConfiguration.getTarget() ?? "node";
        const stream = this.client.stream<RemotePredictionEvent>({
            path: "/predictions",
            baseUrl: this.client.inferenceUrl,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: { tag, inputs: inputMap, acceleration, target, stream: true }
        });
        for await (const event of stream)
            yield await parseRemotePrediction(event.data);
    }

    private async createRawPrediction(input: CreatePredictionInput): Promise<Prediction> {
        const fxnc = await this.loadFxnc();
        return this.requestRawPrediction(this.resolveCacheInput(input, fxnc));
    }

    private async requestRawPrediction(
        { tag, target, computeArchitecture, configurationId }: PredictionCacheKey,
        predictionId?: string
    ): Promise<Prediction> {
        return this.client.request<Prediction>({
            path: "/predictions",
            method: "POST",
            body: { tag, target, computeArchitecture, configurationId, predictionId }
        });
    }

    private async createDownloadPrediction(input: CreatePredictionInput): Promise<Prediction> {
        const { tag } = input;
        const fxnc = await this.loadFxnc();
        assert(fxnc, `Failed to download ${tag} because Muna implementation has not been loaded`);
        const hfTag = parseHfTag(tag);
        const prediction = hfTag ?
            await createHfPrediction(hfTag) :
            (await this.resolvePrediction(this.resolveCacheInput(input, fxnc))).prediction;
        // Adding a resource to a configuration downloads it into the native
        // resource cache, which is what the predictor loads from later.
        let configuration: FXNConfiguration;
        try {
            configuration = fxnc.FXNConfiguration.create();
            for (const resource of prediction.resources ?? [])
                await configuration.addResource(resource);
        } finally {
            configuration?.dispose();
        }
        return prediction;
    }

    private async getPredictor(input: CreatePredictionInput): Promise<FXNPredictor> {
        const { tag } = input;
        const fxnc = await this.loadFxnc();
        assert(fxnc, `Failed to create ${tag} prediction because Muna implementation has not been loaded`);
        const cacheInput = this.resolveCacheInput(input, fxnc);
        const cacheKey = createPredictionCacheKey(cacheInput);
        const loaded = this.cache.get(cacheKey);
        if (loaded) {
            await this.refreshLoadedPrediction(cacheInput, loaded);
            return loaded.predictor;
        }
        return this.withLock(cacheKey, async () => {
            const loaded = this.cache.get(cacheKey);
            if (loaded)
                return loaded.predictor;
            const hfTag = parseHfTag(tag);
            let resolution: PredictionResolution = hfTag ?
                { prediction: await createHfPrediction(hfTag), source: "network", refreshAt: null } :
                await this.resolvePrediction(cacheInput);
            let predictor: FXNPredictor;
            try {
                predictor = await this.createPredictor(input, resolution.prediction, fxnc);
            } catch (error) {
                if (hfTag)
                    throw error;
                // The native API does not expose enough detail to distinguish a
                // bad cached token or resource from other creation failures, so
                // evict the entry and perform one unpinned refetch.
                await this.predictionCache.invalidate(cacheInput);
                resolution = await this.resolvePrediction(cacheInput, true);
                predictor = await this.createPredictor(input, resolution.prediction, fxnc);
            }
            this.cache.set(cacheKey, { tag, predictor, refreshAt: resolution.refreshAt });
            return predictor;
        });
    }

    private async createPredictor(
        input: CreatePredictionInput,
        prediction: Prediction,
        fxnc: FXNC
    ): Promise<FXNPredictor> {
        const { tag, acceleration } = input;
        const { FXNConfiguration, FXNPredictor } = fxnc;
        const token = prediction.configuration;
        let configuration: FXNConfiguration;
        try {
            configuration = FXNConfiguration.create();
            configuration.tag = prediction.tag ?? tag;
            if (token)
                configuration.token = token;
            configuration.acceleration = toAcceleration(acceleration);
            for (const resource of prediction.resources ?? [])
                await configuration.addResource(resource);
            for (const entry of parsePreloadClaim(token)) {
                assert(
                    typeof configuration.setMetadata === "function",
                    `Failed to create ${tag} prediction because it requires preloading ${entry.tag}, which the current Muna implementation does not support`
                );
                const preload = await this.create({
                    tag: entry.tag,
                    inputs: { _: null },
                    acceleration: entry.acceleration
                });
                configuration.setMetadata(entry.metadata, getPreloadOutput(preload, entry.tag));
            }
            return FXNPredictor.create(configuration);
        } finally {
            configuration?.dispose();
        }
    }

    private async resolvePrediction(
        cacheInput: PredictionCacheKey,
        force: boolean = false
    ): Promise<PredictionResolution> {
        return this.predictionCache.get(
            cacheInput,
            predictionId => this.requestRawPrediction(cacheInput, predictionId),
            { force }
        );
    }

    private async refreshLoadedPrediction(
        cacheInput: PredictionCacheKey,
        loaded: PredictorCacheEntry
    ): Promise<void> {
        if (!isRefreshDue(loaded.refreshAt))
            return;
        await this.withLock(createPredictionCacheKey(cacheInput), async () => {
            if (!isRefreshDue(loaded.refreshAt))
                return;
            loaded.refreshAt = await this.predictionCache.refresh(
                cacheInput,
                predictionId => this.requestRawPrediction(cacheInput, predictionId)
            );
        });
    }

    private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const previous = this.locks.get(key) ?? Promise.resolve();
        let release: () => void;
        const current = new Promise<void>(resolve => release = resolve);
        const tail = previous.then(() => current);
        this.locks.set(key, tail);
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (this.locks.get(key) === tail)
                this.locks.delete(key);
        }
    }

    private resolveCacheInput(
        input: CreatePredictionInput,
        fxnc: FXNC | null | undefined
    ): PredictionCacheKey {
        return {
            tag: input.tag,
            target: input.target ?? fxnc?.FXNConfiguration.getTarget() ?? "node",
            computeArchitecture: input.computeArchitecture ?? fxnc?.FXNConfiguration.getComputeArchitecture(),
            configurationId: input.configurationId ?? fxnc?.FXNConfiguration.getUniqueId()
        };
    }
}

/**
 * Create a raw prediction for a Hugging Face predictor.
 * Community predictors have no configuration token, and the native resource
 * cache downloads their resources from the repository itself.
 */
async function createHfPrediction(hfTag: HfTag): Promise<Prediction> {
    const { signature, ...prediction } = await loadHfManifest(hfTag);
    const resources = prediction.resources?.map(resource => {
        const filename = resource.url.split("/").pop();
        return { ...resource, url: hfFileUrl(hfTag, filename) };
    });
    return { ...prediction, configuration: undefined, resources };
}

function isRefreshDue(refreshAt: number | null): boolean {
    return refreshAt != null && Date.now() >= refreshAt;
}

export function parsePreloadClaim(token: string | null | undefined): PreloadEntry[] {
    if (!token)
        return [];
    const preload = parseJwtPayload(token)?.preload;
    if (!Array.isArray(preload))
        return [];
    const entries = preload.filter((entry): entry is PreloadEntry =>
        typeof entry?.tag === "string" &&
        typeof entry?.acceleration === "string" &&
        typeof entry?.metadata === "string"
    );
    // A malformed entry invalidates the whole claim, matching serde in muna-rs.
    if (entries.length !== preload.length)
        return [];
    return entries.map(({ tag, acceleration, metadata }) => ({ tag, acceleration, metadata }));
}

export function getPreloadOutput(prediction: Prediction, tag: string): string {
    if (prediction.error)
        throw new Error(`Failed to preload ${tag}: ${prediction.error}`);
    const result = prediction.results?.[0];
    if (result === undefined)
        throw new Error(`Failed to preload ${tag} because it returned no results`);
    if (typeof result !== "string")
        throw new Error(`Failed to preload ${tag} because its first result is not a string`);
    return result;
}

async function toValueMap(inputs: Record<string, Value>): Promise<FXNValueMap> {
    const { FXNValueMap } = await getFxnc();
    const map = FXNValueMap.create();
    for (const [key, value] of Object.entries(inputs))
        map.set(key, await toValue(value));
    return map;
}

async function toValue(value: Value): Promise<FXNValue> {
    const { FXNValue } = await getFxnc();
    if (value == null)
        return FXNValue.createNull();
    if (isTensor(value))
        return FXNValue.createArray(value.data, value.shape, 0);
    if (ArrayBuffer.isView(value))
        return FXNValue.createArray(
            value as any,
            [value.byteLength / (value.constructor as unknown as TypedArray).BYTES_PER_ELEMENT],
            0
        );
    if (value instanceof ArrayBuffer)
        return FXNValue.createBinary(value, 0);
    if (typeof(value) === "string")
        return FXNValue.createString(value);
    if (typeof(value) === "number")
        return FXNValue.createArray(
            Number.isInteger(value) ? new Int32Array([value]) : new Float32Array([value]),
            null,
            1
        );
    if (typeof(value) === "bigint")
        return FXNValue.createArray(new BigInt64Array([value]), null, 1);
    if (typeof(value) === "boolean")
        return FXNValue.createArray(new BoolArray([value]), null, 1);
    if (isImage(value))
        return FXNValue.createImage(value, 0);
    if (Array.isArray(value) && value.length > 0 && value.every(isTensor))
        return FXNValue.createArrayList(value as Tensor[], 0);
    if (Array.isArray(value) && value.length > 0 && value.every(isImage))
        return FXNValue.createImageList(value as Image[], 0);
    if (Array.isArray(value))
        return FXNValue.createList(value);
    if (typeof(value) === "object")
        return FXNValue.createDict(value);
    throw new Error(`Failed to create prediction input value for unsupported type: ${typeof(value)}`);
}

function toPrediction(tag: string, prediction: FXNPrediction): Prediction {
    const { id, results: outputMap, latency, error, logs } = prediction;
    const results = outputMap ? Array.from(
        { length: outputMap.size },
        (_, idx) => outputMap.get(outputMap.key(idx)).toObject()
    ) : null;
    const created = new Date().toISOString() as unknown as Date;
    return { id, tag, created, results, latency, error, logs };
}

function toAcceleration(acceleration: Acceleration | Acceleration[] | undefined): number {
    acceleration = acceleration ?? [];
    const accelerations = Array.isArray(acceleration) ? acceleration : [acceleration];
    const constant = accelerations
        .map(a => toAccelerationConstant(a))
        .reduce((p, c) => p | c, 0);
    return constant;
}

function toAccelerationConstant(acceleration: Acceleration): number {
    switch (acceleration) {
        case "local_auto":  return 0;
        case "local_cpu":   return 1;
        case "local_gpu":   return 2;
        case "local_npu":   return 4;
        default:            return 0;
    }
}

function assert(condition: any, message: string) {
    if (!condition)
        throw new Error(message ?? "An unknown error occurred");
}

/**
 * Encode input values for the remote prediction API.
 */
async function createRemoteValue(object: Value): Promise<RemoteValue> {
    const { FXNValue } = await getFxnc();
    if (object === null)
        return { data: null, dtype: "null" };
    if (typeof(object) === "number") {
        const type: Dtype = Number.isInteger(object) ? "int32" : "float32";
        const data = type === "int32" ? new Int32Array([ object ]) : new Float32Array([ object ]);
        const tensor: Tensor = { data, shape: [] };
        return await createRemoteValue(tensor);
    }
    if (typeof(object) === "boolean") {
        const data = new BoolArray([ object ]);
        const tensor: Tensor = { data, shape: [] };
        return await createRemoteValue(tensor);
    }
    if (isTypedArray(object)) {
        const tensor: Tensor = { data: object, shape: [object.length] };
        return await createRemoteValue(tensor);
    }
    if (isTensor(object)) {
        const value = FXNValue.createArray(object.data, object.shape, 0);
        const buffer = value.serialize();
        value.dispose();
        const data = await uploadValueData({ buffer });
        const dtype = getTypedArrayDtype(object.data);
        return { data, dtype };
    }
    if (typeof(object) === "string") {
        const buffer = new TextEncoder().encode(object).buffer;
        const data = await uploadValueData({ buffer, mime: "text/plain" });
        return { data, dtype: "string" };
    }
    if (Array.isArray(object) && object.length > 0 && object.every(isTensor)) {
        const value = FXNValue.createArrayList(object as Tensor[], 0);
        const buffer = value.serialize();
        value.dispose();
        const data = await uploadValueData({ buffer, mime: "application/x-npz" });
        return { data, dtype: "array_list" };
    }
    if (Array.isArray(object) && object.length > 0 && object.every(isImage)) {
        const value = FXNValue.createImageList(object, 0);
        const buffer = value.serialize();
        value.dispose();
        const data = await uploadValueData({ buffer, mime: "image/avif" });
        return { data, dtype: "image_list" };
    }
    if (Array.isArray(object)) {
        const listStr = JSON.stringify(object);
        const buffer = new TextEncoder().encode(listStr).buffer;
        const data = await uploadValueData({ buffer, mime: "application/json" });
        return { data, dtype: "list" };
    }
    if (isImage(object)) {
        const value = FXNValue.createImage(object, 0);
        const buffer = value.serialize();
        value.dispose();
        const data = await uploadValueData({ buffer, mime: "image/png" });
        return { data, dtype: "image" };
    }
    if (object instanceof ArrayBuffer) {
        const data = await uploadValueData({ buffer: object });
        return { data, dtype: "binary" };
    }
    if (typeof(object) === "object") {
        const dictStr = JSON.stringify(object);
        const buffer = new TextEncoder().encode(dictStr).buffer;
        const data = await uploadValueData({ buffer, mime: "application/json" });
        return { data, dtype: "dict" };
    }
    throw new Error(`Failed to serialize value '${object}' of type \`${typeof(object)}\` because it is not supported`);
}

async function parseRemoteValue({ data: url, dtype }: RemoteValue): Promise<Value> {
    const { FXNValue } = await getFxnc();
    if (dtype === "null")
        return null;
    const buffer = await downloadValueData(url);
    if (dtype === "bfloat16")
        throw new Error("Failed to deserialize value because JavaScript does not support bfloat16");
    if (dtype === "float16")
        throw new Error("Failed to deserialize value because JavaScript does not support half-precision floating point numbers");
    if (TENSOR_DTYPES.includes(dtype)) {
        const value = FXNValue.createFromBuffer(buffer, "application/vnd.muna.tensor");
        const object = value.toObject();
        value.dispose();
        return object;
    }
    if (dtype === "string")
        return new TextDecoder().decode(buffer);
    if (dtype === "list" || dtype === "dict") {
        const json = new TextDecoder().decode(buffer);
        return JSON.parse(json);
    }
    if (dtype === "image") {
        const value = FXNValue.createFromBuffer(buffer, "image/png");
        const object = value.toObject();
        value.dispose();
        return object;
    }
    if (dtype === "array_list") {
        const value = FXNValue.createFromBuffer(buffer, "application/x-npz");
        const object = value.toObject();
        value.dispose();
        return object;
    }
    if (dtype === "image_list") {
        const value = FXNValue.createFromBuffer(buffer, "image/avif");
        const object = value.toObject();
        value.dispose();
        return object;
    }
    if (dtype === "binary")
        return buffer;
    throw new Error(`Failed to deserialize value with type \`${dtype}\` because it is not supported`);
}

async function parseRemotePrediction(prediction: RemotePrediction): Promise<Prediction> {
    const results = (
        prediction.results &&
        await Promise.all(prediction.results.map(parseRemoteValue))
    );
    return { ...prediction, results };
}

async function uploadValueData({
    buffer,
    mime = "application/octet-stream"
}: { buffer: ArrayBuffer, mime?: string }): Promise<string> {
    return `data:${mime};base64,${encode(buffer)}`;
}

async function downloadValueData(url: string): Promise<ArrayBuffer> {
    if (url.startsWith("data:"))
        return decode(url.split(",")[1]);
    const response = await fetch(url);
    const buffer = await response.arrayBuffer();
    return buffer;
}

function getTypedArrayDtype(data: TypedArray): Dtype {
    if (data instanceof BoolArray)          return "bool"; // This MUST be first
    if (data instanceof Float32Array)       return "float32";
    if (data instanceof Float64Array)       return "float64";
    if (data instanceof Int8Array)          return "int8";
    if (data instanceof Int16Array)         return "int16";
    if (data instanceof Int32Array)         return "int32";
    if (data instanceof BigInt64Array)      return "int64";
    if (data instanceof Uint8Array)         return "uint8";
    if (data instanceof Uint8ClampedArray)  return "uint8";
    if (data instanceof Uint16Array)        return "uint16";
    if (data instanceof Uint32Array)        return "uint32";
    if (data instanceof BigUint64Array)     return "uint64";
    throw new Error(`Array is not TypedArray: ${data}`);
}

const TENSOR_DTYPES: Dtype[] = [
    "bfloat16", "float16", "float32", "float64",
    "int8", "int16", "int32", "int64",
    "uint8", "uint16", "uint32", "uint64",
    "complex64", "complex128", "bool"
] as const;
