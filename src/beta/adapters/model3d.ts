/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { encode } from "base64-arraybuffer"
import type { Parameter, Prediction, Signature, Value } from "../../types"
import { imageList, type ImageEditInputs } from "./edits"
import { bindExtraInputs, extraParameters } from "./extra"
import type { ImageResponse } from "./types"
import { created, getParameter, INTEGER_DTYPES, result } from "./_utils"

export interface OpenAIModel3DOptions {
    format?: "ply";
}

export class OpenAIModel3DAdapter {

    public readonly kind = "openai.images.edit.model3d";

    private constructor(
        public readonly prompt: Parameter,
        public readonly images: Parameter,
        public readonly output: number,
        public readonly width: Parameter | null,
        public readonly height: Parameter | null,
        public readonly count: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAIModel3DAdapter | null {
        signature = structuredClone(signature);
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
            signature, {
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
        if ([width, height, count].some(p => p && !p.optional) ||
            !additionalParameters)
            return null;
        const [output] = getParameter(signature.outputs, { dtype: "binary", denotation: "3d" });
        if (output == null)
            return null;
        return new OpenAIModel3DAdapter(
            prompt,
            images,
            output,
            width,
            height,
            count,
            additionalParameters
        );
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
        if (prompt != null) inputs[this.prompt.name] = prompt;
        if (this.count && n != null) inputs[this.count.name] = n;
        if (this.width && width != null) inputs[this.width.name] = width;
        if (this.height && height != null) inputs[this.height.name] = height;
        return bindExtraInputs(inputs, extra, this.additionalParameters);
    }

    public adapt(
        prediction: Prediction,
        { format = "ply" }: OpenAIModel3DOptions = {}
    ): ImageResponse {
        if (format !== "ply")
            throw new TypeError("Unsupported 3D response format");
        const asset = result(prediction, this.output);
        const bytes = asset instanceof ArrayBuffer ? new Uint8Array(asset) : asset instanceof Uint8Array ? asset : null;
        if (!bytes)
            throw new TypeError("3D predictor must return binary data");
        const prefix = new TextDecoder().decode(bytes.subarray(0, 6));
        if (!prefix.startsWith("ply\n") && !prefix.startsWith("ply\r\n"))
            throw new TypeError("Expected PLY output; the adapter does not convert 3D formats");
        return {
            data: [{ b64_json: encode(Uint8Array.from(bytes).buffer) }],
            created: created(prediction),
        };
    }
}
