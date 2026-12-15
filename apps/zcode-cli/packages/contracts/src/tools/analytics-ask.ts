import { z } from "zod";

import { toToolJsonSchema } from "./json-schema.js";
import { GenUiTreeV1Schema } from "./emit-ui-tree.js";

export const ANALYTICS_ASK_TOOL_NAME = "AnalyticsAsk";

export const AnalyticsAskInputSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      .describe("A business question asking for one concrete number or metric, in natural language."),
    dataSourceId: z.string().trim().min(1).max(128).optional().describe("Optional data source id."),
    datasetId: z.string().trim().min(1).max(128).optional().describe("Optional dataset id."),
    modelId: z.string().trim().min(1).max(128).optional().describe("Optional host text model id."),
  })
  .strict();
export type AnalyticsAskInput = z.infer<typeof AnalyticsAskInputSchema>;
export const AnalyticsAskInputJsonSchema = toToolJsonSchema(AnalyticsAskInputSchema);

export const AnalyticsAskOutputSchema = z
  .object({
    queryId: z.string(),
    columns: z.array(z.object({ name: z.string(), type: z.string() })),
    rows: z.array(z.array(z.unknown())),
    truncated: z.boolean(),
    elapsedMs: z.number(),
    sql: z.string(),
    plan: z.unknown().optional(),
    card: GenUiTreeV1Schema,
    question: z.string(),
    dataset: z.object({ id: z.string(), label: z.string(), table: z.string() }),
  })
  .strict();
export type AnalyticsAskOutput = z.infer<typeof AnalyticsAskOutputSchema>;
export const AnalyticsAskOutputJsonSchema = toToolJsonSchema(AnalyticsAskOutputSchema);
