import { assertNoSymlinkBetween } from "./contract.js";

/** 目标路径在 base 之下且沿途无符号链接时通过；任一级是链接即抛出。 */
export async function exampleSymlinkGuard(base: string, target: string): Promise<void> {
  await assertNoSymlinkBetween(base, target);
}
