# Route: Edit Existing Document

## Step -1: Prefer the WordCraft engine

Command-level editing beats hand-editing OOXML: it keeps numbering, styles, fields, sections and
image anchors intact, and it records real tracked changes so the user can review what changed.
Check for the engine first — `wordcraft-cli` ships with the **Windows** desktop app only.

```bash
# Resolution order: ZCODE_WORDCRAFT_CLI_PATH → <resources>/tools/wordcraft → bundled-tools/win32-x64/wordcraft
wordcraft-cli --version    # "wordcraft-cli 0.18.1" means the fast path is available
```

If it prints a version, use the engine workflow below and **skip Steps 0–8**. If the command is
missing (`command not found`), fall back to the OOXML surgery workflow starting at Step 0 — and tell
the user that fidelity may drop, because that path re-packs the archive by hand.

### Engine workflow

Write one script file, then run it once. Every command id and param shape is verified against
v0.18.1; use `wordcraft-cli commands --json` if you need to look up more.

```json
{
  "file": "input.docx",
  "commands": [
    { "command": "file.setAuthor", "params": { "name": "Reactor AI" } },
    { "command": "review.trackChanges", "params": { "value": true } },
    { "command": "select.text", "params": { "text": "12 percent" } },
    { "command": "text.insert", "params": { "text": "15 percent" } },
    { "command": "review.newComment", "params": { "text": "Updated to the latest figures." } }
  ],
  "save": ["report_updated.docx"]
}
```

```bash
wordcraft-cli run --script edit.json          # relative paths resolve against the script's folder
```

Output path rules are unchanged from this route: `save` points at `<stem>_updated.docx` by default
and never at the input. Only when the user explicitly asks to edit their own file, copy it to
`<stem>_backup.docx` first and then point `save` at the original path.

Useful commands for this route (params verified):

| Need | Command |
| --- | --- |
| Read structure before editing | `wordcraft-cli inspect input.docx` (blocks, styles, runs, tables, comments) |
| Set revision author | `file.setAuthor {"name": "..."}` |
| Turn revisions on | `review.trackChanges {"value": true}` |
| Select text to replace | `select.text {"text": "...", "occurrence"?: n}` |
| Replace the selection | `text.insert {"text": "..."}` |
| Add a comment | `review.newComment {"text": "..."}` |
| Inspect after saving | `wordcraft-cli inspect report_updated.docx` |
| Visual check | `wordcraft-cli render report_updated.docx page1.png --page 1` |
| Strict PDF | `wordcraft-cli convert report_updated.docx out.pdf --strict` |

`convert --strict` writes nothing and exits 3 when a glyph cannot be drawn or a picture is missing,
with a one-line JSON report on stderr. Use it whenever the PDF is a deliverable; the LibreOffice
path in Step 5 can silently emit an incomplete PDF.

> 🔴 **Scope:** WordCraft handles `.docx` (and reads `.doc`/`.odt`/`.rtf`). It has **no** spreadsheet
> or presentation editing. For `.xlsx` / `.pptx` stop here and use the `xlsx` / `pptx` skills — never
> route them through this engine.

## Fallback Workflow (OOXML surgery — only when the engine is unavailable)

```
1. Receive .docx (or .doc → convert)
2. Unpack → working directory
3. Analyze structure (document.xml, styles.xml)
4. Plan changes → batch by type
5. OUTPUT → By default pack to a NEW sibling file (`<stem>_updated.docx`),
            never touch the input; overwrite in place ONLY if the user explicitly
            asks to edit their own file — then first copy it to `<stem>_backup.docx`
            next to it (never /tmp)
6. Implement via Document library (Python)
7. Pack → <stem>_updated.docx
8. Verify (pandoc or visual)
```

> **Decide the output path BEFORE you modify anything.** The unpack step in Step 1 copies content out
> of the input, so the input itself stays intact — but the pack step in Step 7 will silently clobber
> whatever path you name. Never pass the user's original path to `zip`.

## Step 0: Format Conversion

```bash
# .doc → .docx
libreoffice --headless --convert-to docx input.doc
```

