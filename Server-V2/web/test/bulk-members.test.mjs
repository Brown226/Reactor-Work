import assert from "node:assert/strict"
import test from "node:test"

import {
  MAX_BULK_MEMBERS,
  createBulkMembers,
  parseBulkMembers,
  validateBulkMembers,
} from "../src/lib/bulk-members.ts"

test("bulk validation reports invalid, duplicate, existing and missing names", () => {
  const rows = parseBulkMembers("x\nalice\nALICE\nexisting\nblank")
  rows[4].name = " "
  const issues = validateBulkMembers(rows, new Set(["EXISTING"]), "user")
  assert.deepEqual(
    [...issues.values()],
    [
      "invalidLoginName",
      "duplicateLoginName",
      "duplicateLoginName",
      "existingLoginName",
      "missingName",
    ]
  )
})

test("bulk administrators need individual passwords; regular members do not", () => {
  const rows = parseBulkMembers("alice\nbob")
  rows[0].password = "long-password-1"
  assert.deepEqual(
    [...validateBulkMembers(rows, new Set(), "admin").values()],
    ["passwordTooShort"]
  )
  assert.equal(validateBulkMembers(rows, new Set(), "user").size, 0)
  rows[1].password = "long-password-1"
  assert.deepEqual(
    [...validateBulkMembers(rows, new Set(), "admin").values()],
    ["duplicatePassword", "duplicatePassword"]
  )
  rows[1].password = "long-password-2"
  assert.equal(validateBulkMembers(rows, new Set(), "admin").size, 0)
})

test("bulk submission continues after a failure and reports progress without reusing passwords", async () => {
  const rows = parseBulkMembers("alice\nbob\ncarol")
  rows.forEach((row, index) => {
    row.password = `unique-password-${index}`
  })
  const submitted = []
  const progress = []
  const { created, failures } = await createBulkMembers(
    rows,
    "admin",
    async (input) => {
      submitted.push(input)
      if (input.login_name === "bob") throw new Error("Already exists")
      return input.login_name
    },
    (completed, total) => progress.push([completed, total])
  )
  assert.deepEqual(created, ["alice", "carol"])
  assert.deepEqual([...failures.entries()], [[1, "Already exists"]])
  assert.deepEqual(progress, [
    [1, 3],
    [2, 3],
    [3, 3],
  ])
  assert.deepEqual(
    submitted.map((item) => item.password),
    ["unique-password-0", "unique-password-1", "unique-password-2"]
  )
  const regular = await createBulkMembers(
    rows.slice(0, 1),
    "user",
    async (input) => input,
    () => {}
  )
  assert.equal("password" in regular.created[0], false)
})

test("bulk creation sends selected groups for every member and retries only failed rows", async () => {
  const rows = parseBulkMembers("alice\nbob")
  const groups = ["group-a", "group-b"]
  const submitted = []
  const result = await createBulkMembers(
    rows,
    "user",
    async (input) => {
      submitted.push(input)
      if (input.login_name === "bob")
        throw new Error("Group assignment failed")
      return input
    },
    () => {},
    groups
  )
  assert.deepEqual(
    submitted.map((input) => input.group_ids),
    [groups, groups]
  )
  assert.equal(result.created.length, 1)
  assert.equal(result.failures.size, 1)
  const retries = await createBulkMembers(
    rows.filter((row) => result.failures.has(row.id)),
    "user",
    async (input) => input,
    () => {},
    groups
  )
  assert.deepEqual(
    retries.created.map((input) => [input.login_name, input.group_ids]),
    [["bob", groups]]
  )
  const ungrouped = await createBulkMembers(
    rows.slice(0, 1),
    "user",
    async (input) => input,
    () => {}
  )
  assert.deepEqual(ungrouped.created[0].group_ids, [])
})

test("bulk creation snapshots groups before asynchronous requests", async () => {
  const groups = ["group-a"]
  const result = await createBulkMembers(
    parseBulkMembers("alice\nbob"),
    "user",
    async (input) => {
      groups.push("changed-during-request")
      return input
    },
    () => {},
    groups
  )
  assert.deepEqual(
    result.created.map((input) => input.group_ids),
    [["group-a"], ["group-a"]]
  )
})
