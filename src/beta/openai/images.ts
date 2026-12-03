/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import { OpenAIDepthAdapter } from "../adapters/depth"
import { OpenAIImageEditAdapter, type ImageInput } from "../adapters/edits"
import { OpenAIImageGenerationAdapter, parseImageSize, type ImageSize } from "../adapters/images"
import { OpenAIModel3DAdapter } from "../adapters/model3d"
import type { ImageResponse } from "../adapters/types"

export type { ImageSize } from "../adapters/images"

export interface ImageCreateParams {
    model: string;
    prompt: string;
    background?: "auto" | "transparent" | "opaque";
    n?: number;
    output_format?: "png" | "jpeg" | "webp" | "raw";
    output_compression?: number;
    size?: ImageSize;
    acceleration?: Acceleration;
}

export interface ImageEditParams extends Omit<ImageCreateParams, "prompt" | "output_format"> {
    image: ImageInput[];
    prompt?: string;
    output_format?: "png" | "jpeg" | "webp" | "raw" | "npy" | "npz" | "ply";
}

export class ImageService {

    private readonly generation = new Map<string, OpenAIImageGenerationAdapter>();
    private readonly editing = new Map<string, {
        images: OpenAIImageEditAdapter | null;
        depth: OpenAIDepthAdapter | null;
        model3d: OpenAIModel3DAdapter | null;
    }>();

    public constructor(
        private readonly predictors: PredictorService,
        private readonly predictions: PredictionService
    ) { }

    public async generate(params: ImageCreateParams): Promise<ImageResponse> {
        const { model: tag, acceleration = "local_auto" } = params;
        let adapter = this.generation.get(tag);
        if (!adapter) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            adapter = OpenAIImageGenerationAdapter.fromSignature(predictor.signature);
            if (!adapter)
                throw new TypeError(`${tag} has an incompatible signature for image generation`);
            this.generation.set(tag, adapter);
        }
        const [width, height] = parseImageSize(params.size);
        const inputs = adapter.inputs({ ...params, width, height });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        return adapter.adapt(prediction, {
            format: params.output_format,
            compression: params.output_compression
        });
    }

    public async edit(params: ImageEditParams): Promise<ImageResponse> {
        const { model: tag, acceleration = "local_auto" } = params;
        let adapters = this.editing.get(tag);
        if (!adapters) {
            const predictor = await this.predictors.retrieve({ tag });
            if (!predictor)
                throw new Error(`Predictor ${tag} could not be found`);
            const images = OpenAIImageEditAdapter.fromSignature(predictor.signature);
            const depth = OpenAIDepthAdapter.fromSignature(predictor.signature);
            const model3d = OpenAIModel3DAdapter.fromSignature(predictor.signature);
            if (!images && !depth && !model3d)
                throw new TypeError(`${tag} has an incompatible signature for image editing`);
            adapters = { images, depth, model3d };
            this.editing.set(tag, adapters);
        }
        const format = params.output_format ?? (adapters.images ? "png" : adapters.depth ? "npz" : "ply");
        const adapter = format === "npy" || format === "npz" ? adapters.depth
            : format === "ply" ? adapters.model3d : adapters.images;
        if (!adapter)
            throw new TypeError(`Predictor is incompatible with output_format=${format}`);
        const [width, height] = parseImageSize(params.size);
        const inputs = await adapter.inputs({ ...params, images: params.image, width, height });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        if (adapter.kind === "openai.images.edit.depth")
            return adapter.adapt(prediction, { format: format as "npy" | "npz" });
        if (adapter.kind === "openai.images.edit.model3d")
            return adapter.adapt(prediction, { format: "ply" });
        return adapter.adapt(prediction, {
            format: format as ImageCreateParams["output_format"],
            compression: params.output_compression
        });
    }
}
