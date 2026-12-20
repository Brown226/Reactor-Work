import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const RUN_CODE_TOOL_NAME = "run_code";

export const RunCodeInputSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .describe(
        "TypeScript or JavaScript program to run in an isolated worker. Call tools through the tools proxy: const r = await tools.Read({ file_path: \"/abs/file\" }); return r;",
      ),
    title: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional short user-facing title describing the action."),
    timeout_ms: z
      .number()
      .int()
      .positive()
      .max(120_000)
      .optional()
      .describe("Optional timeout in milliseconds for this run_code invocation."),
  })
  .strict();
export type RunCodeInput = z.infer<typeof RunCodeInputSchema>;
export const RunCodeInputJsonSchema = toToolJsonSchema(RunCodeInputSchema);

export const RunCodeChildCallSchema = z
  .object({
    toolCallId: z.string(),
    tool: z.string(),
    success: z.boolean(),
    durationMs: z.number().nonnegative(),
    error: z.string().optional(),
  })
  .strict();

export type RunCodeChildCall = z.infer<typeof RunCodeChildCallSchema>;

export const RunCodeErrorSchema = z
  .object({
    name: z.string(),
    message: z.string(),
    stack: z.string().optional(),
    code: z.string().optional(),
  })
  .strict();

export const RunCodeOutputSchema = z
  .object({
    result: z.string().optional(),
    logs: z.string(),
    error: RunCodeErrorSchema.optional(),
    childCalls: z.array(RunCodeChildCallSchema),
    truncated: z.boolean().optional(),
  })
  .strict();
export type RunCodeOutput = z.infer<typeof RunCodeOutputSchema>;
export const RunCodeOutputJsonSchema = toToolJsonSchema(RunCodeOutputSchema);
