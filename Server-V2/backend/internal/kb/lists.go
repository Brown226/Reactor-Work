package kb

import (
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// serveOwnedKBs 复刻旧版 /v1/kb/my-created 与 /v1/kb/team：
// 前者只列本人拥有的库，后者列本人可见但不是自己拥有的库（共享/系统）。
// 两个列表都走同一可见性解析，避免出现“列表可见但详情 404”。
func (s *Service) serveOwnedKBs(w http.ResponseWriter, r *http.Request, owned bool) {
	user, _ := identity.UserFromContext(r.Context())
	items, err := s.listAccessible(r.Context(), user.ID, resource.CatalogFilter{})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("keyword"))
	out := make([]resource.Object, 0, len(items))
	for _, item := range items {
		// decorate 会删除 owner_user_id，所有权改用归一化后的 user 字段判断。
		ownerID := ""
		if owner, ok := item["user"].(resource.User); ok {
			ownerID = owner.ID
		}
		if item.String("ownership_type") == "user" && ownerID == user.ID {
			if !owned {
				continue
			}
		} else if owned {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(item.String("name")), strings.ToLower(query)) {
			continue
		}
		out = append(out, publicKBList(item, user.ID))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": out, "total": len(out)})
}

func optionalValue(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}
