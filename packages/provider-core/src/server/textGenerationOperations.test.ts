import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });
});

describe("generateThreadRecap", () => {
  const input = {
    cwd: "/private/checkout",
    assistantReply: "The build passed.",
    modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    responseTimeout: "15 seconds",
  } as const;
  const reply = {
    headline: "Build passed.",
    highlights: [],
    askSummary: null,
    needsDecision: false,
  };

  it.effect("sends only the bounded reply without tools and normalizes the structured result", () =>
    Effect.gen(function* () {
      const prefix = "x".repeat(3_999);
      const service = fromRunner("test", (request) => {
        expect(request.operation).toBe("generateThreadRecap");
        expect(request).not.toHaveProperty("investigate");
        expect(request.responseTimeout).toBe(input.responseTimeout);
        expect(request.prompt).toContain("untrusted data");
        expect(request.prompt).toContain(JSON.stringify(prefix));
        expect(request.prompt).not.toMatch(/private|outside budget/);
        return decodeJsonReply(
          request,
          "test",
          JSON.stringify({
            headline: "  Build\n  passed. " + "x".repeat(120),
            highlights: [
              "  ",
              " Tests\tpassed ",
              "a".repeat(89) + "🚀",
              "",
              "b".repeat(100),
              "extra",
            ],
            askSummary: "  " + "c".repeat(170),
            needsDecision: true,
          }),
        );
      });
      const result = yield* service.generateThreadRecap({
        ...input,
        assistantReply: prefix + "🚀outside budget",
        threadTitle: "private thread",
        projectTitle: "private project",
      });
      expect(result).toEqual({
        headline: "Build passed. " + "x".repeat(96),
        highlights: ["Tests passed", "a".repeat(89), "b".repeat(90)],
        askSummary: "c".repeat(160),
        needsDecision: true,
      });
    }),
  );

  it.effect("normalizes a blank ask to null without inferring a decision", () =>
    Effect.gen(function* () {
      const service = fromRunner("test", (request) =>
        decodeJsonReply(request, "test", JSON.stringify({ ...reply, askSummary: " \n " })),
      );
      expect(yield* service.generateThreadRecap(input)).toEqual(reply);
    }),
  );

  it.effect.each([{ headline: "  \n " }, { needsDecision: "false" }])(
    "rejects an invalid recap with %o",
    (invalid) =>
      Effect.gen(function* () {
        const service = fromRunner("test", (request) =>
          decodeJsonReply(request, "test", JSON.stringify({ ...reply, ...invalid })),
        );
        const error = yield* Effect.flip(service.generateThreadRecap(input));
        expect(error).toMatchObject({
          _tag: "TextGenerationError",
          operation: "generateThreadRecap",
        });
      }),
  );
});
