/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { encode } from "base64-arraybuffer"
import { getFxnc } from "../../c"
import { isImage } from "../../types"
import type { Image, Parameter, Prediction, Signature, Value } from "../../types"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import type { ImageResponse } from "./types"
import { created, getParameter, INTEGER_DTYPES, result } from "./_utils"

export type ImageSize = "auto" | `${number}x${number}`;

export interface OpenAIImageOptions {
    format?: "png" | "jpeg" | "webp" | "raw";
    compression?: number;
}

export interface ImageGenerationInputs {
    prompt: string;
    n?: number;
    width?: number;
    height?: number;
    extra?: Extra | null;
}

export class OpenAIImageGenerationAdapter {

    public readonly kind = "openai.images.generate";

    private constructor(
        public readonly prompt: Parameter,
        public readonly output: number,
        public readonly width: Parameter | null,
        public readonly height: Parameter | null,
        public readonly count: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAIImageGenerationAdapter | null {
        signature = structuredClone(signature);
        // Explicit image prompt, including an optional prompt with a default.
        const [, prompt] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.images.prompt"
        });
        if (!prompt) return null;
        // Dimensions and count are optional predictor controls.
        const [, width] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.images.width"
        });
        const [, height] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.images.height"
        });
        const [, count] = getParameter(signature.inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.images.count"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "openai.images.prompt": prompt,
                "openai.images.width": width,
                "openai.images.height": height,
                "openai.images.count": count
            },
            [
                "prompt", "n", "width", "height", "size", "background",
                "output_format", "output_compression"
            ]
        );
        if (
            [width, height, count].some(p => p && !p.optional) ||
            !additionalParameters
        )
            return null;
        // Exactly one image-list output.
        const [output] = getParameter(signature.outputs, { dtype: "image_list" });
        if (output == null)
            return null;
        return new OpenAIImageGenerationAdapter(
            prompt,
            output,
            width,
            height,
            count,
            additionalParameters
        );
    }

    public inputs({
        prompt,
        n,
        width,
        height,
        extra
    }: ImageGenerationInputs): Record<string, Value> {
        if (typeof prompt !== "string")
            throw new TypeError("prompt is required");
        const inputs: Record<string, Value> = {
            [this.prompt.name]: prompt
        };
        if (this.count && n != null)
            inputs[this.count.name] = n;
        if (this.width && width != null)
            inputs[this.width.name] = width;
        if (this.height && height != null)
            inputs[this.height.name] = height;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
    }

    public adapt(prediction: Prediction, options: OpenAIImageOptions = {}): Promise<ImageResponse> {
        return imageResponse(prediction, this.output, options);
    }
}

export async function imageResponse(
    prediction: Prediction,
    output: number,
    options: OpenAIImageOptions
): Promise<ImageResponse> {
    const images = result(prediction, output);
    if (!Array.isArray(images) || !images.length || !images.every(isImage))
        throw new TypeError("Image predictor must return a nonempty image list");
    const data = await Promise.all((images as Image[]).map(async image => {
        const format = options.format ?? "png";
        if (format === "raw")
            return { image };
        if (!["png", "jpeg", "webp"].includes(format))
            throw new TypeError("Unsupported image format");
        if (options.compression != null && (!Number.isInteger(options.compression) || options.compression < 0 || options.compression > 100))
            throw new TypeError("Image compression must be between 0 and 100");
        const { FXNValue } = await getFxnc();
        const value = FXNValue.createImage(image, 0);
        try {
            const mime = `image/${format}${options.compression == null ? "" : `;quality=${options.compression}`}`;
            return { b64_json: encode(value.serialize(mime)) };
        } finally {
            value.dispose();
        }
    }));
    return { created: created(prediction), data };
}

export function parseImageSize(size?: ImageSize): [number | undefined, number | undefined] {
    if (!size || size === "auto")
        return [undefined, undefined];
    if (!/^[1-9]\d*x[1-9]\d*$/.test(size))
        throw new TypeError("Invalid image size");
    const [width, height] = size.split("x").map(Number);
    return [width, height];
}
