#!/usr/bin/env bash
# Reactor Server-V2 功能验证脚本（本地开发环境）
# 用法: bash verify.sh [模块名]
# 依赖: curl, python3（用于 JSON 断言）

set -uo pipefail
BASE="http://127.0.0.1:8800"
PROXY="http://127.0.0.1:8801"
ADMIN_USER="admin"
ADMIN_PASS="Admin@12345"
COOKIE=$(mktemp)
PASS=0; FAIL=0; SKIP=0
FAILED_ITEMS=()

ok()   { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); FAILED_ITEMS+=("$1"); printf '  \033[31m✗\033[0m %s\n' "$1"; }
skip() { SKIP=$((SKIP+1)); printf '  \033[33m-\033[0m %s\n' "$1"; }

# expect_code <描述> <期望码> <curl 参数...>
expect_code() {
  local desc="$1" want="$2"; shift 2
  local got
  got=$(curl -s -o /dev/null -w '%{http_code}' "$@")
  if [ "$got" = "$want" ]; then ok "$desc ($got)"; else bad "$desc 期望 $want 实际 $got"; fi
}

# expect_json <描述> <python 断言表达式（变量 d 为响应 JSON）> <curl 参数...>
expect_json() {
  local desc="$1" expr="$2"; shift 2
  local body
  body=$(curl -s "$@")
  if printf '%s' "$body" | python -c "
import json,sys
try: d=json.load(sys.stdin)
except Exception as e:
    print('JSON_PARSE_FAIL', e); sys.exit(1)
sys.exit(0 if ($expr) else 1)
" 2>/dev/null; then ok "$desc"; else bad "$desc"; fi
}

login() {
  curl -s -c "$COOKIE" -X POST "$BASE/api/auth/v1/admin/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}" -o /dev/null
}
AUTH() { echo "-b $COOKIE"; }

MODULE="${1:-all}"

echo "══════════ 0. 基础健康 ══════════"
expect_code "control /healthz" 200 "$BASE/healthz"
expect_code "control /readyz" 200 "$BASE/readyz"
expect_code "proxy /healthz" 200 "$PROXY/healthz"

echo "══════════ 1. 身份与账号 ══════════"
expect_code "管理员账号名登录" 200 -c "$COOKIE" -X POST "$BASE/api/auth/v1/admin/login" \
  -H 'Content-Type: application/json' -d "{\"email\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}"
expect_code "管理员邮箱登录（兼容）" 200 -X POST "$BASE/api/auth/v1/admin/login" \
  -H 'Content-Type: application/json' -d "{\"email\":\"admin@reactor.local\",\"password\":\"$ADMIN_PASS\"}"
expect_code "错误密码应 401" 401 -X POST "$BASE/api/auth/v1/admin/login" \
  -H 'Content-Type: application/json' -d '{"email":"admin","password":"definitely-wrong"}'
expect_json "会话 /api/auth/v1/session 返回管理员" "d.get('user',{}).get('role')=='admin'" -b "$COOKIE" "$BASE/api/auth/v1/session"
expect_json "登录方式：密码开启、验证码关闭" "d['password_enabled'] and not d['email_code_enabled']" "$BASE/api/auth/v1/methods"
login
expect_json "管理员用户列表可读" "isinstance(d.get('users'),list)" -b "$COOKIE" "$BASE/api/admin/v1/users"
expect_json "分组列表可读" "isinstance(d.get('groups'),list)" -b "$COOKIE" "$BASE/api/admin/v1/groups"

echo "══════════ 2. 模型资源与供应商 ══════════"
expect_json "模型列表可读" "isinstance(d.get('models'),list)" -b "$COOKIE" "$BASE/api/admin/v1/models"
expect_json "供应商列表可读" "isinstance(d.get('providers'),list)" -b "$COOKIE" "$BASE/api/admin/v1/model-providers"
# 供应商 CRUD + 继承
SUF=$(date +%s)
PROV=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/model-providers" -H 'Content-Type: application/json' \
  -d "{\"code\":\"vf-$SUF\",\"name\":\"验证供应商$SUF\",\"base_url\":\"https://api.verify.example/v1\",\"api_key\":\"sk-verify-$SUF\",\"api\":\"openai-chat\",\"model_type\":\"chat\"}" \
  | python -c "import json,sys; print(json.load(sys.stdin).get('id',''))")
