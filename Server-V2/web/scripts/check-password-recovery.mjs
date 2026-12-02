import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

if (!process.env.CHROME_BIN)
  throw new Error("请设置 CHROME_BIN；先执行 pnpm build")
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
})

const copy = {
  "zh-CN": {
    account: "账号",
    forgot: "忘记密码？",
    emailLabel: "账号邮箱",
    send: "发送验证码",
    codeLabel: "邮箱验证码",
    newPassword: "新密码（至少 12 个字符）",
    confirmPassword: "确认新密码",
    email: "user@example.com",
    sent: "如果该邮箱已绑定账号",
    resend: /30 秒后重发/,
    codeInvalid: "请输入 6 位数字验证码。",
    passwordHint: "密码至少 12 个字符。",
    mismatch: "两次输入的新密码不一致，请重新确认。",
    reset: "重置密码",
    success: "密码已重置，请使用新密码登录。",
    back: "返回登录",
  },
  "en-US": {
    account: "Account",
    forgot: "Forgot your password?",
    emailLabel: "Account email",
    send: "Send code",
    codeLabel: "Email verification code",
    newPassword: "New password (at least 12 characters)",
    confirmPassword: "Confirm new password",
    email: "user@example.com",
    sent: "If this email is linked to an account",
    resend: /Resend in 30s/,
    codeInvalid: "Enter the 6-digit verification code.",
    passwordHint: "Use at least 12 characters.",
    mismatch: "The new passwords do not match. Please check them.",
    reset: "Reset password",
    success: "Password reset. Sign in with your new password.",
    back: "Back to sign in",
  },
}
const testPassword = "integration-password"

try {
  for (const [width, locale, dark] of [
    [390, "zh-CN", false],
    [1200, "en-US", true],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: dark ? 900 : 844 },
      locale,
    })
    page.setDefaultTimeout(10000)
    const errors = []
    let codeRequests = 0
    let resetRequests = 0
    page.on("pageerror", (error) => errors.push(error.message))
    await page.addInitScript((language) => {
      localStorage.setItem("i18nextLng", language)
    }, locale)
    await page.route("**/*", async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const p = url.pathname
      const json = (body, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(body),
        })

      if (p === "/api/auth/v1/session")
        return json({ authenticated: false, user: null })
      if (p === "/api/auth/v1/branding")
        return json({ product_name: "Reactor", workspace_name: "测试团队" })
      if (p === "/api/auth/v1/providers") return json({ providers: [] })
      if (p === "/api/auth/v1/methods")
        return json({
          password_enabled: true,
          email_code_enabled: false,
          email_code_auto_registration_enabled: false,
        })
      if (p === "/api/auth/v1/email/code") {
        assert.equal(request.method(), "POST")
        assert.deepEqual(request.postDataJSON(), {
          email: copy[locale].email,
          purpose: "reset",
        })
        codeRequests++
        return json({
          message: "验证码已发送",
          retry_after: 30,
        })
      }
      if (p === "/api/auth/v1/email/reset-password") {
        assert.equal(request.method(), "POST")
        assert.deepEqual(request.postDataJSON(), {
          email: copy[locale].email,
          code: "123456",
          password: testPassword,
        })
        resetRequests++
        return json({ reset: true })
      }
      if (p.startsWith("/api/")) return json({ items: [] })

      const requested = path.resolve(dist, `.${p}`)
      const exists =
        requested.startsWith(dist) &&
        (await stat(requested)
          .then((value) => value.isFile())
          .catch(() => false))
      const file = exists ? requested : path.join(dist, "index.html")
      const types = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".png": "image/png",
        ".webp": "image/webp",
        ".woff2": "font/woff2",
      }
      return route.fulfill({
        contentType: types[path.extname(file)] || "application/octet-stream",
        body: await readFile(file),
      })
    })

    await page.goto("http://reactor.test/login")
    if (dark)
      await page.evaluate(() => document.documentElement.classList.add("dark"))
    const account = page.getByLabel(copy[locale].account, { exact: true })
    await account.fill(copy[locale].email)
    await page.getByRole("button", { name: copy[locale].forgot }).click()

    const dialog = page.getByRole("dialog")
    await dialog.waitFor()
    const recoveryEmail = dialog.getByLabel(copy[locale].emailLabel, {
      exact: true,
    })
    assert.equal(await recoveryEmail.count(), 1)
    assert.equal(await recoveryEmail.inputValue(), copy[locale].email)
    assert.equal(
      await recoveryEmail.evaluate(
        (element) => element === document.activeElement
      ),
      true,
      "打开找回密码后焦点应进入邮箱输入框"
    )

    await dialog.getByRole("button", { name: copy[locale].send }).click()
    const code = dialog.getByLabel(copy[locale].codeLabel, { exact: true })
    await code.waitFor()
    await dialog.getByText(copy[locale].sent, { exact: false }).waitFor()
    assert.equal(codeRequests, 1)
    const resend = dialog.getByRole("button", { name: copy[locale].resend })
    assert.equal(await resend.isDisabled(), true)

    const nextPassword = dialog.getByLabel(copy[locale].newPassword, {
      exact: true,
    })
    const confirmPassword = dialog.getByLabel(copy[locale].confirmPassword, {
      exact: true,
    })
    await code.fill("123")
    await nextPassword.fill(testPassword)
    await confirmPassword.fill(testPassword)
    await dialog.getByRole("button", { name: copy[locale].reset }).click()
    await dialog.getByText(copy[locale].codeInvalid).waitFor()
    assert.equal(resetRequests, 0)

    await code.fill("123456")
    await nextPassword.fill("short-pass")
    await confirmPassword.fill("short-pass")
    await dialog.getByRole("button", { name: copy[locale].reset }).click()
    await dialog.getByText(copy[locale].passwordHint).waitFor()

    await nextPassword.fill(testPassword)
    await confirmPassword.fill("different-password-123")
    await dialog.getByRole("button", { name: copy[locale].reset }).click()
    await dialog.getByText(copy[locale].mismatch).waitFor()
    assert.equal(resetRequests, 0)

    await confirmPassword.fill(testPassword)
    await dialog.getByRole("button", { name: copy[locale].reset }).click()
    await dialog.getByText(copy[locale].success, { exact: true }).waitFor()
    assert.equal(resetRequests, 1)

    await dialog.getByRole("button", { name: copy[locale].back }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await account.inputValue(), copy[locale].email)
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      ),
      true
    )
    assert.deepEqual(errors, [])
    console.log(`${width}px ${locale}: password recovery passed`)
    await page.close()
  }
  console.log(`${await browser.version()}: password recovery passed`)
} finally {
  await browser.close()
}
