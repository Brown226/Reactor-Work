package secret

import (
	"strings"
	"testing"
)

func TestSealOpenRoundTrip(t *testing.T) {
	if err := Configure("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"); err != nil {
		t.Fatal(err)
	}
	sealed, err := Seal("sk-reactor-test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, prefix) {
		t.Fatalf("密文缺少前缀: %s", sealed)
	}
	if sealed == "sk-reactor-test" {
		t.Fatal("明文未被加密")
	}
	plain, err := Open(sealed)
	if err != nil {
		t.Fatal(err)
	}
	if plain != "sk-reactor-test" {
		t.Fatalf("解密=%q", plain)
	}
	if again, err := Seal(sealed); err != nil || again != sealed {
		t.Fatalf("重复加密不应改变密文: %q %v", again, err)
	}
}

func TestPlaintextWithoutKey(t *testing.T) {
	if err := Configure(""); err != nil {
		t.Fatal(err)
	}
	if got, err := Seal("sk-plain"); err != nil || got != "sk-plain" {
		t.Fatalf("未配置密钥时应保持明文: %q %v", got, err)
	}
	if got, err := Open("sk-plain"); err != nil || got != "sk-plain" {
		t.Fatalf("非密文应原样返回: %q %v", got, err)
	}
}

func TestOpenRequiresKey(t *testing.T) {
	if err := Configure(""); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(prefix + "abc:def"); err == nil {
		t.Fatal("没有密钥时解密应失败")
	}
}

func TestConfigureRejectsInvalidKey(t *testing.T) {
	if err := Configure("not-a-key"); err == nil {
		t.Fatal("非法密钥应报错")
	}
}
