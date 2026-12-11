import { homedir } from "node:os";
import { join } from "node:path";
import { USER_DATA_DIR_NAME } from "@zcode/shared";

export function getDefaultSessionDbPath(): string {
  // [红线] 会话库必须落在用户数据根（.reactor），硬编码 ".zcode" 会让会话写到官方版目录，
  // 运行期不报错、只表现为历史记录“丢失”。见 packages/shared/src/user-data-dir.ts。
  return join(homedir(), USER_DATA_DIR_NAME, "cli", "db", "db.sqlite");
}
