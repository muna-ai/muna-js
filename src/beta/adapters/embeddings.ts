/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { decode, encode } from "base64-arraybuffer"
import { getFxnc } from "../../c"
import { isImage, isTensor } from "../../types"
import type { Image, Parameter, Prediction, Signature, Value } from "../../types"
import { getParameter, INTEGER_DTYPES } from "../annotations"
import { predictionErrorToError } from "../errors"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import type {
    ChatCompletionContentPartImage, ChatCompletionContentPartText,
    CreateEmbeddingResponse, Embedding
} from "./types"

export type EmbeddingInput =        |
    string                          |
    ChatCompletionContentPartText   |
    ChatCompletionContentPartImage;

export interface OpenAIEmbeddingsOptions {
    encoding_format?: "float" | "base64";
}

export interface EmbeddingInputs {
    input: EmbeddingInput | EmbeddingInput[];
    dimensions?: number;
    extra?: Extra | null;
}

export class OpenAIEmbeddingsAdapter {

    public readonly kind = "openai.embeddings.create";

    private constructor(
        public readonly input: Parameter | null,
        public readonly images: Parameter | null,
        public readonly output: number,
        public readonly dimensions: Parameter | null,
        public readonly usage: number | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAIEmbeddingsAdapter | null {
        signature = structuredClone(signature);
        const { inputs, outputs } = signature;
        // Text and image inputs.
        const [, input] = getParameter(inputs, {
            dtype: "list",
            denotation: "openai.embeddings.texts"
        });
        const [, images] = getParameter(inputs, {
            dtype: "image_list",
            denotation: "openai.embeddings.images"
        });
        const [, dimensions] = getParameter(inputs, {
            dtype: INTEGER_DTYPES,
            denotation: "openai.embeddings.dims"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "openai.embeddings.texts": input,
                "openai.embeddings.images": images,
                "openai.embeddings.dims": dimensions
            },
            ["input", "dimensions", "encoding_format"]
        );
        if (
            (!input && !images) ||
            !additionalParameters
        )
            return null;
        // Embedding output.
        const [output] = getParameter(outputs, {
            dtype: "float32",
            denotation: "embedding"
        });
        if (output == null)
            return null;
        const usages = outputs.filter(p => p.dtype === "dict" && p.schema?.title === "Usage");
        // Return
        return new OpenAIEmbeddingsAdapter(
            input,
            images,
            output,
            dimensions,
            usages.length === 1 ? outputs.indexOf(usages[0]) : null,
            additionalParameters
        );
    }

    public async inputs({
        input,
        dimensions,
        extra
    }: EmbeddingInputs): Promise<Record<string, Value>> {
        const items = Array.isArray(input) ? input : [input];
        if (items.length === 0)
            throw new TypeError("input must contain at least one item");
        const texts: string[] = [];
        const images: Image[] = [];
        for (const item of items) {
            let url: string;
            if (typeof item === "string") {
                if (!item.startsWith("data:image/")) {
                    texts.push(item);
                    continue;
                }
                url = item;
            } else if (item?.type === "text" && typeof item.text === "string") {
                texts.push(item.text);
                continue;
            } else if (item?.type === "image_url" && typeof item.image_url?.url === "string") {
                url = item.image_url.url;
            } else {
                throw new TypeError("Embedding inputs must be strings, text parts, or image_url parts");
            }
            if (!this.images)
                throw new TypeError("This predictor does not support image input");
            images.push(await decodeImage(url));
        }
        if (texts.length && !this.input)
            throw new TypeError("This predictor does not support text input");
        const inputs: Record<string, Value> = {};
        // Emptiness selects the unused modality; exclusivity is predictor policy.
        if (this.input)
            inputs[this.input.name] = texts;
        if (this.images)
            inputs[this.images.name] = images;
        if (this.dimensions && dimensions != null)
            inputs[this.dimensions.name] = dimensions;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
    }

    public adapt(
        prediction: Prediction,
        { encoding_format = "float" }: OpenAIEmbeddingsOptions = {}
    ): CreateEmbeddingResponse {
        if (prediction.error)
            throw predictionErrorToError(prediction.error);
        const matrix = prediction.results?.[this.output];
        if (
            !isTensor(matrix)                                           ||
            !(matrix.data instanceof Float32Array)                      ||
            matrix.shape.length !== 2                                   ||
            matrix.shape.some(n => !Number.isSafeInteger(n) || n < 0)   ||
            matrix.data.length !== matrix.shape[0] * matrix.shape[1]
        )
            throw new TypeError("Embeddings output must be a two-dimensional float32 matrix");
        if (encoding_format !== "float" && encoding_format !== "base64")
            throw new TypeError("Unsupported embedding encoding format");
        const data = matrix.data;
        const [count, width] = matrix.shape;
        const embeddings: Embedding[] = Array.from({ length: count }, (_, index) => {
            const vector = data.subarray(index * width, (index + 1) * width);
            // OpenAI vectors are raw little-endian float32 bytes, not Muna NPZ.
            const bytes = new ArrayBuffer(width * 4);
            if (encoding_format === "base64") {
                const view = new DataView(bytes);
                vector.forEach((value, i) => view.setFloat32(i * 4, value, true));
            }
            return {
                object: "embedding", index,
                embedding: encoding_format === "base64" ? encode(bytes) : Array.from(vector)
            };
        });
        const usage = this.usage == null ? { prompt_tokens: 0, total_tokens: 0 } :
            prediction.results?.[this.usage] as CreateEmbeddingResponse.Usage;
        if (
            !usage                                  ||
            !Number.isInteger(usage.prompt_tokens)  ||
            !Number.isInteger(usage.total_tokens)
        )
            throw new TypeError("Prediction did not return valid embedding usage");
        return {
            object: "list",
            model: prediction.tag,
            data: embeddings,
            usage
        };
    }
}

async function decodeImage(url: string): Promise<Image> {
    const match = /^data:(image\/[^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(url);
    if (!match || match[2].length % 4 !== 0)
        throw new TypeError("Image inputs must be base64 image data URLs; inline remote URLs before binding");
    const { FXNValue } = await getFxnc();
    const value = FXNValue.createFromBuffer(decode(match[2]), match[1]);
    try {
        const image = value.toObject();
        if (!isImage(image))
            throw new TypeError("Cannot decode embedding image");
        return image;
    } finally {
        value.dispose();
    }
}
