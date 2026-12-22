import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function resolveCmakeCommand(env = process.env) {
  const configured = env.CMAKE?.trim();
  if (configured) return configured;
  if (process.platform !== "win32") return "cmake";

  const vswhere = join(
    env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  if (!existsSync(vswhere)) return "cmake";

  const result = spawnSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.CMake.Project",
      "-find",
      "Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  const found = (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return found && existsSync(found) ? found : "cmake";
}
