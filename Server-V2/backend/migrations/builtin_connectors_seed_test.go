package migrations

import (
	"strings"
	"testing"
)

// TestBuiltinConnectorsSeedCoversAllServers 钉住启动期补种的 11 个内置连接器：
// 000112 与补种共用同一份 SQL，任何一个 server 标识丢失都会让客户端少一个入口。
func TestBuiltinConnectorsSeedCoversAllServers(t *testing.T) {
	servers := []string{
		"bimbase", "pkpmmcp", "sap2000", "etabs", "autocad", "rhino",
		"tekla", "midas", "sketchup", "staadpro", "abaqus",
	}
	for _, server := range servers {
		if !strings.Contains(BuiltinConnectorsSeed, `"server":"`+server+`"`) {
			t.Errorf("内置连接器种子缺少 server=%s", server)
		}
	}
}
