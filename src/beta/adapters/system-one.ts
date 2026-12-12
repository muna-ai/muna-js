/*
*   Muna
*   Copyright © 2026 NatML Inc. All Rights Reserved.
*/

import { z } from "zod"
import type { Parameter, Prediction, Signature, Value } from "../../types"
import { bindExtraInputs, extraParameters, type Extra } from "./extra"
import { getParameter, result } from "./_utils"

export type DecisionContent = string | Record<string, unknown> | unknown[];
export type Question =
    { type: "noul"; instructions: DecisionContent; criteria?: { true?: DecisionContent; false?: DecisionContent } } |
    { type: "choice"; instructions: DecisionContent; criteria: Record<string, DecisionContent | null> } |
    { type: "score"; instructions: DecisionContent; criteria: DecisionContent[] };
export type Answer =
    { type: "noul"; noul: number } |
    { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> } |
    { type: "score"; score: number; confidence: number; legend: Record<string, DecisionContent>; probabilities: Record<string, number> };
export interface SystemOneResponse {
    model: string;
    answers: Record<string, Answer>;
    usage: { input_tokens?: number | null; output_tokens?: number | null };
}

export interface SystemOneInputs {
    state: DecisionContent;
    questions: Record<string, Question>;
    extra?: Extra | null;
}

export class TypeSafeSystemOneAdapter {

    public readonly kind = "typesafe.system_one";

    private constructor(
        public readonly state: Parameter,
        public readonly questions: Parameter,
        public readonly output: number,
        public readonly additionalParameters: Record<string, Parameter>
    ) { }

    public static fromSignature(signature: Signature): TypeSafeSystemOneAdapter | null {
        signature = structuredClone(signature);
        const required = signature.inputs.filter(p => !p.optional);
        const [, state] = getParameter(required, {
            dtype: "list",
            denotation: "typesafe.systemone.state"
        });
        if (!state)
            return null;
        const [, questions] = getParameter(required, {
            dtype: "dict",
            denotation: "typesafe.systemone.questions"
        });
        const additionalParameters = extraParameters(
            signature,
            {
                "typesafe.systemone.state": state,
                "typesafe.systemone.questions": questions
            },
            ["state", "questions"]
        );
        if (!questions || !additionalParameters)
            return null;
        const outputs = signature.outputs
            .map((p, i) => ({ p, i }))
            .filter(({ p }) => p.dtype === "dict" && p.schema?.title === "SystemOneResponse");
        if (outputs.length !== 1)
            return null;
        return new TypeSafeSystemOneAdapter(
            state,
            questions,
            outputs[0].i,
            additionalParameters
        );
    }

    public inputs({
        state,
        questions,
        extra
    }: SystemOneInputs): Record<string, Value> {
        const content = contentSchema.safeParse(state);
        const parsed = questionsSchema.safeParse(questions);
        if (!content.success || !parsed.success)
            throw new TypeError("Invalid decision state or questions");
        return bindExtraInputs({
            [this.state.name]: Array.isArray(content.data) ? content.data : [content.data],
            [this.questions.name]: parsed.data
        }, extra, this.additionalParameters);
    }

    public adapt(prediction: Prediction): SystemOneResponse {
        const parsed = responseSchema.safeParse(result(prediction, this.output));
        if (!parsed.success)
            throw new TypeError("Predictor must return a valid SystemOneResponse");
        return { ...parsed.data, model: prediction.tag } as SystemOneResponse;
    }
}

const contentSchema = z.union([
    z.string(),
    z.record(z.string(), z.unknown()),
    z.array(z.unknown())
]);
const questionsSchema = z.record(z.string(), z.discriminatedUnion("type", [
    z.object({ type: z.literal("noul"), instructions: contentSchema, criteria: z.object({ true: contentSchema.nullish(), false: contentSchema.nullish() }).nullish() }),
    z.object({ type: z.literal("choice"), instructions: contentSchema, criteria: z.record(z.string(), contentSchema.nullable())
        .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 255) }),
    z.object({ type: z.literal("score"), instructions: contentSchema, criteria: z.array(contentSchema).min(2).max(10) })
])).refine(value => Object.keys(value).length > 0);
const responseSchema = z.object({
    answers: z.record(z.string(), z.discriminatedUnion("type", [
        z.object({ type: z.literal("noul"), noul: z.number() }),
        z.object({ type: z.literal("choice"), choice: z.string(), confidence: z.number(), probabilities: z.record(z.string(), z.number()) }),
        z.object({ type: z.literal("score"), score: z.number(), confidence: z.number(), legend: z.record(z.string(), contentSchema), probabilities: z.record(z.string(), z.number()) })
    ])),
    usage: z.object({ input_tokens: z.number().nullish(), output_tokens: z.number().nullish() })
});
