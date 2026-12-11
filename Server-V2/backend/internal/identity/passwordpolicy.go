package identity

import (
	"strings"
	"unicode"
)

// ValidateStrongPassword 校验改密时的强密码规则：至少 8 位，且同时包含
// 大写字母、小写字母、数字、特殊符号。
//
// 为什么不限制管理员生成的一次性默认密码：默认密码是「账号@123」，本身必然
// 不满足本规则，它只是首登前的临时口令；用户第一次登录后必须改成本规则允许的密码。
func ValidateStrongPassword(password string) string {
	if len([]rune(password)) < 8 {
		return "密码至少 8 位"
	}
	var upper, lower, digit, special bool
	for _, r := range password {
		switch {
		case unicode.IsSpace(r):
			return "密码不能包含空白字符"
		case unicode.IsUpper(r):
			upper = true
		case unicode.IsLower(r):
			lower = true
		case unicode.IsDigit(r):
			digit = true
		default:
			special = true
		}
	}
	if !upper || !lower || !digit || !special {
		return "密码必须同时包含大写字母、小写字母、数字和特殊符号"
	}
	return ""
}

// validLoginName 校验账号：2—32 位，仅小写字母、数字与 . _ -。
//
// 账号即 users.login_name，登录时与邮箱共用同一入口；默认密码由它派生（账号@123），
// 所以字符集必须足够窄，避免 @ 之类的分隔符混进账号把默认密码拼坏。
func validLoginName(value string) bool {
	if len(value) < 2 || len(value) > 32 {
		return false
	}
	if strings.TrimSpace(value) != value {
		return false
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
		default:
			return false
		}
	}
	return true
}

// accountFromEmail 从邮箱前缀推导账号：取 @ 前部分，小写，非法字符替成 -，
// 截断到 32 位。推导失败（不足 2 位）由调用方按无效账号处理。
func accountFromEmail(email string) string {
	local := strings.ToLower(strings.TrimSpace(email))
	if at := strings.IndexByte(local, '@'); at >= 0 {
		local = local[:at]
	}
	var b strings.Builder
	for _, r := range local {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-.")
	if len(out) > 32 {
		out = out[:32]
	}
	return out
}
