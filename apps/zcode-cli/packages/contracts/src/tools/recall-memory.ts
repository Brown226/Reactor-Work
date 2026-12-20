import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const RECALL_MEMORY_TOOL_NAME = "RecallMemory";

export const MemoryRecallKindSchema = z.enum(["user", "feedback", "project", "reference"]);
export type MemoryRecallKind = z.infer<typeof MemoryRecallKindSchema>;

export const RecallMemoryInputSchema = z
  .object({
    query: z.string().min(1).max(2_000).describe("What to retrieve from project memory"),
    max_results: z.number().int().min(1).max(10).optional(),
    type: MemoryRecallKindSchema.optional(),
  })
  .strict();
export type RecallMemoryInput = z.infer<typeof RecallMemoryInputSchema>;
export const RecallMemoryInputJsonSchema = toToolJsonSchema(RecallMemoryInputSchema);

export const RecallMemoryMatchSchema = z
  .object({
    filename: z.string(),
    filePath: z.string(),
    type: MemoryRecallKindSchema.optional(),
    description: z.string().optional(),
    mtimeMs: z.number(),
    score: z.number(),
    snippet: z.string(),
  })
  .strict();
export type RecallMemoryMatch = z.infer<typeof RecallMemoryMatchSchema>;

export const RecallMemoryOutputSchema = z
  .object({
    query: z.string(),
    matches: z.array(RecallMemoryMatchSchema),
    totalCandidates: z.number().int().nonnegative(),
    truncated: z.boolean(),
  })
  .strict();
export type RecallMemoryOutput = z.infer<typeof RecallMemoryOutputSchema>;
export const RecallMemoryOutputJsonSchema = toToolJsonSchema(RecallMemoryOutputSchema);
