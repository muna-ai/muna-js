/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { expect } from "chai"
import * as native from "../src/c/loader"
import { Muna } from "../src/muna"
import * as platform from "../src/services/local-platform"
import type { Prediction } from "../src/types"

describe("Local prediction worker", () => {

    const originalFetch = globalThis.fetch;
    const originalFactory = platform.createLocalPredictionWorker;
    const originalLoader = native.getFxnc;
    const input = { tag: "@muna/test", inputs: { text: "hello" } };
    const prediction: Prediction = {
        id: "pred_test", tag: input.tag, created: new Date(), results: ["hello"]
    };
    let workersCreated: number;
    let nativeLoads: number;

    beforeEach(() => {
        workersCreated = 0;
        nativeLoads = 0;
        // Exercise browser dispatch without starting an actual native runtime.
        (platform as any).createLocalPredictionWorker = () => {
            workersCreated += 1;
            return {
                async create() { return prediction; },
                async * stream() { yield prediction; },
                async delete() { return true; }
            };
        };
        (native as any).getFxnc = async () => {
            nativeLoads += 1;
            return {
                FXNValue: { },
                FXNConfiguration: { getTarget: () => "wasm32-unknown-emscripten" }
            };
        };
        globalThis.fetch = async () => { throw new Error("Unexpected network request"); };
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        (platform as any).createLocalPredictionWorker = originalFactory;
        (native as any).getFxnc = originalLoader;
    });

    it("does not start local inference for client construction, API calls, or an unused delete", async () => {
        const muna = new Muna({ url: "https://api.test/v1", accessKey: "key" });
        globalThis.fetch = async () => Response.json({ username: "test" });

        expect((await muna.users.retrieve()).username).to.equal("test");
        expect(await muna.predictions.delete({ tag: input.tag })).to.equal(false);
        expect(workersCreated).to.equal(0);
        expect(nativeLoads).to.equal(0);
    });

    it("does not start a local worker for unary or streaming remote predictions", async () => {
        const muna = new Muna({ accessKey: "key", inferenceUrl: "https://inference.test/v1" });
        const remote = {
            ...prediction, created: prediction.created.toISOString(),
            results: [{ dtype: "string", data: "data:text/plain;base64,aGVsbG8=" }]
        };
        globalThis.fetch = async (url, options) => {
            const body = await new Request(url, options).json();
            return body.stream
                ? new Response(`event: prediction\ndata: ${JSON.stringify(remote)}\n\n`, {
                    headers: { "Content-Type": "text/event-stream" }
                })
                : Response.json(remote);
        };

        const remoteInput = { ...input, acceleration: "remote_auto" as const };
        expect((await muna.predictions.create(remoteInput)).results).to.deep.equal(["hello"]);
        const frames: Prediction[] = [];
        for await (const frame of muna.predictions.stream(remoteInput))
            frames.push(frame);
        expect(frames[0].results).to.deep.equal(["hello"]);
        expect(workersCreated).to.equal(0);
    });

    it("creates one worker for concurrent local requests and reuses it", async () => {
        const muna = new Muna();
        expect(workersCreated).to.equal(0);

        const results = await Promise.all([
            muna.predictions.create(input),
            muna.predictions.create(input)
        ]);
        expect(results).to.deep.equal([prediction, prediction]);
        expect(workersCreated).to.equal(1);
        expect(await muna.predictions.delete({ tag: input.tag })).to.equal(true);
        expect(workersCreated).to.equal(1);
    });

    it("starts a worker when the first local stream is consumed", async () => {
        const muna = new Muna();
        const stream = muna.predictions.stream(input);
        expect(workersCreated).to.equal(0);

        const frames: Prediction[] = [];
        for await (const frame of stream)
            frames.push(frame);
        expect(frames).to.deep.equal([prediction]);
        expect(workersCreated).to.equal(1);
        expect(await muna.predictions.create(input)).to.equal(prediction);
        expect(workersCreated).to.equal(1);
    });
});
