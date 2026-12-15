package reactorresourcepack

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func packRouter(service *Service) http.Handler {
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

// testPackArchive 生成合法资源包 ZIP；manifest 非空时在根目录写入 pack.json。
func testPackArchive(t *testing.T, manifest *packManifest) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	entry, err := writer.Create("engines/README.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("pack")); err != nil {
		t.Fatal(err)
	}
	if manifest != nil {
		raw, err := json.Marshal(manifest)
		if err != nil {
			t.Fatal(err)
		}
		file, err := writer.Create("pack.json")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write(raw); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func decodeResponse[T any](t *testing.T, recorder *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(recorder.Body.Bytes(), &value); err != nil {
		t.Fatalf("解析响应失败: %v body=%s", err, recorder.Body.String())
	}
	return value
}

func TestResourcePackRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	service := New()
	service.RegisterAdmin(router)
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/resource-packs"},
		{http.MethodPost, "/resource-packs"},
		{http.MethodPut, "/resource-packs/1/file"},
		{http.MethodPatch, "/resource-packs/1"},
		{http.MethodDelete, "/resource-packs/1"},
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
		{http.MethodGet, "/api/v1/resource-packs"},
		{http.MethodGet, "/api/v1/resource-packs/files/abc.zip"},
	} {
		if !public.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("公开路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestResourcePackValidationBeforeDatabase(t *testing.T) {
	router := packRouter(New())
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
		header map[string]string
	}{
		{"创建空对象", http.MethodPost, "/resource-packs", `{}`, nil},
		{"创建非法平台", http.MethodPost, "/resource-packs", `{"platform":"win32-x64","version":"1.0.0"}`, nil},
		{"创建缺版本", http.MethodPost, "/resource-packs", `{"platform":"windows-x64"}`, nil},
		{"版本含控制字符", http.MethodPost, "/resource-packs", `{"platform":"windows-x64","version":"1.0\u0000"}`, nil},
		{"列表分页非法", http.MethodGet, "/resource-packs?page=0", "", nil},
		{"列表分页超上限", http.MethodGet, "/resource-packs?pageSize=201", "", nil},
		{"列表发布筛选非法", http.MethodGet, "/resource-packs?published=maybe", "", nil},
		{"上传缺文件名", http.MethodPut, "/resource-packs/1/file", "abc", nil},
		{"上传空文件", http.MethodPut, "/resource-packs/1/file", "", map[string]string{"X-File-Name": "pack.zip"}},
		{"公开列表缺平台", http.MethodGet, "/api/v1/resource-packs", "", nil},
		{"公开列表平台非法", http.MethodGet, "/api/v1/resource-packs?platform=mac-amd64", "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := request(t, router, tc.method, tc.path, tc.body, tc.header)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestResourcePackAdminAndPublicFlow(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(1024)
	store := newMemoryStore()
	service.store = store
	router := packRouter(service)

	created := request(t, router, http.MethodPost, "/resource-packs",
		`{"platform":"windows-x86_64","version":"1.0.0","notes":"LibreOffice 24.8"}`,
		map[string]string{"Content-Type": "application/json"})
	if created.Code != http.StatusCreated {
		t.Fatalf("创建失败: %d %s", created.Code, created.Body.String())
	}
	createBody := decodeResponse[struct {
		Pack adminPack `json:"pack"`
	}](t, created)
	if createBody.Pack.Platform != "windows-x64" || createBody.Pack.Published || createBody.Pack.HasArtifact {
		t.Fatalf("创建结果未归一化: %+v", createBody.Pack)
	}
	id := createBody.Pack.ID

	duplicate := request(t, router, http.MethodPost, "/resource-packs",
		`{"platform":"windows-x64","version":"1.0.0"}`,
		map[string]string{"Content-Type": "application/json"})
	if duplicate.Code != http.StatusConflict || !strings.Contains(duplicate.Body.String(), "resource_pack_exists") {
		t.Fatalf("重复版本应返回 409 resource_pack_exists: %d %s", duplicate.Code, duplicate.Body.String())
	}

	publishWithoutArtifact := request(t, router, http.MethodPatch, "/resource-packs/1", `{"published":true}`, nil)
	if publishWithoutArtifact.Code != http.StatusConflict ||
		!strings.Contains(publishWithoutArtifact.Body.String(), "resource_pack_artifact_required") {
		t.Fatalf("无产物发布应返回 409: %d %s", publishWithoutArtifact.Code, publishWithoutArtifact.Body.String())
	}

	artifact := testPackArchive(t, nil)
	uploaded := request(t, router, http.MethodPut, "/resource-packs/1/file", string(artifact),
		map[string]string{"X-File-Name": "LibreOffice-24.8.zip"})
	if uploaded.Code != http.StatusOK {
		t.Fatalf("上传失败: %d %s", uploaded.Code, uploaded.Body.String())
	}
	row := store.row(id)
	if row == nil || !row.hasArtifact() || row.StoredName == nil {
		t.Fatalf("产物元数据未登记: %+v", row)
	}
	wantHash := sha256.Sum256(artifact)
	if *row.SHA256Hex != hex.EncodeToString(wantHash[:]) {
		t.Fatalf("登记 sha256 错误: %s", *row.SHA256Hex)
	}
	filePath := filepath.Join(dir, *row.StoredName)
	if _, err := os.Stat(filePath); err != nil {
		t.Fatalf("产物未落盘: %v", err)
	}
	if parts, _ := filepath.Glob(filepath.Join(dir, "*.part")); len(parts) != 0 {
		t.Fatalf("不应残留 .part: %v", parts)
	}

	published := request(t, router, http.MethodPatch, "/resource-packs/1", `{"published":true}`, nil)
	if published.Code != http.StatusOK {
		t.Fatalf("发布失败: %d %s", published.Code, published.Body.String())
	}
	replacePublished := request(t, router, http.MethodPut, "/resource-packs/1/file", "new-bytes",
		map[string]string{"X-File-Name": "LibreOffice-24.8.zip"})
	if replacePublished.Code != http.StatusConflict ||
		!strings.Contains(replacePublished.Body.String(), "resource_pack_published") {
		t.Fatalf("已发布记录替换产物应返回 409: %d %s", replacePublished.Code, replacePublished.Body.String())
	}

	listed := request(t, router, http.MethodGet, "/resource-packs?platform=windows-x64&published=true", "", nil)
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"total":1`) {
		t.Fatalf("列表筛选错误: %d %s", listed.Code, listed.Body.String())
	}

	// 同平台再发一个更高版本，公开列表应按 published_at 倒序返回两个版本。
	second := request(t, router, http.MethodPost, "/resource-packs",
		`{"platform":"windows-x64","version":"1.1.0"}`, map[string]string{"Content-Type": "application/json"})
	if second.Code != http.StatusCreated {
		t.Fatalf("创建第二版本失败: %d %s", second.Code, second.Body.String())
	}
	secondID := decodeResponse[struct {
		Pack adminPack `json:"pack"`
	}](t, second).Pack.ID
	secondPath := "/resource-packs/" + strconv.FormatInt(secondID, 10)
	if recorder := request(t, router, http.MethodPut, secondPath+"/file", string(testPackArchive(t, nil)),
		map[string]string{"X-File-Name": "LibreOffice-24.8.1.zip"}); recorder.Code != http.StatusOK {
		t.Fatalf("第二版本上传失败: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := request(t, router, http.MethodPatch, secondPath, `{"published":true}`, nil); recorder.Code != http.StatusOK {
		t.Fatalf("第二版本发布失败: %d %s", recorder.Code, recorder.Body.String())
	}

	public := request(t, router, http.MethodGet, "/api/v1/resource-packs?platform=windows-x86_64", "", nil)
	if public.Code != http.StatusOK {
		t.Fatalf("公开列表失败: %d %s", public.Code, public.Body.String())
	}
	publicBody := decodeResponse[struct {
		Packs []publicPack `json:"packs"`
	}](t, public)
	if len(publicBody.Packs) != 2 || publicBody.Packs[0].Version != "1.1.0" || publicBody.Packs[1].Version != "1.0.0" {
		t.Fatalf("公开列表应只含已发布且倒序: %+v", publicBody.Packs)
	}
	if publicBody.Packs[0].SHA256 == nil || *publicBody.Packs[0].SHA256 == "" ||
		publicBody.Packs[0].DownloadPath == nil {
		t.Fatalf("公开列表缺少摘要或下载地址: %+v", publicBody.Packs[0])
	}
	if got := request(t, router, http.MethodGet, "/api/v1/resource-packs?platform=linux-x64", "", nil); got.Code != http.StatusOK ||
		!strings.Contains(got.Body.String(), `"packs":[]`) {
		t.Fatalf("无同平台资源时应返回空列表: %d %s", got.Code, got.Body.String())
	}

	fileURL := *publicBody.Packs[1].DownloadPath
	downloaded := request(t, router, http.MethodGet, fileURL, "", nil)
	if downloaded.Code != http.StatusOK || downloaded.Body.String() != string(artifact) {
		t.Fatalf("下载内容错误: %d %q", downloaded.Code, downloaded.Body.String())
	}
	if downloaded.Header().Get("X-Checksum-Sha256") != *row.SHA256Hex {
		t.Fatalf("下载响应缺少校验和: %v", downloaded.Header())
	}
	if disposition := downloaded.Header().Get("Content-Disposition"); !strings.Contains(disposition, "LibreOffice-24.8.zip") {
		t.Fatalf("下载响应缺少原始文件名: %q", disposition)
	}

	ranged := request(t, router, http.MethodGet, fileURL, "", map[string]string{"Range": "bytes=0-7"})
	if ranged.Code != http.StatusPartialContent || ranged.Body.String() != string(artifact[:8]) {
		t.Fatalf("Range 下载错误: %d %q", ranged.Code, ranged.Body.String())
	}
	if ranged.Header().Get("Content-Range") != "bytes 0-7/"+strconv.Itoa(len(artifact)) {
		t.Fatalf("Content-Range 错误: %v", ranged.Header())
	}
	if invalid := request(t, router, http.MethodGet, fileURL, "", map[string]string{"Range": "bytes=0-1,3-4"}); invalid.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("多段 Range 应返回 416: %d %s", invalid.Code, invalid.Body.String())
	}

	if err := os.Remove(filePath); err != nil {
		t.Fatal(err)
	}
	missing := request(t, router, http.MethodGet, fileURL, "", nil)
	if missing.Code != http.StatusNotFound || !strings.Contains(missing.Body.String(), "resource_pack_file_missing") {
		t.Fatalf("文件缺失未返回 resource_pack_file_missing: %d %s", missing.Code, missing.Body.String())
	}

	deleted := request(t, router, http.MethodDelete, "/resource-packs/1", "", nil)
	if deleted.Code != http.StatusOK || !strings.Contains(deleted.Body.String(), `"ok":true`) {
		t.Fatalf("删除失败: %d %s", deleted.Code, deleted.Body.String())
	}
	empty := request(t, router, http.MethodGet, "/api/v1/resource-packs?platform=windows-x64", "", nil)
	if empty.Code != http.StatusOK || strings.Contains(empty.Body.String(), `"version":"1.0.0"`) {
		t.Fatalf("删除后仍出现在公开列表: %d %s", empty.Code, empty.Body.String())
	}
	if again := request(t, router, http.MethodDelete, "/resource-packs/1", "", nil); again.Code != http.StatusNotFound {
		t.Fatalf("重复删除应返回 404: %d %s", again.Code, again.Body.String())
	}
}

func TestResourcePackArtifactSizeLimit(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(8)
	store := newMemoryStore()
	service.store = store
	if _, err := store.Create(t.Context(), createPackFields{Platform: "windows-x64", Version: "1.0.0"}, nil); err != nil {
		t.Fatal(err)
	}
	router := packRouter(service)

	// Content-Length 已声明超限：直接拒绝，不读请求体。
	declared := request(t, router, http.MethodPut, "/resource-packs/1/file", "0123456789",
		map[string]string{"X-File-Name": "pack.zip"})
	if declared.Code != http.StatusBadRequest || !strings.Contains(declared.Body.String(), "artifact_too_large") {
		t.Fatalf("声明长度超限应返回 400: %d %s", declared.Code, declared.Body.String())
	}

	// 分块上传没有 Content-Length：流式写入时按上限截断。
	streamReq := httptest.NewRequest(http.MethodPut, "/resource-packs/1/file", strings.NewReader("0123456789"))
	streamReq.ContentLength = -1
	streamReq.Header.Set("X-File-Name", "pack.zip")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, streamReq)
	if recorder.Code != http.StatusBadRequest || !strings.Contains(recorder.Body.String(), "artifact_too_large") {
		t.Fatalf("流式超限应返回 400: %d %s", recorder.Code, recorder.Body.String())
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("超限上传不应留下产物: %v", entries)
	}
	if row := store.row(1); row.hasArtifact() {
		t.Fatalf("超限上传不应登记产物: %+v", row)
	}
}

func TestPackEnvConfig(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(packFileDirEnv, dir)
	t.Setenv(packMaxBytesEnv, "4096")
	service := New()
	if service.fileDir != dir || service.maxArtifactBytes != 4096 {
		t.Fatalf("环境变量未生效: dir=%q max=%d", service.fileDir, service.maxArtifactBytes)
	}
	t.Setenv(packFileDirEnv, "")
	t.Setenv(packMaxBytesEnv, "")
	defaults := New()
	if defaults.fileDir != defaultPackFileDir || defaults.maxArtifactBytes != 1<<31 {
		t.Fatalf("默认配置错误: dir=%q max=%d", defaults.fileDir, defaults.maxArtifactBytes)
	}
}

func TestResourcePackNotFound(t *testing.T) {
	service := New().WithStorageDir(t.TempDir())
	service.store = newMemoryStore()
	router := packRouter(service)
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPatch, "/resource-packs/9", `{"published":true}`},
		{http.MethodDelete, "/resource-packs/9", ""},
	} {
		recorder := request(t, router, tc.method, tc.path, tc.body, nil)
		if recorder.Code != http.StatusNotFound {
			t.Fatalf("%s %s 应返回 404: %d %s", tc.method, tc.path, recorder.Code, recorder.Body.String())
		}
	}
	if recorder := request(t, router, http.MethodGet, "/api/v1/resource-packs/files/missing.zip", "", nil); recorder.Code != http.StatusNotFound {
		t.Fatalf("未知产物应返回 404: %d %s", recorder.Code, recorder.Body.String())
	}
}
