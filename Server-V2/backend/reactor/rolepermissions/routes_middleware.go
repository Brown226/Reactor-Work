package reactorrolepermissions

import (
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type permissionRoute struct {
	method      string
	path        *regexp.Regexp
	code        string
	wildcards   int
	literalSize int
}

var permissionRoutes = buildPermissionRoutes()

func buildPermissionRoutes() []permissionRoute {
	routes := make([]permissionRoute, 0, len(permissionCatalog))
	for _, permission := range permissionCatalog {
		if !strings.HasPrefix(permission.Path, "/api/admin/") {
			continue
		}
		routes = append(routes, permissionRoute{
			method:      strings.ToUpper(strings.TrimSpace(permission.Method)),
			path:        pathPattern(permission.Path),
			code:        permission.Code,
			wildcards:   strings.Count(permission.Path, "*"),
			literalSize: pathLiteralSize(permission.Path),
		})
	}
	// 更具体的路径先匹配，避免 `/models*` 抢走 `/models/{id}/...` 的专用权限。
	sort.SliceStable(routes, func(i, j int) bool {
		if routes[i].wildcards != routes[j].wildcards {
			return routes[i].wildcards < routes[j].wildcards
		}
		return routes[i].literalSize > routes[j].literalSize
	})
	return routes
}

func pathLiteralSize(pattern string) int {
	size := 0
	depth := 0
	for _, character := range pattern {
		switch character {
		case '{':
			depth++
		case '}':
			if depth > 0 {
				depth--
			}
		case '*':
		default:
			if depth == 0 {
				size++
			}
		}
	}
	return size
}

func pathPattern(pattern string) *regexp.Regexp {
	var b strings.Builder
	b.WriteString("^")
	for index := 0; index < len(pattern); {
		switch pattern[index] {
		case '{':
			end := strings.IndexByte(pattern[index:], '}')
			if end < 0 {
				b.WriteString(regexp.QuoteMeta(pattern[index:]))
				index = len(pattern)
				continue
			}
			end += index
			closing := 1
			if end+1 < len(pattern) && pattern[end+1] == '}' {
				closing = 2
			}
			values := strings.Split(pattern[index+1:end], ",")
			if len(values) == 1 {
				b.WriteString("[^/]+")
			} else {
				b.WriteString("(?:")
				for i, value := range values {
					if i > 0 {
						b.WriteByte('|')
					}
					b.WriteString(regexp.QuoteMeta(strings.TrimSpace(value)))
				}
				b.WriteString(")")
			}
			index = end + closing
		case '*':
			b.WriteString(".*")
			index++
		default:
			b.WriteString(regexp.QuoteMeta(string(pattern[index])))
			index++
		}
	}
	b.WriteString("$")
	return regexp.MustCompile(b.String())
}

func permissionForRequest(method, path string) (string, bool) {
	method = strings.ToUpper(strings.TrimSpace(method))
	for _, route := range permissionRoutes {
		if route.method != "*" && route.method != method {
			continue
		}
		if route.path.MatchString(path) {
			return route.code, true
		}
	}
	return "", false
}

// RequireRoutePermission 按权限目录中的 Method/Path 对管理路由做运行时执法。
//
// 未登记的宿主路由保持原有 RequireAdmin/RequireAdminOrGroupSupervisor 语义，
// 避免扩展模块日后新增 API 时被静默 403；已登记的路由则以矩阵为唯一授权来源。
func (s *Service) RequireRoutePermission() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			code, mapped := permissionForRequest(r.Method, r.URL.Path)
			if !mapped {
				next.ServeHTTP(w, r)
				return
			}
			user, ok := identity.UserFromContext(r.Context())
			if !ok {
				resource.Fail(r.Context(), w, &resource.Error{
					Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
				})
				return
			}
			allowed, err := s.Authorize(r.Context(), user, code)
			if err != nil {
				resource.Fail(r.Context(), w, fmt.Errorf("校验路由权限: %w", err))
				return
			}
			if !allowed {
				resource.Fail(r.Context(), w, &resource.Error{
					Status: http.StatusForbidden, Code: "permission_denied",
					Message: "当前角色缺少所需权限", References: map[string]any{"permission": code},
				})
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
