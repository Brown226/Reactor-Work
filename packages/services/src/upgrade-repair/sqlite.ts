import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
type NodeSqliteModule = typeof import("node:sqlite");

export function loadNodeSqlite(): NodeSqliteModule {
  return require("node:sqlite") as NodeSqliteModule;
}

export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

/** 打开已存在且非空的 SQLite 文件；打不开时保留原始 SQLite 错误码，供启动失败分类使用。 */
export function openExistingSqlite(path: string, label = "sqlite"): DatabaseSync | null {
  if (!existsSync(path)) return null;
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    throw wrapSqliteError(error, `读取 ${label} 失败: ${path}`);
  }
  if (!stat.isFile() || stat.size <= 0) return null;
  try {
    const { DatabaseSync } = loadNodeSqlite();
    const db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 5000");
    return db;
  } catch (error) {
    throw wrapSqliteError(error, `打开 ${label} 失败: ${path}`);
  }
}

function wrapSqliteError(error: unknown, message: string): Error {
  const wrapped = new Error(message, { cause: error }) as Error & {
    code?: string;
    errcode?: number;
  };
  if (error && typeof error === "object") {
    const source = error as { code?: unknown; errcode?: unknown };
    if (typeof source.code === "string") wrapped.code = source.code;
    if (typeof source.errcode === "number") wrapped.errcode = source.errcode;
  }
  return wrapped;
}

export function tableColumns(db: DatabaseSync, table: string, schema = "main"): string[] {
  const pragma = schema === "main" ? "table_info" : `${quoteIdentifier(schema)}.table_info`;
  try {
    const rows = db
      .prepare(`PRAGMA ${pragma}(${JSON.stringify(table)})`)
      .all() as Array<{ name?: unknown }>;
    return rows.map((row) => String(row.name ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

export function tableExists(db: DatabaseSync, table: string, schema = "main"): boolean {
  return tableColumns(db, table, schema).length > 0;
}

export function runInTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* 回滚失败不能覆盖原始错误。 */
    }
    throw error;
  }
}

export function withAttachedSqlite<T>(
  target: DatabaseSync,
  sourcePath: string,
  operation: (alias: string) => T,
  alias = "legacy_src",
): T {
  const quotedAlias = quoteIdentifier(alias);
  target.prepare(`ATTACH DATABASE ? AS ${quotedAlias}`).run(sourcePath);
  try {
    return operation(alias);
  } finally {
    try {
      target.exec(`DETACH DATABASE ${quotedAlias}`);
    } catch {
      /* 已打开的连接关闭时 SQLite 会自动分离；不能覆盖原始错误。 */
    }
  }
}

/**
 * 把附加旧库里某表的行按目标表现有公共列 INSERT OR IGNORE 进去。
 * 旧版缺列由目标默认值补，不需要逐版本写迁移 SQL。
 */
export function mergeCommonRows(
  db: DatabaseSync,
  table: string,
  alias: string,
  whereSql?: string,
): number {
  const targetColumns = tableColumns(db, table);
  if (targetColumns.length === 0) return 0;
  const sourceColumns = new Set(tableColumns(db, table, alias));
  const commonColumns = targetColumns.filter((column) => sourceColumns.has(column));
  if (commonColumns.length === 0) return 0;
  const columns = commonColumns.map(quoteIdentifier).join(", ");
  const where = whereSql?.trim() ? ` WHERE ${whereSql}` : "";
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO main.${quoteIdentifier(table)} (${columns})
       SELECT ${columns} FROM ${quoteIdentifier(alias)}.${quoteIdentifier(table)}${where}`,
    )
    .run();
  return Number(result.changes ?? 0);
}

export function insertRow(
  db: DatabaseSync,
  table: string,
  row: Record<string, unknown>,
): boolean {
  const columns = tableColumns(db, table);
  const entries = Object.entries(row).filter(
    ([column, value]) => columns.includes(column) && value !== undefined,
  );
  if (entries.length === 0) return false;
  const names = entries.map(([column]) => quoteIdentifier(column)).join(", ");
  const placeholders = entries.map(() => "?").join(", ");
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO ${quoteIdentifier(table)} (${names}) VALUES (${placeholders})`,
    )
    .run(...entries.map(([, value]) => value as string | number | null | Uint8Array));
  return Number(result.changes ?? 0) > 0;
}

export function updateRow(
  db: DatabaseSync,
  table: string,
  row: Record<string, unknown>,
  whereSql: string,
  whereParams: Array<string | number | null>,
): number {
  const columns = tableColumns(db, table);
  const entries = Object.entries(row).filter(
    ([column, value]) => columns.includes(column) && value !== undefined,
  );
  if (entries.length === 0) return 0;
  const assignments = entries.map(([column]) => `${quoteIdentifier(column)} = ?`).join(", ");
  const result = db
    .prepare(`UPDATE ${quoteIdentifier(table)} SET ${assignments} WHERE ${whereSql}`)
    .run(
      ...entries.map(([, value]) => value as string | number | null | Uint8Array),
      ...whereParams,
    );
  return Number(result.changes ?? 0);
}

export function safeNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function optionalText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
