package mcp

import (
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestConnectorTLSConfigPersistence(t *testing.T) {
	f := setup(t)
	server := tlsTestRemote(t)
	for _, scope := range []string{"admin", "agent"} {
		t.Run(scope, func(t *testing.T) {
			createStatus := 200
			if scope == "agent" {
				createStatus = 201
			}
			base := "/" + scope + "/connectors"
			c := f.call("POST", base, resource.Object{"name": scope + "-tls-default", "url": server.URL, "authorization_mode": "none"}, "owner", "", createStatus)
			if value, ok := c["skip_tls_verify"].(bool); !ok || value {
				t.Fatalf("连接器应默认启用证书校验: %v", c["skip_tls_verify"])
			}
			path := base + "/" + c.String("id")
			f.call("POST", path+"/test", nil, "owner", "", 502)
			c = f.call("GET", path, nil, "owner", "", 200)
			before := c.Int("config_revision")
			c = f.call("PUT", path, resource.Object{"name": c["name"], "skip_tls_verify": true}, "owner", etag(c), 200)
			if !c.Bool("skip_tls_verify") || c.Int("config_revision") != before+1 || c.String("connection_status") != "unknown" {
				t.Fatal("开启跳过校验未保存或未使旧连接测试失效")
			}
			f.call("POST", path+"/test", nil, "owner", "", 200)
			tools := f.call("GET", path+"/tools", nil, "owner", "", 200)
			if len(tools["items"].([]any)) != 1 {
				t.Fatal("启用跳过校验后未能读取工具")
			}
			c = f.call("GET", path, nil, "owner", "", 200)
			before = c.Int("config_revision")
			c = f.call("PUT", path, resource.Object{"name": scope + "-tls-renamed"}, "owner", etag(c), 200)
			if !c.Bool("skip_tls_verify") || c.Int("config_revision") != before {
				t.Fatal("未提供开关的部分更新未保留 TLS 配置")
			}
			c = f.call("PUT", path, resource.Object{"name": c["name"], "skip_tls_verify": false}, "owner", etag(c), 200)
			if c.Bool("skip_tls_verify") || c.Int("config_revision") != before+1 {
				t.Fatal("关闭跳过校验未生效")
			}
			f.call("POST", path+"/test", nil, "owner", "", 502)
			f.call("POST", base, resource.Object{"name": scope + "-tls-invalid", "url": server.URL, "authorization_mode": "none", "skip_tls_verify": "true"}, "owner", "", 400)
			created := f.call("POST", base, resource.Object{"name": scope + "-tls-enabled", "url": server.URL, "authorization_mode": "none", "skip_tls_verify": true}, "owner", "", createStatus)
			if !created.Bool("skip_tls_verify") {
				t.Fatal("创建连接器时未保存 TLS 配置")
			}
		})
	}
}