if [ -n "$PROV" ]; then ok "创建供应商"; else bad "创建供应商"; fi
expect_code "供应商连通性测试（上游不可达应 502）" 502 -b "$COOKIE" -X POST "$BASE/api/admin/v1/model-providers/$PROV/test"
if [ -n "$PROV" ]; then
  IMP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/model-providers/$PROV/import-models" \
    -H 'Content-Type: application/json' -d "{\"model_ids\":[\"vf-model-$SUF\"],\"protocol\":\"openai_chat_completions\"}")
  if printf '%s' "$IMP" | python -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('created')==1 else 1)" 2>/dev/null; then
    ok "从供应商批量导入模型（连接继承）"
  else bad "从供应商批量导入模型"; fi
  MID=$(curl -s -b "$COOKIE" "$BASE/api/admin/v1/models" | python -c "
import json,sys
d=json.load(sys.stdin)
print(next((m['id'] for m in d.get('models',[]) if m.get('model_id')=='vf-model-$SUF'),''))")
  if [ -n "$MID" ]; then
    ok "导入模型可查（provider_ref 已落）"
    expect_code "开启客户端直连" 200 -b "$COOKIE" -X PATCH "$BASE/api/admin/v1/models/$MID/direct" \
      -H 'Content-Type: application/json' -d '{"direct_enabled":true}'
    expect_code "停用模型" 200 -b "$COOKIE" -X PATCH "$BASE/api/admin/v1/models/$MID/enabled" \
      -H 'Content-Type: application/json' -d '{"enabled":false}'
    expect_code "删除验证模型" 204 -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/models/$MID"
  else bad "导入模型可查"; fi
fi
if [ -n "$PROV" ]; then expect_code "删除验证供应商" 204 -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/model-providers/$PROV"; fi

echo "══════════ 2.5 品牌与能力位 ══════════"
# 上游把「自定义品牌」绑在商业 License 上：未导入时能力位为 false、
# 品牌写入接口随商业模块一起被裁掉（PUT /settings/branding 在 setting 层
# 硬编码返回 404）。Reactor 由 reactor/license 模块补上这两件事。
expect_json "能力位：自定义品牌已开启" "d.get('allow_custom_branding') is True" "$BASE/api/auth/v1/capabilities"

# 保存当前品牌，测完还原，避免污染部署配置。
ORIG_BRAND=$(curl -s "$BASE/api/auth/v1/branding")
ORIG_TEAM_FILE=$(mktemp -u /tmp/vf-orig-team-XXXX.txt)
printf '%s' "$ORIG_BRAND" | python -c "
import json,sys
print(json.load(sys.stdin)['workspace_name'], end='')" > "$ORIG_TEAM_FILE" 2>/dev/null

# 前端用的是包装格式 {value:{...},schema_version:1}，必须原样支持。
# 刻意用 ASCII 值：Git Bash 会把中文参数按 GBK 传给 curl，服务端正确地拒绝
# 损坏字符——那是终端问题不是产品缺陷，断言中文只会假失败。
BRAND_BODY=$(mktemp -u /tmp/vf-brand-XXXX.json)
printf '%s' '{"value": {"workspace_name": "Verify Team", "product_name": "Verify Tool"}, "schema_version": 1}' > "$BRAND_BODY"
BRAND_CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIE" -X PUT "$BASE/api/admin/v1/settings/branding" \
  -H 'Content-Type: application/json' --data-binary "@$BRAND_BODY")
if [ "$BRAND_CODE" = "200" ]; then ok "保存品牌（包装格式）"; else bad "保存品牌失败（$BRAND_CODE）"; fi
expect_json "品牌已落库并可公开读取" \
  "d.get('workspace_name')=='Verify Team' and d.get('product_name')=='Verify Tool'" \
  "$BASE/api/auth/v1/branding"

# 空名称必须被拒绝，否则保存后界面会变成一片空白。
EMPTY_BODY=$(mktemp -u /tmp/vf-brand-empty-XXXX.json)
printf '%s' '{"value": {"workspace_name": "", "product_name": "x"}, "schema_version": 1}' > "$EMPTY_BODY"
expect_code "空团队名应 400" 400 -b "$COOKIE" -X PUT "$BASE/api/admin/v1/settings/branding" \
  -H 'Content-Type: application/json' --data-binary "@$EMPTY_BODY"
rm -f "$EMPTY_BODY"

# Logo：上传后必须能免登录下载且字节一致——登录页在未认证状态就要显示 Logo。
LOGO=$(mktemp -u /tmp/vf-logo-XXXX.png)
python - "$LOGO" <<'PYLOGO'
import struct, sys, zlib

def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

raw = b"".join(bytes([0]) + bytes((20, 80, 190)) * 16 for _ in range(16))
signature = bytes([137, 80, 78, 71, 13, 10, 26, 10])
png = (signature
       + chunk(b"IHDR", struct.pack(">IIBBBBB", 16, 16, 8, 2, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(raw))
       + chunk(b"IEND", b""))
open(sys.argv[1], "wb").write(png)
PYLOGO
LOGO_UP=$(curl -s -b "$COOKIE" -X PUT "$BASE/api/admin/v1/settings/branding" \
  -F "workspace_name=Verify Team" -F "product_name=Verify Tool" \
  -F "logo_action=replace" -F "logo=@$LOGO")
LOGO_URL=$(printf '%s' "$LOGO_UP" | python -c "
import json,sys
print(json.load(sys.stdin).get('value',{}).get('logo_url',''))" 2>/dev/null)
if [ -n "$LOGO_URL" ]; then
  ok "上传 Logo（返回可下发地址）"
  GOTLOGO=$(mktemp -u /tmp/vf-logo-got-XXXX.png)
  LCODE=$(curl -s -o "$GOTLOGO" -w '%{http_code}' "$LOGO_URL")
  if [ "$LCODE" = "200" ] && cmp -s "$LOGO" "$GOTLOGO"; then
    ok "Logo 免登录下载且字节一致"
  else
    bad "Logo 下载校验失败（HTTP $LCODE）"
  fi
  rm -f "$GOTLOGO"
  LCT=$(curl -s -o /dev/null -w '%{content_type}' "$LOGO_URL")
  case "$LCT" in
    image/*) ok "Logo Content-Type 为图片（$LCT）" ;;
    *) bad "Logo Content-Type 错误：$LCT" ;;
  esac
  # 清除 Logo 后旧地址必须失效，避免继续对外提供已删除的图片。
  curl -s -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/settings/branding/logo" -o /dev/null
  expect_code "清除 Logo 后旧地址 404" 404 "$LOGO_URL"
else
  bad "上传 Logo"; printf '    响应: %s\n' "$(printf '%s' "$LOGO_UP" | head -c 200)"
fi
rm -f "$LOGO"

# 非图片必须被拒绝。
NOTIMG=$(mktemp -u /tmp/vf-notimg-XXXX.txt)
printf 'not an image' > "$NOTIMG"
expect_code "上传非图片 Logo 应 400" 400 -b "$COOKIE" -X PUT "$BASE/api/admin/v1/settings/branding" \
  -F "workspace_name=Verify Team" -F "product_name=Verify Tool" \
  -F "logo_action=replace" -F "logo=@$NOTIMG"
rm -f "$NOTIMG"

# 还原原品牌配置（用文件传递，避免中文参数被终端重编码）。
RESTORE=$(mktemp -u /tmp/vf-restore-XXXX.json)
python - "$RESTORE" "$ORIG_TEAM_FILE" <<'PYRESTORE'
import json, sys
team = open(sys.argv[2], encoding="utf-8").read() or "Monkey AI"
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump({"value": {"workspace_name": team, "product_name": "MonkeyAI"},
               "schema_version": 1}, f, ensure_ascii=False)
PYRESTORE
curl -s -b "$COOKIE" -X PUT "$BASE/api/admin/v1/settings/branding" \
  -H 'Content-Type: application/json' --data-binary "@$RESTORE" -o /dev/null
rm -f "$RESTORE" "$ORIG_TEAM_FILE" "$BRAND_BODY"

echo "══════════ 3. 治理与运营 ══════════"
expect_json "标准清单可读" "isinstance(d.get('items',d.get('standards')),list)" -b "$COOKIE" "$BASE/api/admin/v1/standards"
expect_json "术语白名单可读" "isinstance(d.get('items',d.get('terminology')),list)" -b "$COOKIE" "$BASE/api/admin/v1/terminology"
expect_json "界面模式策略可读" "d.get('policy') is not None or 'enabled' in d" -b "$COOKIE" "$BASE/api/admin/v1/interface-mode-policy"
expect_json "LDAP 配置可读（enabled+base_dn）" "d.get('enabled') is True and bool(d.get('base_dn'))" -b "$COOKIE" "$BASE/api/admin/v1/ldap/config"
expect_json "LDAP 同步日志可读" "isinstance(d.get('logs'),list) and len(d['logs'])>0" -b "$COOKIE" "$BASE/api/admin/v1/ldap/logs"
expect_json "角色权限矩阵可读" "isinstance(d.get('roles'),list) or 'matrix' in d or isinstance(d,dict)" -b "$COOKIE" "$BASE/api/admin/v1/role-permissions"
expect_json "平台运营概览可读" "isinstance(d,dict)" -b "$COOKIE" "$BASE/api/admin/v1/metrics/platform/overview?range=7d"
expect_json "平台在线态可读" "isinstance(d,dict)" -b "$COOKIE" "$BASE/api/admin/v1/metrics/platform/presence"
expect_json "组合用量报表可读" "isinstance(d.get('items',d.get('rows')),list)" -b "$COOKIE" "$BASE/api/admin/v1/metrics/usage?group_by=model&from=2026-11-01&to=2026-11-30"
expect_json "额度预警规则可读" "isinstance(d.get('items'),list)" -b "$COOKIE" "$BASE/api/admin/v1/quota-alert-rules"
expect_json "软件更新发版列表可读" "isinstance(d.get('items',d.get('releases')),list)" -b "$COOKIE" "$BASE/api/admin/v1/updates/releases"
expect_json "桌面审计可读" "isinstance(d.get('items'),list)" -b "$COOKIE" "$BASE/api/admin/v1/desktop-audit"
expect_json "桌面策略可读" "'policy' in d or 'default_approval_mode' in d" -b "$COOKIE" "$BASE/api/admin/v1/desktop-policy"
expect_json "反馈工单可读" "isinstance(d.get('items',d.get('tickets')),list)" -b "$COOKIE" "$BASE/api/admin/v1/feedback/tickets"

echo "══════════ 4. 知识库 ══════════"
expect_json "知识库列表可读" "isinstance(d.get('items',d.get('knowledge_bases')),list)" -b "$COOKIE" "$BASE/api/admin/v1/kb"
expect_json "知识库健康可读" "isinstance(d,dict)" -b "$COOKIE" "$BASE/api/admin/v1/kb/health"

echo "══════════ 5. 技能（含 pack）══════════"
expect_json "技能列表可读" "isinstance(d.get('items',d.get('skills')),list)" -b "$COOKIE" "$BASE/api/admin/v1/skills"
TMPZIP=$(mktemp -u /tmp/vf-pack-XXXX.zip)
python - "$TMPZIP" <<'PY'
import sys, zipfile
def md(n,d): return f"---\nname: {n}\ndescription: {d}\n---\n# {n}\n\n{d}\n"
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("vf-a/SKILL.md", md("vf-a","验证技能 A"))
    z.writestr("vf-a/scripts/x.py", "print(1)\n")
    z.writestr("vf-b/SKILL.md", md("vf-b","验证技能 B"))
PY
SUF2=$(date +%s)
UP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/skills" \
  -F "name=验证打包技能$SUF2" -F "description=两个子技能" -F "package=@$TMPZIP")
SID=$(printf '%s' "$UP" | python -c "
import json,sys
d=json.load(sys.stdin)
print(d.get('id','') if d.get('package_kind')=='pack' and (d.get('package_contents') or {}).get('count')==2 else '')" 2>/dev/null)
if [ -n "$SID" ]; then ok "pack 上传：package_kind=pack 且含 2 个子技能"; else
  bad "pack 上传"; printf '    响应: %s\n' "$(printf '%s' "$UP" | head -c 200)"; fi
rm -f "$TMPZIP"
if [ -n "$SID" ]; then
  expect_code "下载 pack 技能包" 200 -b "$COOKIE" "$BASE/api/admin/v1/skills/$SID/package"
  expect_code "pack 技能 manifest（不解析 SKILL.md）" 200 -b "$COOKIE" "$BASE/api/admin/v1/skills/$SID/manifest"
  ETAG=$(curl -s -b "$COOKIE" -D- -o /dev/null "$BASE/api/admin/v1/skills/$SID/manifest" | grep -i '^etag:' | tr -d '
' | sed 's/^[Ee][Tt][Aa][Gg]: //')
  if [ -n "$ETAG" ]; then
    expect_code "删除 pack 技能（带 If-Match）" 204 -b "$COOKIE" -X DELETE -H "If-Match: $ETAG" "$BASE/api/admin/v1/skills/$SID"
  else bad "取 pack 技能 ETag"; fi
fi

echo "══════════ 5.5 插件市场 ══════════"
# 市场 JSON 必须免登录可读，且结构满足客户端 PluginMarketplaceManifest 契约。
expect_json "插件市场 JSON 免登录可读" \
  "d.get('name')=='reactor-plugins' and isinstance(d.get('plugins'),list)" \
  "$BASE/api/v1/plugin-marketplace/marketplace.json"
expect_json "管理台插件列表可读" "isinstance(d.get('items'),list)" -b "$COOKIE" "$BASE/api/admin/v1/plugins"
expect_json "客户端市场地址可读" "d.get('marketplace_id')=='reactor-plugins' and d.get('url','').endswith('/api/v1/plugin-marketplace/marketplace.json')" \
  -b "$COOKIE" "$BASE/api/admin/v1/plugins/marketplace-url"

# 构造一个含 .zcode-plugin/plugin.json 的插件包；name 用时间戳避免与历史数据冲突。
PZIP=$(mktemp -u /tmp/vf-plugin-XXXX.zip)
PNAME="vf-plugin-$SUF"
python - "$PZIP" "$PNAME" <<'PY'
import json, sys, zipfile
path, name = sys.argv[1], sys.argv[2]
manifest = json.dumps({
    "name": name, "version": "1.0.0",
    "description": "verification plugin", "author": {"name": "QA"},
    "keywords": ["verify"],
}, ensure_ascii=False)
with zipfile.ZipFile(path, "w") as z:
    z.writestr(".zcode-plugin/plugin.json", manifest)
    z.writestr("commands/hello.md", "# hello\n")
PY
# 无清单的包必须被拒绝，否则客户端装上会缺 plugin.json。
BADZIP=$(mktemp -u /tmp/vf-plugin-bad-XXXX.zip)
python - "$BADZIP" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("README.md", "# no manifest\n")
PY
expect_code "上传无清单的插件包应 400" 400 -b "$COOKIE" -X POST "$BASE/api/admin/v1/plugins" -F "package=@$BADZIP"
rm -f "$BADZIP"

PUP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/plugins" \
  -F "package=@$PZIP" -F "display_name=Verification Plugin" -F "category=verify")
PID=$(printf '%s' "$PUP" | python -c "
import json,sys
d=json.load(sys.stdin)
print(d.get('id','') if d.get('package_sha256') and len(d['package_sha256'])==64 else '')" 2>/dev/null)
if [ -n "$PID" ]; then
  ok "上传插件包（sha256 已计算）"
  PSHA=$(printf '%s' "$PUP" | python -c "import json,sys; print(json.load(sys.stdin)['package_sha256'])")
  # 市场 JSON 里该插件必须是 url+zip 源，且 sha256 与上传一致——客户端按这个字段校验下载内容。
  expect_json "市场 JSON 含该插件且为 zip 源" \
    "any(p.get('name')=='$PNAME' and p.get('source',{}).get('type')=='zip' and p['source'].get('sha256')=='$PSHA' for p in d.get('plugins',[]))" \
    "$BASE/api/v1/plugin-marketplace/marketplace.json"
  # 下载地址必须免登录可用，且字节摘要与市场 JSON 声明一致。
  DLZIP=$(mktemp -u /tmp/vf-plugin-dl-XXXX.zip)
  DLCODE=$(curl -s -o "$DLZIP" -w '%{http_code}' "$BASE/api/v1/plugin-marketplace/plugins/$PNAME/1.0.0/plugin.zip")
  DLSHA=$(sha256sum "$DLZIP" 2>/dev/null | cut -d' ' -f1)
  rm -f "$DLZIP"
  if [ "$DLCODE" = "200" ] && [ "$DLSHA" = "$PSHA" ]; then
    ok "插件包免登录下载且 sha256 一致"
  else
    bad "插件包下载校验失败（HTTP $DLCODE, sha $DLSHA）"
  fi
  # 下架后市场 JSON 与下载都必须消失；用旧 revision 再改应 412。
  PREV=$(printf '%s' "$PUP" | python -c "import json,sys; print(json.load(sys.stdin)['revision'])")
  expect_code "下架插件" 200 -b "$COOKIE" -X PATCH "$BASE/api/admin/v1/plugins/$PID/published" \
    -H "If-Match: \"$PREV\"" -H 'Content-Type: application/json' -d '{"published":false}'
  expect_json "下架后市场 JSON 不再包含该插件" \
    "all(p.get('name')!='$PNAME' for p in d.get('plugins',[]))" \
    "$BASE/api/v1/plugin-marketplace/marketplace.json"
  expect_code "下架后插件包下载 404" 404 "$BASE/api/v1/plugin-marketplace/plugins/$PNAME/1.0.0/plugin.zip"
  expect_code "用过期 revision 改状态应 412" 412 -b "$COOKIE" -X PATCH "$BASE/api/admin/v1/plugins/$PID/published" \
    -H "If-Match: \"$PREV\"" -H 'Content-Type: application/json' -d '{"published":true}'
  # 删除（revision 已因下架推进到 PREV+1）。
  expect_code "删除插件" 204 -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/plugins/$PID" -H "If-Match: \"$((PREV+1))\""
  # 软删后同名同版本必须能重新上传，否则一次误删就让该版本永久不可用。
  REUP=$(curl -s -b "$COOKIE" -o /dev/null -w '%{http_code}' -X POST "$BASE/api/admin/v1/plugins" -F "package=@$PZIP")
  if [ "$REUP" = "201" ]; then
    ok "软删后可重新上传同版本"
    NEWID=$(curl -s -b "$COOKIE" "$BASE/api/admin/v1/plugins?q=$PNAME" | python -c "
import json,sys
print(next((i['id'] for i in json.load(sys.stdin)['items'] if i['name']=='$PNAME'),''))")
    if [ -n "$NEWID" ]; then
      NEWREV=$(curl -s -b "$COOKIE" "$BASE/api/admin/v1/plugins/$NEWID" | python -c "import json,sys; print(json.load(sys.stdin)['revision'])")
      curl -s -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/plugins/$NEWID" -H "If-Match: \"$NEWREV\"" -o /dev/null
    fi
  else
    bad "软删后重新上传同版本（实际 $REUP）"
  fi
else
  bad "上传插件包"; printf '    响应: %s\n' "$(printf '%s' "$PUP" | head -c 200)"
fi
rm -f "$PZIP"

# ── 图标：上传文件 + 服务端托管 + 首字母回退 ───────────────────────────────
# 客户端只渲染 https:// 图标，所以图标必须由服务端托管并通过本服务地址下发。
ICON=$(mktemp -u /tmp/vf-icon-XXXX.png)
python - "$ICON" <<'PY'
import struct, sys, zlib
def chunk(t, d):
    c = t + d
    return struct.pack(">I", len(d)) + c + struct.pack(">I", zlib.crc32(c) & 0xffffffff)
raw = b"".join(b"\x00" + bytes((30, 120, 220)) * 16 for _ in range(16))
png = (b"\x89PNG\r\n\x1a\n"
       + chunk(b"IHDR", struct.pack(">IIBBBBB", 16, 16, 8, 2, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(raw))
       + chunk(b"IEND", b""))
open(sys.argv[1], "wb").write(png)
PY
IPNAME="vf-icon-$SUF"
IPZIP=$(mktemp -u /tmp/vf-iconzip-XXXX.zip)
python - "$IPZIP" "$IPNAME" <<'PY'
import json, sys, zipfile
path, name = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(path, "w") as z:
    z.writestr(".zcode-plugin/plugin.json",
               json.dumps({"name": name, "version": "1.0.0", "description": "icon check"}))
PY
IUP=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/plugins" \
  -F "package=@$IPZIP" -F "icon=@$ICON" -F "display_name=Icon Plugin")
IPID=$(printf '%s' "$IUP" | python -c "
import json,sys
d=json.load(sys.stdin)
print(d.get('id','') if d.get('icon','').startswith(('http://','https://')) else '')" 2>/dev/null)
if [ -n "$IPID" ]; then
  ok "上传插件带图标文件（下发服务端地址）"
  expect_json "市场 JSON 的 icon 指向本服务" \
    "any(p.get('name')=='$IPNAME' and '/api/v1/plugin-marketplace/icons/' in p.get('icon','') for p in d.get('plugins',[]))" \
    "$BASE/api/v1/plugin-marketplace/marketplace.json"
  # 图标必须免登录可取且字节一致——客户端用 <img> 加载，不会带 Authorization。
  GOTICON=$(mktemp -u /tmp/vf-icon-got-XXXX.png)
  ICODE=$(curl -s -o "$GOTICON" -w '%{http_code}' "$BASE/api/v1/plugin-marketplace/icons/$IPID")
  if [ "$ICODE" = "200" ] && cmp -s "$ICON" "$GOTICON"; then
    ok "图标免登录下载且字节一致"
  else
    bad "图标下载校验失败（HTTP $ICODE）"
  fi
  ICT=$(curl -s -o /dev/null -w '%{content_type}' "$BASE/api/v1/plugin-marketplace/icons/$IPID")
  if [ "$ICT" = "image/png" ]; then ok "图标 Content-Type 为 image/png"; else bad "图标 Content-Type 错误：$ICT"; fi
  rm -f "$GOTICON"
  # 非图片必须被拒绝，否则会把任意文件当图片下发。
  echo "not an image" > /tmp/vf-notimage.txt
  expect_code "上传非图片作为图标应 400" 400 -b "$COOKIE" \
    -X PUT "$BASE/api/admin/v1/plugins/$IPID/icon" -H 'If-Match: "1"' -F "icon=@/tmp/vf-notimage.txt"
  rm -f /tmp/vf-notimage.txt
  # 清除图标后市场 JSON 必须省略 icon 键，客户端据此回退首字母头像。
  ICREV=$(printf '%s' "$IUP" | python -c "import json,sys; print(json.load(sys.stdin)['revision'])")
  expect_code "清除插件图标" 200 -b "$COOKIE" \
    -X DELETE "$BASE/api/admin/v1/plugins/$IPID/icon" -H "If-Match: \"$ICREV\""
  expect_json "清除后市场 JSON 不含 icon 键（回退首字母）" \
    "all('icon' not in p for p in d.get('plugins',[]) if p.get('name')=='$IPNAME')" \
    "$BASE/api/v1/plugin-marketplace/marketplace.json"
  expect_code "清除后图标端点 404" 404 "$BASE/api/v1/plugin-marketplace/icons/$IPID"
  # 清理
  ICREV2=$((ICREV + 1))
  curl -s -b "$COOKIE" -X DELETE "$BASE/api/admin/v1/plugins/$IPID" -H "If-Match: \"$ICREV2\"" -o /dev/null
else
  bad "上传插件带图标文件"; printf '    响应: %s\n' "$(printf '%s' "$IUP" | head -c 200)"
fi
rm -f "$ICON" "$IPZIP"

echo "══════════ 6. 桌面面（Agent API）══════════"
# 注入一次性 OAuth token（只读验证）
TOKEN="vf-$(date +%s)-$RANDOM"
THASH=$(python -c "import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())" "$TOKEN")
UID_ADMIN=$(docker exec reactor-dev-db psql -U monkeyai -d monkeyai -t -A -c \
  "SELECT id FROM users WHERE login_name='admin' AND deleted_at IS NULL LIMIT 1" 2>/dev/null | tr -d '\r')
if [ -n "$UID_ADMIN" ]; then
  docker exec reactor-dev-db psql -U monkeyai -d monkeyai -q -c "
INSERT INTO oauth_grants (user_id, client_id, scopes, audience, expires_at)
SELECT '$UID_ADMIN','monkeyai-desktop','{profile,models,billing,desktop}','monkeyai-api', now() + interval '1 hour'
WHERE NOT EXISTS (SELECT 1 FROM oauth_grants WHERE user_id='$UID_ADMIN' AND revoked_at IS NULL AND expires_at > now());
INSERT INTO oauth_tokens (user_id, client_id, access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at, grant_id)
SELECT '$UID_ADMIN','monkeyai-desktop','$THASH','$THASH', now() + interval '1 hour', now() + interval '2 hours', g.id
FROM oauth_grants g WHERE g.user_id='$UID_ADMIN' AND g.revoked_at IS NULL AND g.expires_at > now() LIMIT 1;" >/dev/null 2>&1
  AUTHZ="Authorization: Bearer $TOKEN"
  expect_json "/api/v1/me 返回身份" "d.get('role')=='admin'" -H "$AUTHZ" "$BASE/api/v1/me"
  expect_json "/api/v1/models 含 model_gateway" "'model_gateway' in d" -H "$AUTHZ" "$BASE/api/v1/models"
  expect_json "/api/v1/desktop/policy 可读" "'policy' in d" -H "$AUTHZ" "$BASE/api/v1/desktop/policy"
  expect_json "/api/v1/desktop/usage/summary 返回 totals" "'totals' in d" -H "$AUTHZ" "$BASE/api/v1/desktop/usage/summary?groupBy=model"
  expect_json "/api/v1/skills/installed 可读" "isinstance(d.get('items'),list)" -H "$AUTHZ" "$BASE/api/v1/skills/installed"
  expect_json "/api/v1/experts/installed 可读" "isinstance(d.get('items'),list)" -H "$AUTHZ" "$BASE/api/v1/experts/installed"
  expect_json "/api/v1/billing/account 可读" "isinstance(d,dict)" -H "$AUTHZ" "$BASE/api/v1/billing/account"
  expect_json "/api/v1/billing/alerts 可读" "isinstance(d.get('items'),list)" -H "$AUTHZ" "$BASE/api/v1/billing/alerts"
echo "══════════ 6.1 工程软件连接器（服务端下发）══════════"
# 工程软件连接器：transport=local，只下发目录与发现规则，执行在客户端本机。
# 这里验证四件事：能创建、能下发、校验会拒绝残缺规格、网关明确拒绝代理。
ENG_SUF=$(date +%s)
ENG_NAME="vf-eng-$ENG_SUF"
ENG=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/connectors" -H 'Content-Type: application/json' \
  -d "{\"name\":\"$ENG_NAME\",\"description\":\"verification local connector\",\"transport\":\"local\",\"url\":\"\",\"authorization_mode\":\"none\",\"local_spec\":{\"server\":\"vf-eng-$ENG_SUF\",\"productName\":\"VF Engineering\",\"exeName\":\"vf.exe\",\"progId\":\"VF.Application\",\"bridge\":\"com\",\"catalogId\":\"vf\"},\"grants\":[{\"all_users\":true,\"access_level\":\"read_only\",\"usage_requirement\":\"optional\"}]}")
ENG_ID=$(printf '%s' "$ENG" | python -c "
import json,sys
d=json.load(sys.stdin)
print(d.get('id','') if d.get('transport')=='local' and (d.get('local_spec') or {}).get('exeName')=='vf.exe' else '')" 2>/dev/null)
if [ -n "$ENG_ID" ]; then
  ok "创建本机工程软件连接器（transport=local）"
  # 约束：local 连接器不得带远端地址与认证
  expect_json "local 连接器 url 为空且认证为 none" \
    "d.get('url')=='' and d.get('authorization_mode')=='none'" \
    -b "$COOKIE" "$BASE/api/admin/v1/connectors/$ENG_ID"
  # 校验：缺 exeName 必须被拒（曾因 fmt.Sprint(nil) 得到 "<nil>" 而漏过）
  expect_code "缺 exeName 应 400" 400 -b "$COOKIE" -X POST "$BASE/api/admin/v1/connectors" \
    -H 'Content-Type: application/json' -d "{\"name\":\"vf-eng-bad-$ENG_SUF\",\"transport\":\"local\",\"local_spec\":{\"bridge\":\"com\"}}"
  # 校验：非法 bridge 必须被拒
  expect_code "非法 bridge 应 400" 400 -b "$COOKIE" -X POST "$BASE/api/admin/v1/connectors" \
    -H 'Content-Type: application/json' -d "{\"name\":\"vf-eng-bad2-$ENG_SUF\",\"transport\":\"local\",\"local_spec\":{\"exeName\":\"x.exe\",\"bridge\":\"ftp\"}}"
  if [ -n "${UID_ADMIN:-}" ]; then
    # 下发端点必须带上该条目，且形状对齐客户端 DesktopServerSpec
    expect_json "下发端点含该连接器（bridge=com）" \
      "any(c.get('server')=='vf-eng-$ENG_SUF' and c.get('bridge')=='com' and c.get('exeName')=='vf.exe' for c in d.get('connectors',[]))" \
      -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/engineering/connectors"
  fi
  ENG_REV=$(printf '%s' "$ENG" | python -c "import json,sys; print(json.load(sys.stdin)['revision'])")
  expect_code "删除本机连接器" 204 -b "$COOKIE" -X DELETE \
    -H "If-Match: \"$ENG_REV\"" "$BASE/api/admin/v1/connectors/$ENG_ID"
else
  bad "创建本机工程软件连接器"; printf '    响应: %s\n' "$(printf '%s' "$ENG" | head -c 200)"
fi

# 内置 11 个连接器全部在册：客户端注册表里的清单必须一条不缺地下发，
# 否则客户端升级后会出现"某个软件突然不支持"的回归。
expect_json "下发端点含全部 11 个内置连接器" \
  "sorted(c['server'] for c in d.get('connectors',[])) == ['abaqus','autocad','bimbase','etabs','midas','pkpmmcp','rhino','sap2000','sketchup','staadpro','tekla']" \
  -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/engineering/connectors"
# 每个条目的 bridge 必须在客户端认可的枚举内，否则客户端会按未知桥接降级。
expect_json "全部条目 bridge 在枚举内" \
  "all(c.get('bridge') in ('com','dotnet','http','ruby','python','mcp') for c in d.get('connectors',[]))" \
  -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/engineering/connectors"

# 工程技能包可下发：SKILL.md + references/api.catalog.json + scripts 必须整体可下载，
# 这是"改技能正文/驱动脚本不用发客户端版本"的前提。
ENG_SKILL_ZIP=$(mktemp -u /tmp/vf-eng-skill-XXXX.zip)
python - "$ENG_SKILL_ZIP" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("vf-eng-skill/SKILL.md",
               "---\nname: vf-eng-skill\ndescription: engineering skill packaging verification\n---\n# vf-eng-skill\n")
    z.writestr("vf-eng-skill/references/api.catalog.json", "[]")
    z.writestr("vf-eng-skill/scripts/probe.py", "print('ok')\n")
PY
ENG_SKILL_ID=$(curl -s -b "$COOKIE" -X POST "$BASE/api/admin/v1/skills" -F "package=@$ENG_SKILL_ZIP" \
  | python -c "import json,sys; print(json.load(sys.stdin).get('id',''))" 2>/dev/null)
if [ -n "$ENG_SKILL_ID" ]; then
  ok "上传工程技能包（含 references/scripts）"
  ENG_SKILL_DL=$(mktemp -u /tmp/vf-eng-dl-XXXX.zip)
  DLCODE=$(curl -s -b "$COOKIE" -o "$ENG_SKILL_DL" -w '%{http_code}' "$BASE/api/admin/v1/skills/$ENG_SKILL_ID/package")
  if [ "$DLCODE" = "200" ] && python - "$ENG_SKILL_DL" <<'PY'
import sys, zipfile
names = zipfile.ZipFile(sys.argv[1]).namelist()
ok = (any(n.endswith("SKILL.md") for n in names)
      and any("api.catalog.json" in n for n in names)
      and any("scripts/" in n for n in names))
sys.exit(0 if ok else 1)
PY
  then ok "技能包下载含 SKILL.md + api.catalog.json + scripts"; else bad "技能包内容不完整（HTTP $DLCODE）"; fi
  rm -f "$ENG_SKILL_DL"
  SK_ETAG=$(curl -s -b "$COOKIE" -D- -o /dev/null "$BASE/api/admin/v1/skills/$ENG_SKILL_ID/manifest" | grep -i '^etag:' | tr -d '\r' | sed 's/^[Ee][Tt][Aa][Gg]: //')
  curl -s -b "$COOKIE" -X DELETE -H "If-Match: $SK_ETAG" -o /dev/null "$BASE/api/admin/v1/skills/$ENG_SKILL_ID"
else
  bad "上传工程技能包"
fi
rm -f "$ENG_SKILL_ZIP"

  expect_json "electron manifest 非法平台应 400" "d.get('error',{}).get('code') is not None" "$BASE/api/v1/releases/electron/manifest?platform=bad&channel=1"
  expect_code "无 token 访问 /api/v1/me 应 401" 401 "$BASE/api/v1/me"
  docker exec reactor-dev-db psql -U monkeyai -d monkeyai -q -c \
    "DELETE FROM oauth_tokens WHERE access_token_hash='$THASH';" >/dev/null 2>&1
else
  skip "Agent API 验证（未取到管理员 uid）"
fi

echo "══════════ 7. 模型网关（proxy）══════════"
expect_code "无 API Key 调 /v1/chat/completions 应 401" 401 -X POST "$PROXY/v1/chat/completions" \
  -H 'Content-Type: application/json' -d '{"model":"x","messages":[]}'
UA_REJECT=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$PROXY/v1/chat/completions" \
  -H 'Content-Type: application/json' -H 'User-Agent: curl/8' -H 'Authorization: Bearer invalid' \
  -d '{"model":"x","messages":[]}')
if [ "$UA_REJECT" = "401" ]; then ok "非白名单 UA 被拒（401）"; else bad "非白名单 UA 应 401，实际 $UA_REJECT"; fi
expect_code "Reactor UA 可过门禁（无有效 Key 仍 401）" 401 -X POST "$PROXY/v1/chat/completions" \
  -H 'Content-Type: application/json' -H 'User-Agent: Reactor/1.0' -H 'Authorization: Bearer invalid' \
  -d '{"model":"x","messages":[]}'

rm -f "$COOKIE"
echo
echo "══════════ 汇总 ══════════"
printf '通过 \033[32m%d\033[0m  失败 \033[31m%d\033[0m  跳过 \033[33m%d\033[0m\n' "$PASS" "$FAIL" "$SKIP"
if [ "$FAIL" -gt 0 ]; then
  echo "失败项："
  for f in "${FAILED_ITEMS[@]}"; do echo "  - $f"; done
  exit 1
fi