> 🔴 **If `libreoffice` is not installed, you MUST install it — do not substitute.** Using Word, WPS,
> or Pages *instead of* installing is forbidden, and a large download is **not** a reason to skip it.
> Required: explain the necessity to the user (only engine that converts legacy `.doc` while
> preserving styles and layout), tell them the package is large, then install it **from the Tsinghua TUNA mirror** (`https://mirrors.tuna.tsinghua.edu.cn/libreoffice/libreoffice/stable/26.8.0/`, or the newest version under `.../libreoffice/stable/`; package-manager commands are the fallback). Only after an
> install attempt has actually **failed** may you use another program. **No install attempt = no
> substitute program.** See the HARD REQUIREMENT block in `SKILL.md`.

## Step 1: Unpack

```bash
IN="input.docx"; STEM="${IN%.docx}"     # deliverable will be "${STEM}_updated.docx"
mkdir -p work_dir && cd work_dir && unzip "../$IN"
```

Key files: `word/document.xml` (content), `word/styles.xml` (styles), `word/numbering.xml` (lists), `word/media/` (images), `[Content_Types].xml`, `word/_rels/document.xml.rels`

## Step 2: Plan Changes

Group changes into batches, process in order:

1. **Structural** — Add/remove sections, reorder paragraphs
2. **Style** — Font, size, color modifications
3. **Text** — Find/replace, fix typos
4. **Table** — Add/remove rows/columns, update data
5. **Image** — Replace/add images

## Step 3: Implement

Load `references/ooxml.md` for the full Document library API. Key patterns:

```python
from scripts.document import Document

doc = Document('work_dir')

# Text replacement with tracked changes
node = doc["word/document.xml"].get_node(tag="w:r", contains="old text")
rpr = tags[0].toxml() if (tags := node.getElementsByTagName("w:rPr")) else ""
replacement = f'<w:del><w:r>{rpr}<w:delText>old text</w:delText></w:r></w:del><w:ins><w:r>{rpr}<w:t>new text</w:t></w:r></w:ins>'
doc["word/document.xml"].replace_node(node, replacement)

doc.save()
```

## Step 4: Pack

```bash
# Pack to a NEW sibling file — never to the user's original path
cd work_dir && zip -r "../${STEM}_updated.docx" . -x ".*"
```

## Step 5: Verify

```bash
pandoc "${STEM}_updated.docx" -t plain -o /dev/stdout | head -50
# or visual
libreoffice --headless --convert-to pdf "${STEM}_updated.docx"
```

> 🔴 **LibreOffice missing? You MUST install it — do not substitute.** Explain its necessity, say the
> package is large (not a reason to skip), then install it **from the Tsinghua TUNA mirror** (`https://mirrors.tuna.tsinghua.edu.cn/libreoffice/libreoffice/stable/26.8.0/`, or the newest version under `.../libreoffice/stable/`; package-manager commands are the fallback). Word/WPS is permitted **only** after an
> install attempt has failed. **No install attempt = no substitute program.** See `SKILL.md`.

---

## Template Matching Workflow

When user says "use this format" or provides a template:

1. Unpack template, extract `styles.xml`, `numbering.xml`
2. Analyze font/size/spacing/margins
3. Copy `styles.xml` into target document
4. Match heading hierarchy and spacing

## Multi-File Merge

1. Use first document as base
2. Extract content from additional documents
3. Insert with page breaks between sections
4. Merge styles (prefer base document's)
5. Re-number figures/tables sequentially

## Redlining (Tracked Changes) — Default for Revisions

When user asks for revisions, **default to tracked changes** so they can review:

```python
doc = Document('work_dir', track_revisions=True)
# ... make changes using replace_node with <w:del>/<w:ins>
doc.save()
```

Ask user if they want clean output or tracked changes only if ambiguous.

## Common Operations Quick Reference

| Operation | Approach |
|-----------|----------|
| Replace text | `get_node` + `replace_node` with tracked changes |
| Change font | Modify `<w:rFonts>` in run properties |
| Add paragraph | `insert_after` with `<w:p>` element |
| Delete paragraph | `suggest_deletion` on `<w:p>` |
| Add table row | Clone `<w:tr>`, modify cells |
| Update header | Edit `word/headerN.xml` |
| Change margins | Edit `<w:pgMar>` in `<w:sectPr>` |
| Add image | See `references/ooxml.md` image insertion pattern |
| Add comment | `doc.add_comment(start, end, text)` |
