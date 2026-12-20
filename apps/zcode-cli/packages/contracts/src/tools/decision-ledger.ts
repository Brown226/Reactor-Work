import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const UPDATE_LEDGER_TOOL_NAME = "UpdateLedger";

export const DecisionLedgerKindSchema = z.enum(["constraint", "decision", "dead_end", "command"]);
export type DecisionLedgerKind = z.infer<typeof DecisionLedgerKindSchema>;

export const DecisionLedgerEntryInputSchema = z
  .object({
    kind: DecisionLedgerKindSchema,
    text: z.string().min(1).max(300),
    reason: z.string().max(300).optional(),
  })
  .strict();
export type DecisionLedgerEntryInput = z.infer<typeof DecisionLedgerEntryInputSchema>;

export const UpdateLedgerInputSchema = z
  .object({
    entries: z.array(DecisionLedgerEntryInputSchema).min(1).max(10),
    replace: z.boolean().optional(),
  })
  .strict();
export type UpdateLedgerInput = z.infer<typeof UpdateLedgerInputSchema>;
export const UpdateLedgerInputJsonSchema = toToolJsonSchema(UpdateLedgerInputSchema);

export const DecisionLedgerEntrySchema = z
  .object({
    id: z.string(),
    kind: DecisionLedgerKindSchema,
    text: z.string(),
    reason: z.string().optional(),
    createdAt: z.number(),
  })
  .strict();
export type DecisionLedgerEntry = z.infer<typeof DecisionLedgerEntrySchema>;

export const UpdateLedgerOutputSchema = z
  .object({
    added: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    entries: z.array(DecisionLedgerEntrySchema),
  })
  .strict();
export type UpdateLedgerOutput = z.infer<typeof UpdateLedgerOutputSchema>;
export const UpdateLedgerOutputJsonSchema = toToolJsonSchema(UpdateLedgerOutputSchema);
