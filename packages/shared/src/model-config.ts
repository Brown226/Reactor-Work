import { z } from "zod";
import { compileModelOptionMap } from "@zcode/model-option-map";
import { sparseShape } from "./config-schema.js";

function optionMapSchema(variableName: "reasoningLevel" | "maxOutputTokens") {
  return z
    .string()
    .min(1)
    .superRefine((source, context) => {
      try {
        compileModelOptionMap(source, variableName);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : "Option map 无法编译",
        });
      }
    });
}

export const completeEnumOptionSpecDataSchema = z
  .object({
    /** 按语义强度从低到高排列；首项是辅助调用可选的最低公开档位。 */
    values: z
      .array(
        z
          .string()
          .refine((value) => value.trim().length > 0, "reasoningLevel.values 必须是非空字符串"),
      )
      .min(1, "reasoningLevel.values 不能为空")
      .refine((values) => new Set(values).size === values.length, "reasoningLevel.values 不能重复")
      .readonly(),
    map: optionMapSchema("reasoningLevel"),
  })
  .strict();

export const completeLimitOptionSpecDataSchema = z
  .object({
    max: z.number().int().positive(),
    map: optionMapSchema("maxOutputTokens"),
  })
  .strict();

export const enumOptionSpecDataSchema = z
  .object(sparseShape(completeEnumOptionSpecDataSchema.shape))
  .strict();
export const limitOptionSpecDataSchema = z
  .object(sparseShape(completeLimitOptionSpecDataSchema.shape))
  .strict();

export const completeModelInputFormatDataSchema = z
  .object({
    supportsText: z.boolean(),
    supportsImage: z.boolean(),
    supportsVideo: z.boolean(),
    supportsAudio: z.boolean(),
    supportsPdf: z.boolean(),
  })
  .strict();
export const completeModelOutputFormatDataSchema = z.object({ supportsText: z.boolean() }).strict();
export const modelInputFormatDataSchema = z
  .object(sparseShape(completeModelInputFormatDataSchema.shape))
  .strict();
export const modelOutputFormatDataSchema = z
  .object(sparseShape(completeModelOutputFormatDataSchema.shape))
  .strict();

export const completeModelPropertiesDataSchema = z
  .object({
    requiresMfjsToolSchema: z.boolean(),
    contextWindow: z.number().int().positive(),
    inputFormat: completeModelInputFormatDataSchema,
    outputFormat: completeModelOutputFormatDataSchema,
    supportsToolCall: z.boolean(),
    supportsJsonSchemaOutput: z.boolean(),
    supportsNativeWebSearch: z.boolean(),
    supportsMidConversationSystem: z.boolean(),
  })
  .strict();
export const modelPropertiesDataSchema = z
  .object({
    ...sparseShape(completeModelPropertiesDataSchema.shape),
    inputFormat: modelInputFormatDataSchema.nullable().optional(),
    outputFormat: modelOutputFormatDataSchema.nullable().optional(),
    /*
     * 非对话模型专用字段。对话模型永远不写这几个键，所以放在 sparse 层就够，
     * 不进 completeModelPropertiesDataSchema —— 那个 schema 是"全必填"语义，
     * 塞可选字段进去会让所有 text 模型的完整性校验失去意义。
     *
     * dimension：embedding 输出维度，必须与模型实际返回一致（bge-m3 = 1024）。
     * batchSize：一次请求送多少条文本，embedding / rerank 都适用。
     * topN：rerank 最多返回多少条命中。
     */
    dimension: z.number().int().positive().optional(),
    batchSize: z.number().int().positive().optional(),
    topN: z.number().int().positive().optional(),
  })
  .strict();

/** 非对话模型（embedding / rerank / image / video）的完整性 schema。 */
export const completeNonChatModelPropertiesDataSchema = z
  .object({
    dimension: z.number().int().positive().optional(),
    batchSize: z.number().int().positive().optional(),
    topN: z.number().int().positive().optional(),
  })
  // 用 passthrough 而不是 strict：网关下发的 image/video 模型仍然带着
  // contextWindow / inputFormat 那一整套（buildGatewayModelConfig 照旧写全），
  // 严格模式会把这些键判成"未知字段"，让企业模型一进设置页就被标红。
  .passthrough();

export const completeNonChatModelConfigDataSchema = z
  .object({
    enabled: z.boolean(),
    properties: completeNonChatModelPropertiesDataSchema,
    optionSpecs: z.object({}).passthrough().optional(),
  })
  .passthrough();

export const completeModelOptionSpecsDataSchema = z
  .object({
    reasoningLevel: completeEnumOptionSpecDataSchema,
    maxOutputTokens: completeLimitOptionSpecDataSchema,
  })
  .strict();
export const modelOptionSpecsDataSchema = z
  .object({
    ...sparseShape(completeModelOptionSpecsDataSchema.shape),
    reasoningLevel: enumOptionSpecDataSchema.nullable().optional(),
    maxOutputTokens: limitOptionSpecDataSchema.nullable().optional(),
  })
  .strict();

export const completeModelConfigDataSchema = z
  .object({
    enabled: z.boolean(),
    properties: completeModelPropertiesDataSchema,
    optionSpecs: completeModelOptionSpecsDataSchema,
  })
  .strict();
export const modelConfigDataSchema = z
  .object({
    ...sparseShape(completeModelConfigDataSchema.shape),
    /**
     * 模型能力类型，与服务端目录的 `kind` 一致（2026-12-13）。
     *
     * 为什么加在配置里：模型设置要按「对话 / 图像 / 视频 / 向量 / 重排序」
     * 分区管理，而 provider 的模型条目原先只有 enabled/properties/optionSpecs，
     * 没有地方表达"这是个向量模型"。放进 properties 会被 `.strict()` 拒绝，
     * 所以只能作为 ModelConfig 的顶层可选字段。
     */
    kind: z.enum(["text", "image", "video", "embedding", "rerank"]).optional(),
    properties: modelPropertiesDataSchema.nullable().optional(),
    optionSpecs: modelOptionSpecsDataSchema.nullable().optional(),
  })
  .strict();

// 跨层只共享数据合同；Provider 行为类与 IO 不进入公共 Schema。
export type ModelInputFormatData = z.infer<typeof completeModelInputFormatDataSchema>;
export type ModelOutputFormatData = z.infer<typeof completeModelOutputFormatDataSchema>;
export type ModelPropertiesData = z.infer<typeof completeModelPropertiesDataSchema>;
export type EnumOptionSpecData = z.infer<typeof completeEnumOptionSpecDataSchema>;
export type LimitOptionSpecData = z.infer<typeof completeLimitOptionSpecDataSchema>;
export type ModelOptionSpecsData = z.infer<typeof completeModelOptionSpecsDataSchema>;
