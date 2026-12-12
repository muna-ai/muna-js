/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { encode } from "base64-arraybuffer"
import { getFxnc } from "../../c"
import { isTensor } from "../../types"
import type { Parameter, Prediction, Signature, Tensor, Value } from "../../types"
import { imageList, type ImageEditInputs } from "./edits"
import { bindExtraInputs, extraParameters } from "./extra"
import type { ImageResponse } from "./types"
import { created, getParameter, INTEGER_DTYPES, result } from "./_utils"

export interface OpenAIDepthOptions {
    format?: "npy" | "npz";
}

export class OpenAIDepthAdapter {

    public readonly kind = "openai.images.edit.depth";

    private constructor(
        public readonly prompt: Parameter,
        public readonly images: Parameter,
        public readonly output: number,
        public readonly width: Parameter | null,
        public readonly height: Parameter | null,
        public readonly count: Parameter | null,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): OpenAIDepthAdapter | null {
        signature = structuredClone(signature);
        // Depth uses the same explicit request contract as image editing.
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
        // One list of depth maps, never a generic array-list output.
        const [output] = getParameter(signature.outputs, {
            dtype: "array_list",
            denotation: "depth_map"
        });
        if (output == null)
            return null;
        return new OpenAIDepthAdapter(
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

    public async adapt(
        prediction: Prediction,
        { format = "npz" }: OpenAIDepthOptions = {}
    ): Promise<ImageResponse> {
        if (format !== "npy" && format !== "npz")
            throw new TypeError("Unsupported depth format");
        const maps = result(prediction, this.output);
        if (!Array.isArray(maps) || !maps.length)
            throw new TypeError("Depth output must be a nonempty list of maps");
        const data = await Promise.all(maps.map(async map => {
            if (
                !isTensor(map)                                                          ||
                !(map.data instanceof Float32Array || map.data instanceof Float64Array) ||
                map.shape.length !== 2                                                  ||
                map.shape.some(n => !Number.isSafeInteger(n) || n <= 0)                 ||
                map.shape[0] * map.shape[1] !== map.data.length
            )
                throw new TypeError("Each depth map must be a nonempty (H,W) float32 or float64 tensor");
            if (format === "npy")
                return { b64_json: encode(npy(map)) };
            const { FXNValue } = await getFxnc();
            const value = FXNValue.createArray(map.data, map.shape, 0);
            try { return { b64_json: encode(value.serialize()) }; }
            finally { value.dispose(); }
        }));
        return { created: created(prediction), data };
    }
}

function npy(tensor: Tensor): ArrayBuffer {
    const width = tensor.data.BYTES_PER_ELEMENT;
    const metadata = `{'descr': '<f${width}', 'fortran_order': False, 'shape': (${tensor.shape.join(", ")}), }`;
    const header = metadata + " ".repeat((64 - (10 + metadata.length + 1) % 64) % 64) + "\n";
    const buffer = new ArrayBuffer(10 + header.length + tensor.data.byteLength);
    const bytes = new Uint8Array(buffer);
    bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]);
    const view = new DataView(buffer);
    view.setUint16(8, header.length, true);
    bytes.set(new TextEncoder().encode(header), 10);
    for (let i = 0; i < tensor.data.length; i++) {
        const offset = 10 + header.length + i * width;
        if (width === 4) view.setFloat32(offset, Number(tensor.data[i]), true);
        else view.setFloat64(offset, Number(tensor.data[i]), true);
    }
    return buffer;
}
