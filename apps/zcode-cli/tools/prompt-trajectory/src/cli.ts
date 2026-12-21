import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeDerivedTrajectories } from "./derive.js";
import { writeModelIoAnthropicTrajectory } from "./model-io.js";
import { writeModelIoReplayReport } from "./replay.js";
import type { SharedModelOptions } from "./testcases.js";

interface CliOptions {
  apiKey?: string;
  apiKeyEnv?: string;
  casesDir?: string;
  fixturePath?: string;
  inputPath?: string;
  ignoreToolSearchChanges?: boolean;
  modelId?: string;
  outDir?: string;
  outRoot?: string;
  prompt?: string;
  promptFile?: string;
  querySource?: string;
  upstreamBaseURL?: string;
}

const command = process.argv[2];
const options = parseOptions(process.argv.slice(3));

try {
  if (options.ignoreToolSearchChanges && command !== "derive" && command !== "model-io") {
    throw new Error("--ignore-tool-search-changes is only supported by derive and model-io.");
  }
  if (command === "record") {
    requireOption(options.fixturePath, "--fixture");
    requireOption(options.outDir, "--out");
    const { recordPromptTrajectory } = await import("./record.js");
    await recordPromptTrajectory({
      fixturePath: options.fixturePath,
      outDir: options.outDir,
    });
  } else if (command === "record-prompt") {
    const prompt = await readPrompt(options);
    const [{ createTimestampedPromptDirectory, promptFixtureFromText }, { recordPromptTrajectoryFromFixture }] =
      await Promise.all([import("./testcases.js"), import("./record.js")]);
    const outDir =
      options.outDir ?? (await createTimestampedPromptDirectory(options.outRoot ?? "out"));
    await recordPromptTrajectoryFromFixture({
      fixture: promptFixtureFromText({
        modelOptions: readModelOptions(options),
        name: "command-line-prompt",
        prompt,
      }),
      outDir,
    });
    console.log(`Recorded prompt trajectory into ${outDir}`);
  } else if (command === "run-testcases") {
    const { runPromptTrajectoryCases } = await import("./testcases.js");
    const result = await runPromptTrajectoryCases({
      casesDir: options.casesDir ?? "testcases",
      modelOptions: readModelOptions(options),
      outRoot: options.outRoot ?? "out",
    });
    console.log(`Recorded ${result.caseCount} prompt trajectory case(s) into ${result.runDir}`);
  } else if (command === "derive") {
    requireOption(options.outDir, "--out");
    await writeDerivedTrajectories({
      ignoreToolSearchChanges: options.ignoreToolSearchChanges,
      inputPath: options.inputPath ?? join(options.outDir, "trajectory.jsonl"),
      outDir: options.outDir,
    });
  } else if (command === "model-io") {
    requireOption(options.inputPath, "--input");
    requireOption(options.outDir, "--out");
    await writeModelIoAnthropicTrajectory({
      ignoreToolSearchChanges: options.ignoreToolSearchChanges,
      inputPath: options.inputPath,
      outDir: options.outDir,
      querySource: options.querySource,
    });
    console.log(
      `Converted model-io JSONL into ${join(options.outDir, "anthropic_trajectory.json")}`,
    );
  } else if (command === "replay") {
    requireOption(options.inputPath, "--input");
    requireOption(options.outDir, "--out");
    const report = await writeModelIoReplayReport({
      inputPath: options.inputPath,
      outDir: options.outDir,
      querySource: options.querySource,
    });
    console.log(
      `Replayed ${report.requestCount} request(s) from ${report.source}: ` +
        `estimated input ${report.estimate.firstInputTokens}->${report.estimate.lastInputTokens}, ` +
        `prefix counts ${JSON.stringify(report.prefix.counts)}, ` +
        `report ${join(options.outDir, "replay_report.json")}`,
    );
  } else {
    printUsageAndExit();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

function parseOptions(args: readonly string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") continue;
    const readValue = (): string => {
      const value = args[index + 1];
      if (!value) throw new Error(`Missing value for ${arg}`);
      index += 1;
      return value;
    };
    if (arg === "--fixture") {
      options.fixturePath = readValue();
    } else if (arg === "--prompt") {
      options.prompt = readValue();
    } else if (arg === "--prompt-file") {
      options.promptFile = readValue();
    } else if (arg === "--cases") {
      options.casesDir = readValue();
    } else if (arg === "--out") {
      options.outDir = readValue();
    } else if (arg === "--out-root") {
      options.outRoot = readValue();
    } else if (arg === "--input") {
      options.inputPath = readValue();
    } else if (arg === "--query-source") {
      options.querySource = readValue();
    } else if (arg === "--ignore-tool-search-changes") {
      options.ignoreToolSearchChanges = true;
    } else if (arg === "--model") {
      options.modelId = readValue();
    } else if (arg === "--upstream-base-url" || arg === "--base-url") {
      options.upstreamBaseURL = readValue();
    } else if (arg === "--api-key-env") {
      options.apiKeyEnv = readValue();
    } else if (arg === "--api-key") {
      options.apiKey = readValue();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function requireOption<T>(value: T | undefined, flag: string): asserts value is T {
  if (value === undefined || value === "") {
    throw new Error(`Missing required option ${flag}`);
  }
}

async function readPrompt(options: CliOptions): Promise<string> {
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new Error("Use only one of --prompt or --prompt-file.");
  }
  if (options.prompt !== undefined) return options.prompt;
  requireOption(options.promptFile, "--prompt-file");
  return readFile(options.promptFile, "utf8");
}

function readModelOptions(options: CliOptions): SharedModelOptions {
  if (
    options.apiKey === undefined &&
    options.apiKeyEnv === undefined &&
    options.modelId === undefined &&
    options.upstreamBaseURL === undefined
  ) {
    return {};
  }
  return {
    apiKey: options.apiKey,
    apiKeyEnv: options.apiKeyEnv,
    modelId: options.modelId,
    upstreamBaseURL: options.upstreamBaseURL,
  };
}

function printUsageAndExit(): never {
  console.error(`Usage:
  pnpm --filter @zcode/prompt-trajectory record -- --fixture <fixture.json> --out <dir>
  pnpm --filter @zcode/prompt-trajectory record:prompt -- --prompt <text> --model <provider/model> --upstream-base-url <url> [--out <dir>] [--api-key-env <env>]
  pnpm --filter @zcode/prompt-trajectory run:testcases -- [--cases <dir>] [--out-root out] --model <provider/model> --upstream-base-url <url> [--api-key-env <env>]
  pnpm --filter @zcode/prompt-trajectory derive -- --out <dir> [--input <trajectory.jsonl>] [--ignore-tool-search-changes]
  pnpm --filter @zcode/prompt-trajectory model-io -- --input <model-io.jsonl> --out <dir> [--query-source main_turn] [--ignore-tool-search-changes]
  pnpm --filter @zcode/prompt-trajectory replay -- --input <model-io.jsonl> --out <dir> [--query-source main_turn|all]`);
  process.exit(1);
}
