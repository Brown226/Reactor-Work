package reactorupdates

import (
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func updatesRouter(service *Service) http.Handler {
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	service.RegisterPublic(router)
	return router
}

func request(t *testing.T, handler http.Handler, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	return recorder
}

func decodeResponse[T any](t *testing.T, recorder *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(recorder.Body.Bytes(), &value); err != nil {
		t.Fatalf("解析响应失败: %v body=%s", err, recorder.Body.String())
	}
	return value
}

func TestUpdatesRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	service := New()
	service.RegisterAdmin(router)
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/updates/releases"},
		{http.MethodPost, "/updates/releases"},
		{http.MethodGet, "/updates/releases/1"},
		{http.MethodPatch, "/updates/releases/1"},
		{http.MethodDelete, "/updates/releases/1"},
		{http.MethodPut, "/updates/releases/1/file"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("管理路由未注册: %s %s", route.method, route.path)
		}
	}

	public := chi.NewRouter()
	service.RegisterPublic(public)
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/releases/electron/manifest"},
		{http.MethodGet, "/api/v1/releases/electron/files/release.exe"},
		{http.MethodGet, "/api/v1/releases/published"},
		{http.MethodGet, "/api/v1/releases/changelog"},
	} {
		if !public.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("公开路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestUpdatesValidationBeforeDatabase(t *testing.T) {
	router := updatesRouter(New())
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
		header map[string]string
	}{
		{"创建空对象", http.MethodPost, "/updates/releases", `{}`, nil},
		{"创建非法平台", http.MethodPost, "/updates/releases", `{"platform":"win32-x64","channel":"stable","version":"1.0.0"}`, nil},
		{"列表分页非法", http.MethodGet, "/updates/releases?page=0", "", nil},
		{"列表灰度筛选非法", http.MethodGet, "/updates/releases?published=maybe", "", nil},
		{"上传后缀非法", http.MethodPut, "/updates/releases/1/file", "abc", map[string]string{"X-File-Name": "setup.txt"}},
		{"上传空文件", http.MethodPut, "/updates/releases/1/file", "", map[string]string{"X-File-Name": "setup.exe"}},
		{"manifest 平台非法", http.MethodGet, "/api/v1/releases/electron/manifest?platform=win32-x64&channel=1", "", nil},
		{"changelog limit 非法", http.MethodGet, "/api/v1/releases/changelog?limit=0", "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := request(t, router, tc.method, tc.path, tc.body, tc.header)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestUpdatesAdminAndPublicFlow(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(1024)
	store := newMemoryStore()
	service.store = store
	router := updatesRouter(service)

	created := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"windows-x86_64",
		"channel":"1",
		"version":"1.2.3",
		"releaseName":"Reactor 1.2.3",
		"releaseNotesZh":"## 修复\n- 更新下载",
		"releaseNotesEn":"## Fixes\n- Downloader",
		"rolloutPercent":100
	}`, map[string]string{"Content-Type": "application/json"})
	if created.Code != http.StatusCreated {
		t.Fatalf("创建失败: %d %s", created.Code, created.Body.String())
	}
	createBody := decodeResponse[struct {
		Release adminRelease `json:"release"`
	}](t, created)
	if createBody.Release.Platform != "windows-x64" || createBody.Release.Channel != channelStable {
		t.Fatalf("创建结果未归一化: %+v", createBody.Release)
	}
	id := createBody.Release.ID

	duplicate := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"windows-x64","channel":"stable","version":"1.2.3"
	}`, map[string]string{"Content-Type": "application/json"})
	if duplicate.Code != http.StatusConflict {
		t.Fatalf("重复版本应返回 409: %d %s", duplicate.Code, duplicate.Body.String())
	}

	publishWithoutArtifact := request(t, router, http.MethodPatch, "/updates/releases/1", `{"published":true}`, nil)
	if publishWithoutArtifact.Code != http.StatusConflict {
		t.Fatalf("无产物上线应返回 409: %d %s", publishWithoutArtifact.Code, publishWithoutArtifact.Body.String())
	}

	artifact := []byte("reactor-installer-binary")
	uploaded := request(t, router, http.MethodPut, "/updates/releases/1/file", string(artifact), map[string]string{
		"X-File-Name":  "Reactor Setup.EXE",
		"Content-Type": "application/octet-stream",
	})
	if uploaded.Code != http.StatusOK {
		t.Fatalf("上传失败: %d %s", uploaded.Code, uploaded.Body.String())
	}
	row := store.row(id)
	if row == nil || !row.hasArtifact() || row.StoredName == nil {
		t.Fatalf("产物元数据未登记: %+v", row)
	}
	wantHash := sha512.Sum512(artifact)
	if *row.SHA512Base64 != base64.StdEncoding.EncodeToString(wantHash[:]) {
		t.Fatalf("登记 sha512 错误: %s", *row.SHA512Base64)
	}
	filePath := filepath.Join(dir, *row.StoredName)
	if _, err := os.Stat(filePath); err != nil {
		t.Fatalf("产物未落盘: %v", err)
	}
	if parts, _ := filepath.Glob(filepath.Join(dir, "*.part")); len(parts) != 0 {
		t.Fatalf("不应残留 .part: %v", parts)
	}

	published := request(t, router, http.MethodPatch, "/updates/releases/1", `{"published":true}`, nil)
	if published.Code != http.StatusOK {
		t.Fatalf("上线失败: %d %s", published.Code, published.Body.String())
	}
	replacePublished := request(t, router, http.MethodPut, "/updates/releases/1/file", "new-bytes", map[string]string{
		"X-File-Name": "Reactor Setup.exe",
	})
	if replacePublished.Code != http.StatusConflict {
		t.Fatalf("已发布记录替换产物应返回 409: %d %s", replacePublished.Code, replacePublished.Body.String())
	}

	listed := request(t, router, http.MethodGet, "/updates/releases?page=1&pageSize=10&platform=windows-x64&channel=stable&published=true", "", nil)
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"total":1`) {
		t.Fatalf("列表筛选错误: %d %s", listed.Code, listed.Body.String())
	}

	manifestResponse := request(t, router, http.MethodGet,
		"/api/v1/releases/electron/manifest?platform=windows-x86_64&channel=1&device_mid=device-1", "", nil)
	if manifestResponse.Code != http.StatusOK {
		t.Fatalf("manifest 失败: %d %s", manifestResponse.Code, manifestResponse.Body.String())
	}
	manifest := decodeResponse[electronManifest](t, manifestResponse)
	if manifest.Version != "1.2.3" || len(manifest.Files) != 1 ||
		manifest.Files[0].SHA512 != *row.SHA512Base64 ||
		manifest.Files[0].Size != int64(len(artifact)) {
		t.Fatalf("manifest 内容错误: %+v", manifest)
	}
	if manifest.ReleaseNotesByLocale["zh-CN"].Markdown == "" || manifest.ReleaseNotesByLocale["en-US"].Markdown == "" {
		t.Fatalf("manifest 缺少本地化说明: %+v", manifest.ReleaseNotesByLocale)
	}
	fileURL := manifest.Files[0].URL

	downloaded := request(t, router, http.MethodGet, fileURL, "", nil)
	if downloaded.Code != http.StatusOK || downloaded.Body.String() != string(artifact) {
		t.Fatalf("下载内容错误: %d %q", downloaded.Code, downloaded.Body.String())
	}
	if downloaded.Header().Get("X-Checksum-Sha512") != *row.SHA512Base64 {
		t.Fatalf("下载响应缺少校验和: %v", downloaded.Header())
	}

	ranged := request(t, router, http.MethodGet, fileURL, "", map[string]string{"Range": "bytes=0-6"})
	if ranged.Code != http.StatusPartialContent || ranged.Body.String() != "reactor" {
		t.Fatalf("Range 下载错误: %d %q", ranged.Code, ranged.Body.String())
	}
	if ranged.Header().Get("Content-Range") != "bytes 0-6/"+strconv.Itoa(len(artifact)) {
		t.Fatalf("Content-Range 错误: %v", ranged.Header())
	}
	invalidRange := request(t, router, http.MethodGet, fileURL, "", map[string]string{"Range": "bytes=0-1,3-4"})
	if invalidRange.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("多段 Range 应返回 416: %d %s", invalidRange.Code, invalidRange.Body.String())
	}

	releases := request(t, router, http.MethodGet, "/api/v1/releases/published", "", nil)
	if releases.Code != http.StatusOK || !strings.Contains(releases.Body.String(), `"version":"1.2.3"`) {
		t.Fatalf("公开版本列表错误: %d %s", releases.Code, releases.Body.String())
	}
	changelog := request(t, router, http.MethodGet, "/api/v1/releases/changelog?limit=10", "", nil)
	if changelog.Code != http.StatusOK || !strings.Contains(changelog.Body.String(), `"releaseNotesZh":"## 修复\n- 更新下载"`) {
		t.Fatalf("更新日志错误: %d %s", changelog.Code, changelog.Body.String())
	}

	if err := os.Remove(filePath); err != nil {
		t.Fatal(err)
	}
	missing := request(t, router, http.MethodGet, fileURL, "", nil)
	if missing.Code != http.StatusNotFound || !strings.Contains(missing.Body.String(), "REACTOR_UPDATE_FILE_DIR") {
		t.Fatalf("文件缺失未说明数据卷: %d %s", missing.Code, missing.Body.String())
	}

	deleted := request(t, router, http.MethodDelete, "/updates/releases/1", "", nil)
	if deleted.Code != http.StatusOK {
		t.Fatalf("删除失败: %d %s", deleted.Code, deleted.Body.String())
	}
	if _, err := os.Stat(filePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("删除后文件仍存在: %v", err)
	}
	empty := request(t, router, http.MethodGet, "/api/v1/releases/published", "", nil)
	if empty.Code != http.StatusOK || strings.Contains(empty.Body.String(), `"version":"1.2.3"`) {
		t.Fatalf("删除后仍出现在公开列表: %d %s", empty.Code, empty.Body.String())
	}
}
