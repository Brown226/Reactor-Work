export const MAX_BULK_MEMBERS = 50

export type BulkMemberRole = "user" | "admin"
export type BulkMemberRow = {
  id: number
  email: string
  name: string
  password: string
  error?: string
}
export type BulkMemberInput = {
  name: string
  email: string
  role: BulkMemberRole
  password?: string
  group_ids: string[]
}
export type BulkMemberIssue =
  | "invalidEmail"
  | "duplicateEmail"
  | "existingEmail"
  | "missingName"
  | "passwordTooShort"
  | "duplicatePassword"

export function parseBulkEmails(input: string): BulkMemberRow[] {
  return input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      // Reactor：支持「姓名 ⇥ 邮箱」两列粘贴——从 Excel 复制两列时列间是制表符。
      // 单列仍按纯邮箱处理（名字先用邮箱占位，预览表里可改）。
      const columns = line.split(/\t+/).map((cell) => cell.trim());
      if (columns.length >= 2 && columns[1]) {
        const [name, email] = columns;
        const normalizedEmail = email.toLowerCase();
        return { id: index, email: normalizedEmail, name: name || normalizedEmail, password: "" };
      }
      const email = line.toLowerCase();
      return { id: index, email, name: email, password: "" };
    })
    .filter((row) => Boolean(row.email));
}

export function validateBulkMembers(
  rows: BulkMemberRow[],
  existingEmails: ReadonlySet<string>,
  role: BulkMemberRole
): Map<number, BulkMemberIssue> {
  const knownEmails = new Set(
    [...existingEmails].map((email) => email.trim().toLowerCase())
  )
  const counts = new Map<string, number>()
  const passwords = new Map<string, number>()
  for (const row of rows) {
    const email = row.email.trim().toLowerCase()
    counts.set(email, (counts.get(email) ?? 0) + 1)
    if (role === "admin" && row.password.length >= 12) {
      passwords.set(row.password, (passwords.get(row.password) ?? 0) + 1)
    }
  }

  const issues = new Map<number, BulkMemberIssue>()
  for (const row of rows) {
    const email = row.email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      issues.set(row.id, "invalidEmail")
    } else if ((counts.get(email) ?? 0) > 1) {
      issues.set(row.id, "duplicateEmail")
    } else if (knownEmails.has(email)) {
      issues.set(row.id, "existingEmail")
    } else if (!row.name.trim()) {
      issues.set(row.id, "missingName")
    } else if (role === "admin" && row.password.length < 12) {
      issues.set(row.id, "passwordTooShort")
    } else if (role === "admin" && (passwords.get(row.password) ?? 0) > 1) {
      issues.set(row.id, "duplicatePassword")
    }
  }
  return issues
}

export async function createBulkMembers<T>(
  rows: BulkMemberRow[],
  role: BulkMemberRole,
  create: (input: BulkMemberInput) => Promise<T>,
  onProgress: (completed: number, total: number) => void,
  groupIDs: readonly string[] = []
): Promise<{ created: T[]; failures: Map<number, string> }> {
  const selectedGroups = [...groupIDs]
  const created: T[] = []
  const failures = new Map<number, string>()
  for (const [index, row] of rows.entries()) {
    try {
      created.push(
        await create({
          name: row.name.trim(),
          email: row.email.trim().toLowerCase(),
          role,
          group_ids: [...selectedGroups],
          ...(role === "admin" ? { password: row.password } : {}),
        })
      )
    } catch (reason) {
      failures.set(
        row.id,
        reason instanceof Error ? reason.message : String(reason)
      )
    }
    onProgress(index + 1, rows.length)
  }
  return { created, failures }
}
