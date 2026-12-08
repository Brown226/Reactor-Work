# LibreOffice is not managed by this deployment

LibreOffice is normally provisioned with the app (`ZCODE_LIBREOFFICE_PATH` or under
`ZCODE_SKILL_ENGINE_ROOT`). When neither resolves, this environment has no conversion engine.

## Do this

1. Run the skill's launcher check (`zcode_libreoffice.py check` for Office skills) and report it.
2. Tell the user that the conversion steps this engine provides are unavailable.
3. Continue with every step that does not need LibreOffice.
4. If the converted output is mandatory, ask IT to provide the preinstalled engine.

## Do not do this

- Do not download LibreOffice from any mirror. This is an isolated intranet; public mirrors,
  `brew`, `apt`, `winget` and `choco` are unreachable or blocked.
- Do not substitute Word/Excel/PowerPoint, WPS, Numbers, Keynote, Pages or any other installed
  suite — they are not wired into this skill's conversion path and produce output it cannot verify.
- Do not claim a conversion, render or visual check succeeded when no engine ran.
