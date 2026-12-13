export const MAX_BULK_MEMBERS = 50

export type BulkMemberRole = "user" | "admin"
export type BulkMemberRow = {
  id: number
  loginName: string
  name: string
  password: string
  error?: string
}
export type BulkMemberInput = {
  name: string
  login_name: string
  role: BulkMemberRole
  password?: string
  group_ids: string[]
}
export type BulkMemberIssue =
  | "invalidLoginName"
  | "duplicateLoginName"
  | "existingLoginName"
  | "missingName"
  | "passwordTooShort"
  | "duplicatePassword"

/** 账号即 users.login_name：2—32 位小写字母、数字与 . _ -（与服务端 validLoginName 一致）。 */
export const LOGIN_NAME_RE = /^[a-z0-9._-]{2,32}$/

export function parseBulkMembers(input: string): BulkMemberRow[] {
  return input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      // 支持「姓名 ⇥ 账号」两列粘贴——从 Excel 复制两列时列间是制表符。
      // 单列仍按纯账号处理（名字先用账号占位，预览表里可改）。
      const columns = line.split(/\t+/).map((cell) => cell.trim())
      if (columns.length >= 2 && columns[1]) {
        const [name, loginName] = columns
        const normalized = loginName.toLowerCase()
        return { id: index, loginName: normalized, name: name || normalized, password: "" }
      }
      const loginName = line.toLowerCase()
      return { id: index, loginName, name: loginName, password: "" }
    })
    .filter((row) => Boolean(row.loginName))
}

export function validateBulkMembers(
  rows: BulkMemberRow[],
  existingLoginNames: ReadonlySet<string>,
  role: BulkMemberRole
): Map<number, BulkMemberIssue> {
  const known = new Set([...existingLoginNames].map((name) => name.trim().toLowerCase()))
  const counts = new Map<string, number>()
  const passwords = new Map<string, number>()
  for (const row of rows) {
    const loginName = row.loginName.trim().toLowerCase()
    counts.set(loginName, (counts.get(loginName) ?? 0) + 1)
    if (role === "admin" && row.password.length >= 12) {
      passwords.set(row.password, (passwords.get(row.password) ?? 0) + 1)
    }
  }

  const issues = new Map<number, BulkMemberIssue>()
  for (const row of rows) {
    const loginName = row.loginName.trim().toLowerCase()
    if (!LOGIN_NAME_RE.test(loginName)) {
      issues.set(row.id, "invalidLoginName")
    } else if ((counts.get(loginName) ?? 0) > 1) {
      issues.set(row.id, "duplicateLoginName")
    } else if (known.has(loginName)) {
      issues.set(row.id, "existingLoginName")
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
      const input: BulkMemberInput = {
        name: row.name.trim(),
        login_name: row.loginName.trim().toLowerCase(),
        role,
        group_ids: [...selectedGroups],
      }
      if (role === "admin") input.password = row.password
      created.push(await create(input))
    } catch (reason) {
      failures.set(row.id, reason instanceof Error ? reason.message : String(reason))
    }
    onProgress(index + 1, rows.length)
  }
  return { created, failures }
}
