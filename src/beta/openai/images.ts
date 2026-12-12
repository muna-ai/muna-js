/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import type { PredictionService, PredictorService } from "../../services"
import type { Acceleration } from "../../types"
import { OpenAIDepthAdapter } from "../adapters/depth"
import { OpenAIImageEditAdapter, type ImageInput } from "../adapters/edits"
import type { Extra } from "../adapters/extra"
import {
    OpenAIImageGenerationAdapter, parseImageSize,
    type ImageGenerationInputs, type ImageSize
} from "../adapters/images"
import { OpenAIModel3DAdapter } from "../adapters/model3d"
import type { ImageResponse } from "../adapters/types"

export type { ImageSize } from "../adapters/images"

interface ImageCreateParamsBase extends Omit<ImageGenerationInputs, "width" | "height" | "extra"> {
    model: string;
    background?: "auto" | "transparent" | "opaque";
    output_format?: "png" | "jpeg" | "webp" | "raw";
    output_compression?: number;
    size?: ImageSize;
    acceleration?: Acceleration;
}

export interface ImageCreateParams extends ImageCreateParamsBase {
    [name: string]: unknown;
}

export interface ImageEditParams extends Omit<ImageCreateParamsBase, "prompt" | "output_format"> {
    image: ImageInput[];
    prompt?: string;
    output_format?: "png" | "jpeg" | "webp" | "raw" | "npy" | "npz" | "ply";
    [name: string]: unknown;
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
        const {
            model: tag,
            acceleration = "local_auto",
            prompt,
            n,
            background: _background,
            size,
            output_format,
            output_compression,
            ...extra
        } = params;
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
        const [width, height] = parseImageSize(size);
        const inputs = adapter.inputs({ prompt, n, width, height, extra: extra as Extra });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        return adapter.adapt(prediction, {
            format: output_format,
            compression: output_compression
        });
    }

    public async edit(params: ImageEditParams): Promise<ImageResponse> {
        const {
            model: tag,
            acceleration = "local_auto",
            image,
            prompt,
            n,
            background: _background,
            size,
            output_format,
            output_compression,
            ...extra
        } = params;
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
        const format = output_format ?? (adapters.images ? "png" : adapters.depth ? "npz" : "ply");
        const adapter = format === "npy" || format === "npz" ? adapters.depth
            : format === "ply" ? adapters.model3d : adapters.images;
        if (!adapter)
            throw new TypeError(`Predictor is incompatible with output_format=${format}`);
        const [width, height] = parseImageSize(size);
        const inputs = await adapter.inputs({ images: image, prompt, n, width, height, extra: extra as Extra });
        const prediction = await this.predictions.create({ tag, inputs, acceleration });
        if (adapter.kind === "openai.images.edit.depth")
            return adapter.adapt(prediction, { format: format as "npy" | "npz" });
        if (adapter.kind === "openai.images.edit.model3d")
            return adapter.adapt(prediction, { format: "ply" });
        return adapter.adapt(prediction, {
            format: format as ImageCreateParams["output_format"],
            compression: output_compression
        });
    }
}
