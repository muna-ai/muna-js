/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { decode } from "base64-arraybuffer"
import { getFxnc } from "../../c"
import { isImage } from "../../types"
import type { Image, Parameter, Prediction, Signature, Value } from "../../types"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import { imageResponse, type OpenAIImageOptions } from "./images"
import type { ImageResponse } from "./types"
import { getParameter, INTEGER_DTYPES } from "./_utils"

export type ImageInput = Image | Blob | ArrayBuffer | Uint8Array | string;

export interface ImageEditInputs {
    images: ImageInput[];
    prompt?: string;
    n?: number;
    width?: number;
    height?: number;
    extra?: Extra | null;
}

export class OpenAIImageEditAdapter {

    public readonly kind = "openai.images.edit";

    private constructor(
        public readonly prompt: Parameter,
        public readonly images: Parameter,
        public readonly output: number,
        public readonly width: Parameter | null,
        public readonly height: Parameter | null,
        public readonly count: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAIImageEditAdapter | null {
        signature = structuredClone(signature);
        // Explicit image-edit prompt and list of images; no name fallback.
        const [, prompt] = getParameter(signature.inputs, {
            dtype: "string",
            denotation: "openai.images.prompt"
        });
        if (!prompt)
            return null;
        const [, images] = getParameter(signature.inputs, {
            dtype: "image_list",
            denotation: "openai.chat.completions.images"
        });
        if (!images)
            return null;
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
                "openai.images.count": count,
                "openai.chat.completions.images": images
            },
            [
                "prompt", "n", "width", "height", "size", "background",
                "output_format", "output_compression", "images", "image"
            ]
        );
        if (
            [width, height, count].some(p => p && !p.optional) ||
            !additionalParameters
        )
            return null;
        const [output] = getParameter(signature.outputs, { dtype: "image_list" });
        if (output == null)
            return null;
        return new OpenAIImageEditAdapter(prompt, images, output, width, height, count, additionalParameters);
    }

    public async inputs({
        images,
        prompt,
        n,
        width,
        height,
        extra
    }: ImageEditInputs): Promise<Record<string, Value>> {
        const inputs: Record<string, Value> = {
            [this.images.name]: await imageList(images)
        };
        if (prompt != null)
            inputs[this.prompt.name] = prompt;
        if (this.count && n != null)
            inputs[this.count.name] = n;
        if (this.width && width != null)
            inputs[this.width.name] = width;
        if (this.height && height != null)
            inputs[this.height.name] = height;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
    }

    public adapt(
        prediction: Prediction,
        options: OpenAIImageOptions = {}
    ): Promise<ImageResponse> {
        return imageResponse(prediction, this.output, options);
    }
}

export async function imageList(images: ImageInput[]): Promise<Image[]> {
    if (!Array.isArray(images) || !images.length)
        throw new TypeError("images must be a nonempty list");
    return Promise.all(images.map(readImage));
}

/**
 * Native pixels stay native; encoded inputs are decoded only during binding.
 */
export async function readImage(image: ImageInput): Promise<Image> {
    if (isImage(image))
        return image;
    let buffer: ArrayBuffer;
    let mime = "image/*";
    if (typeof image === "string") {
        if (image.startsWith("data:")) {
            const match = /^data:(image\/[^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(image);
            if (!match || match[2].length % 4) throw new TypeError("Invalid image data URL");
            mime = match[1];
            buffer = decode(match[2]);
        } else {
            if (!/^https?:\/\//.test(image)) throw new TypeError("Expected an image URL");
            const response = await fetch(image);
            if (!response.ok) throw new Error(`Image download failed with status ${response.status}`);
            buffer = await response.arrayBuffer();
            mime = response.headers.get("content-type")?.split(";")[0] || mime;
        }
    }
    else if (image instanceof ArrayBuffer) buffer = image;
    else if (image instanceof Uint8Array) buffer = Uint8Array.from(image).buffer;
    else if (image instanceof Blob) { buffer = await image.arrayBuffer(); mime = image.type || mime; }
    else throw new TypeError("Expected an image, encoded bytes, Blob, or image URL");
    const { FXNValue } = await getFxnc();
    const value = FXNValue.createFromBuffer(buffer, mime);
    try {
        const decoded = value.toObject();
        if (!isImage(decoded))
            throw new TypeError("Failed to decode image");
        return decoded;
    } finally { value.dispose(); }
}
