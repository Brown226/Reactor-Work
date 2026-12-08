# DOCX Skill — Environment Setup Guide

## Python interpreter selection

Run Python scripts and package installation with `"$(command -v zcode-python || command -v python3)"`. This selects the preinstalled entry when available and otherwise the existing system Python.

If neither the preinstalled entry nor a system Python is available and `ZCODE_PREINSTALLED_TOOLS_AVAILABLE` is set, stop before running a Python script or any setup installer. Explain: “预装版本未就绪或已关闭，请在 帮助 → 预装工具 中查看” (the preinstalled version is not ready or is disabled; check **Help → Preinstalled tools**). Let the user choose waiting, enabling Python, or installing system Python. Without that variable, keep the existing installation guidance.

After the user chooses system installation, run the Python installation command from [Manual Install by Platform](#manual-install-by-platform) directly; do not rerun the setup preflight while Python is still missing. Make the installed interpreter visible to the current shell, then repeat interpreter selection and continue setup. No environment override is needed.

If the selected preinstalled Python cannot run or its package installation fails, stop this step and explain the cause. Ask the user to choose either their own Python for this step (including any package installation into that Python) or turning off Python in **Help → Preinstalled tools**. Do not switch interpreters automatically after a failure. Errors in the document or script itself follow the existing troubleshooting route.

## LibreOffice availability

Use this section when the unified launcher finds no usable installation.

First run `"$(command -v zcode-python || command -v python3)" "$DOCX_SKILL_DIR/../../scripts/zcode_libreoffice.py" check`. The launcher discovers the preinstalled entry (`ZCODE_LIBREOFFICE_PATH` / `ZCODE_SKILL_ENGINE_ROOT`) on PATH.

**If no engine resolves, stop here.** This is an isolated intranet: public mirrors, `brew`, `apt`, `winget` and `choco` are unreachable or blocked, so there is nothing to install from. Report the missing engine and continue without PDF export or rendered visual checks — do not substitute Word/WPS/Pages, and do not claim a render succeeded. Ask IT to provide the preinstalled engine if PDF output is mandatory.


This document contains full platform-specific instructions for setting up the DOCX skill environment.
The model should read this file when first-time setup is needed.

---

## Step 1: Platform Detection

Detect the OS and set core variables:

### macOS / Linux (bash/zsh)

```bash
OS="$(uname -s)"   # Darwin = macOS, Linux = Linux
ARCH="$(uname -m)" # x86_64 or arm64

DOCX_SKILL_DIR="<skill_directory>"
export DOCX_SKILL_DIR
```

### Windows (PowerShell, Win10/Win11)

```powershell
$WinVer = [System.Environment]::OSVersion.Version
$Arch   = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture

$env:DOCX_SKILL_DIR = "<skill_directory>"
```

---

## Step 2: Dependency Check & Install

Run the platform-appropriate setup script:

| Platform | Command |
|----------|---------|
| macOS / Linux | `bash "$DOCX_SKILL_DIR/env_setup/setup_mac_linux.sh"` |
| Windows | `powershell -ExecutionPolicy Bypass -File "$env:DOCX_SKILL_DIR\env_setup\setup_windows.ps1"` |

### Required Dependencies

| Category | Package | Purpose |
|----------|---------|---------|
| Runtime | Node.js + npm | DOCX generation (docx-js) |
| npm pkg | docx | Word document creation library |
| Runtime | Python 3 + pip | Post-processing scripts |
| Python pkg | defusedxml | Safe XML parsing for validation |
| Provisioned by deployment | LibreOffice | `.doc`→`.docx`, DOCX→PDF, visual verification — never downloaded; do not swap in local Word/WPS/Pages |
| Font | CJK fonts | Chinese text in documents — provisioned with the app |

### Manual Install by Platform

#### macOS

```bash
brew install node python3
npm install -g docx
"$(command -v zcode-python || command -v python3)" -m pip install defusedxml
# LibreOffice is provisioned by the deployment; never install it here.
```

#### Linux (Debian/Ubuntu)

```bash
sudo apt install nodejs npm python3 python3-pip
npm install -g docx
"$(command -v zcode-python || command -v python3)" -m pip install defusedxml
# LibreOffice is provisioned by the deployment; never install it here.
```

#### Windows (PowerShell)

```powershell
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.11
npm install -g docx
$PY = Get-Command zcode-python -ErrorAction SilentlyContinue
if (-not $PY) { $PY = Get-Command python3, python, py -ErrorAction SilentlyContinue | Select-Object -First 1 }
& $PY.Source -m pip install defusedxml
# LibreOffice is provisioned by the deployment; never install it here.
```

Alternative Windows package managers:
- `choco install nodejs-lts python3`
- `scoop install nodejs-lts python`

---

## Step 3: Font Installation

Fonts are downloaded individually from CDN on first setup.

- **CDN base**: `https://z-cdn.chatglm.cn/office-skill/fonts/`
- **Font list**: `env_setup/font_list.txt` (78 fonts, one relative path per line)
- **Marker file**: `.office-skill-fonts-installed` in the user font directory prevents re-download
- Special characters in filenames (e.g., `[`, `]`) are URL-encoded automatically by the setup script

The setup scripts read `font_list.txt`, check which fonts are already installed, and download only the missing ones. Each font is saved flat (filename only) to the user font directory.

### CDN Directory Structure (78 fonts)

| Directory | Count | Description |
|-----------|-------|-------------|
| `truetype/lxgw-wenkai/` | 6 | LXGW WenKai — Chinese handwriting style |
| `truetype/noto-serif-sc/` | 9 | Noto Serif SC — Chinese serif (variable + 8 static weights) |
| `chinese/` | 14 | Noto Sans SC, Sarasa Mono SC, Liberation fallbacks |
| `dejavu/` | 8 | DejaVu Sans/Serif/Mono — Latin/symbol fallback |
| `emoji/` | 1 | Noto Color Emoji |
| `english/` | 12 | Tinos, Carlito, Calibri |
| `freefont/` | 12 | FreeSans/FreeSerif/FreeMono — open-source fallback |
| `liberation/` | 12 | Liberation Sans/Serif/Mono — MS-metric-compatible |
| `libreoffice/` | 1 | OpenSymbol |
| `noto/` | 1 | Noto Color Emoji (duplicate) |
| `wqy/` | 1 | WenQuanYi Zen Hei — CJK fallback |
| *(root)* | 1 | Japanese Gothic |

### Install Targets by Platform

| Platform | User Font Directory |
|----------|-------------------|
| macOS | `~/Library/Fonts/` |
| Linux | `~/.local/share/fonts/` (then run `fc-cache -f`) |
| Windows | `%LOCALAPPDATA%\Microsoft\Windows\Fonts` (per-user, no admin) |

### Manual Font Installation

If CDN is unreachable, download fonts manually. Example:

```bash
# Download a single font
curl -fSLO "https://z-cdn.chatglm.cn/office-skill/fonts/chinese/NotoSansSC%5Bwght%5D.ttf"
# Copy to user font dir
cp "NotoSansSC[wght].ttf" ~/Library/Fonts/   # macOS
```

Or download all fonts listed in `font_list.txt`:

```bash
while read f; do
    encoded=$(echo "$f" | sed 's/\[/%5B/g; s/\]/%5D/g')
    curl -fSLO "https://z-cdn.chatglm.cn/office-skill/fonts/$encoded"
done < env_setup/font_list.txt
```

### Post-Install Variable

After font installation, `FONT_DIR` points to the user font directory:

| Platform | FONT_DIR |
|----------|----------------|
| macOS | `~/Library/Fonts` |
| Linux | `~/.local/share/fonts` |
| Windows | `%LOCALAPPDATA%\Microsoft\Windows\Fonts` |

---

## Package installs are blocked

This is an isolated intranet. `npm install`, `pip install` and public mirrors (npmmirror, Tsinghua
TUNA) are unreachable or blocked by policy, so no package can be fetched.

All DOCX dependencies — Node.js, the `docx` library, Python, `defusedxml`, LibreOffice, Poppler and
CJK fonts — are provisioned with the app. If a module turns out to be missing, report it instead of
trying to install it.

### Installer downloads

Public mirrors are **unreachable in this deployment** (isolated intranet). Node.js, Python and
LibreOffice are provisioned with the app; do not fetch installers.

---

## LibreOffice — provisioned by the deployment

LibreOffice ships with the app. Resolve it in this order and stop at the first hit:

1. `ZCODE_LIBREOFFICE_PATH` — the exact binary the deployment provisioned.
2. `ZCODE_SKILL_ENGINE_ROOT` — engine root; the binary is under its `libreoffice`/`program` dir.
3. `"$(command -v zcode-python || command -v python3)" "$DOCX_SKILL_DIR/../../scripts/zcode_libreoffice.py" check`

**If none resolves, stop.** This is an isolated intranet: the Tsinghua TUNA mirror, the official
libreoffice.org download, `brew`, `apt`, `winget` and `choco` are unreachable or blocked. There is
no install path — report the missing engine, skip PDF export and rendered visual checks, and ask IT
to provide the preinstalled engine if PDF output is mandatory.

Never substitute Word/WPS/Pages, and never claim a render or visual check succeeded when no engine
ran.

---

## Where LibreOffice comes from

The deployment provisions LibreOffice; there is nothing to install. The engine root is exposed as
`ZCODE_SKILL_ENGINE_ROOT` and the binary as `ZCODE_LIBREOFFICE_PATH`. `scripts/zcode_libreoffice.py`
resolves both, plus the platform default install locations as a last resort.

Probe only (never install):

```bash
"$(command -v zcode-python || command -v python3)" "$DOCX_SKILL_DIR/../../scripts/zcode_libreoffice.py" check
```

```powershell
$PY = Get-Command zcode-python -ErrorAction SilentlyContinue
if (-not $PY) { $PY = Get-Command python3, python, py -ErrorAction SilentlyContinue | Select-Object -First 1 }
& $PY.Source "$env:DOCX_SKILL_DIR/../../scripts/zcode_libreoffice.py" check
```

If the check reports no engine, PDF export and rendered visual verification are unavailable. Report
that to the user, skip those steps, and continue with creation/editing. Do not download LibreOffice,
do not run `brew`/`apt`/`winget`/`choco`, and do not substitute Word/WPS/Pages.
