/**
 * 本机工程软件的发现规格表单。
 *
 * 从 tools-page 抽出来的原因：连接器页本体已接近 lint 的行数上限，而这块表单
 * 是一组纯受控字段，与页面状态无关，单独成文件后两处都更好读。
 *
 * 这些字段最终下发给客户端，由客户端据此发现本机安装并连接软件——
 * 服务端不执行任何探测，所以这里只做「描述」不做「校验」。
 */
import { useTranslation } from "react-i18next"

import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  LOCAL_BRIDGE_OPTIONS,
  type LocalBridgeKind,
  type LocalSpecDraft,
} from "@/lib/connector-local-spec"

export function LocalSpecFields({
  value,
  onChange,
}: {
  value: LocalSpecDraft
  onChange: (next: LocalSpecDraft) => void
}) {
  const { t } = useTranslation()
  const set = <K extends keyof LocalSpecDraft>(
    key: K,
    next: LocalSpecDraft[K]
  ) => onChange({ ...value, [key]: next })
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="local-server">
            {t("pages.tools.localSpec.server", {
              defaultValue: "服务标识（server）",
            })}
          </FieldLabel>
          <Input
            id="local-server"
            value={value.server}
            placeholder="autocad"
            onChange={(event) => set("server", event.target.value)}
          />
          <FieldDescription>
            {t("pages.tools.localSpec.serverHint", {
              defaultValue:
                "客户端注册表的主键；留空时按连接器名推导。同名会覆盖内置条目。",
            })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="local-product">
            {t("pages.tools.localSpec.productName", {
              defaultValue: "产品显示名",
            })}
          </FieldLabel>
          <Input
            id="local-product"
            value={value.productName}
            placeholder="AutoCAD"
            onChange={(event) => set("productName", event.target.value)}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="local-exe">
            {t("pages.tools.localSpec.exeName", {
              defaultValue: "可执行文件名",
            })}
          </FieldLabel>
          <Input
            id="local-exe"
            value={value.exeName}
            placeholder="acad.exe"
            onChange={(event) => set("exeName", event.target.value)}
          />
          <FieldDescription>
            {t("pages.tools.localSpec.exeNameHint", {
              defaultValue:
                "仅文件名，不带路径；客户端按名称在本机进程与安装目录中查找。",
            })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="local-bridge">
            {t("pages.tools.localSpec.bridge", {
              defaultValue: "桥接方式",
            })}
          </FieldLabel>
          <Select
            items={LOCAL_BRIDGE_OPTIONS}
            value={value.bridge}
            onValueChange={(next) => {
              if (next) set("bridge", next as LocalBridgeKind)
            }}
          >
            <SelectTrigger id="local-bridge" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOCAL_BRIDGE_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  label={option.label}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="local-progid">
            {t("pages.tools.localSpec.progId", {
              defaultValue: "COM ProgID",
            })}
          </FieldLabel>
          <Input
            id="local-progid"
            value={value.progId}
            placeholder="AutoCAD.Application"
            onChange={(event) => set("progId", event.target.value)}
          />
          <FieldDescription>
            {t("pages.tools.localSpec.progIdHint", {
              defaultValue:
                "仅 COM 系软件需要；填写后客户端优先按注册表判断是否已安装。",
            })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="local-catalog">
            {t("pages.tools.localSpec.catalogId", {
              defaultValue: "API 目录标识",
            })}
          </FieldLabel>
          <Input
            id="local-catalog"
            value={value.catalogId}
            placeholder="autocad"
            onChange={(event) => set("catalogId", event.target.value)}
          />
          <FieldDescription>
            {t("pages.tools.localSpec.catalogIdHint", {
              defaultValue:
                "对应客户端内置的技能目录（<标识>-Link），留空会失去函数清单。",
            })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="local-skill-dir">
            {t("pages.tools.localSpec.skillDir", {
              defaultValue: "技能目录名",
            })}
          </FieldLabel>
          <Input
            id="local-skill-dir"
            value={value.skillDir}
            placeholder="PKPM-Link"
            onChange={(event) => set("skillDir", event.target.value)}
          />
          <FieldDescription>
            {t("pages.tools.localSpec.skillDirHint", {
              defaultValue:
                "建模内核（桥接方式选 MCP）没有 API 目录，能力总览与「一键用它」靠它定位技能包。",
            })}
          </FieldDescription>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="local-feature-paths">
          {t("pages.tools.localSpec.featurePaths", {
            defaultValue: "安装根特征路径（每行一个）",
          })}
        </FieldLabel>
        <Textarea
          id="local-feature-paths"
          className="min-h-20 font-mono text-xs"
          value={value.featurePaths}
          placeholder="PlantSPythonEnv"
          onChange={(event) => set("featurePaths", event.target.value)}
        />
        <FieldDescription>
          {t("pages.tools.localSpec.featurePathsHint", {
            defaultValue: "候选安装目录下必须存在的相对路径，用于排除误判。",
          })}
        </FieldDescription>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="local-exe-env">
            {t("pages.tools.localSpec.exeEnvVars", {
              defaultValue: "exe 路径环境变量（每行一个）",
            })}
          </FieldLabel>
          <Textarea
            id="local-exe-env"
            className="min-h-20 font-mono text-xs"
            value={value.exeEnvVars}
            placeholder="AUTOCAD_EXE_PATH"
            onChange={(event) => set("exeEnvVars", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="local-root-env">
            {t("pages.tools.localSpec.rootEnvVars", {
              defaultValue: "安装根环境变量（每行一个）",
            })}
          </FieldLabel>
          <Textarea
            id="local-root-env"
            className="min-h-20 font-mono text-xs"
            value={value.rootEnvVars}
            placeholder="AUTOCAD_HOME"
            onChange={(event) => set("rootEnvVars", event.target.value)}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="local-note">
          {t("pages.tools.localSpec.note", {
            defaultValue: "使用前提 / 已知限制",
          })}
        </FieldLabel>
        <Textarea
          id="local-note"
          className="min-h-20"
          value={value.note}
          onChange={(event) => set("note", event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="local-starters">
          {t("pages.tools.localSpec.starters", {
            defaultValue: "示例问法（每行一条）",
          })}
        </FieldLabel>
        <Textarea
          id="local-starters"
          className="min-h-24"
          value={value.starters}
          placeholder="建一个三层框架并跑模态分析。"
          onChange={(event) => set("starters", event.target.value)}
        />
        <FieldDescription>
          {t("pages.tools.localSpec.startersHint", {
            defaultValue:
              "客户端连接器详情弹层逐条列出，点一下就把该句预填到新会话草稿（不会自动发送）。",
          })}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="local-hint">
          {t("pages.tools.localSpec.hint", {
            defaultValue: "示例用法",
          })}
        </FieldLabel>
        <Input
          id="local-hint"
          value={value.hint}
          placeholder={t("pages.tools.localSpec.hintPlaceholder", {
            defaultValue: "画一段梁并读回截面参数。",
          })}
          onChange={(event) => set("hint", event.target.value)}
        />
      </Field>
    </>
  )
}
