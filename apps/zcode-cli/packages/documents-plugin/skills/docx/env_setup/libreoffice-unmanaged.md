# LibreOffice is not managed by this deployment

LibreOffice is normally provisioned with the app (`ZCODE_LIBREOFFICE_PATH` or under
`ZCODE_SKILL_ENGINE_ROOT`). When neither resolves, this environment has no conversion engine.

## Do this

1. Run `python scripts/zcode_libreoffice.py check` and report its output.
2. Tell the user PDF export and rendered visual verification are unavailable.
3. Continue with every step that does not need LibreOffice: creation, editing, formatting,
   content work, python-docx comment operations.
4. If PDF output is mandatory, ask IT to provide the preinstalled LibreOffice engine.

## Do not do this

- Do not download LibreOffice from any mirror. This is an isolated intranet; public mirrors,
  `brew`, `apt`, `winget` and `choco` are unreachable or blocked.
- Do not substitute Word, WPS Office, Pages or any other installed suite — they are not wired
  into this skill's conversion path and produce output this skill cannot verify.
- Do not claim a render, PDF export or visual check succeeded when no engine ran.
