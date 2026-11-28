package reactorupdates

import (
	"net/http"
	"strings"
	"testing"
)

func TestDownloadPageWithoutPublishedArtifacts(t *testing.T) {
	service := New().WithStorageDir(t.TempDir())
	service.store = newMemoryStore()
	router := updatesRouter(service)

	response := request(t, router, http.MethodGet, "/download", "", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("下载页 status=%d body=%s", response.Code, response.Body.String())
	}
	if !strings.Contains(response.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("下载页 Content-Type=%s", response.Header().Get("Content-Type"))
	}
	body := response.Body.String()
	if !strings.Contains(body, "当前还没有已发布的安装包") {
		t.Fatalf("无产物时没有明确空状态: %s", body)
	}
	if strings.Contains(body, "/api/v1/releases/electron/files/") {
		t.Fatalf("无产物时生成了假下载链接: %s", body)
	}
}

func TestDownloadPageUsesPublishedReleasesAndChangelog(t *testing.T) {
	service := New().WithStorageDir(t.TempDir()).WithMaxArtifactBytes(1024)
	service.store = newMemoryStore()
	router := updatesRouter(service)

	draft := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"linux-x64","channel":"stable","version":"9.9.9",
		"releaseName":"草稿版本","releaseNotesZh":"草稿说明"
	}`, map[string]string{"Content-Type": "application/json"})
	if draft.Code != http.StatusCreated {
		t.Fatalf("创建草稿失败: %d %s", draft.Code, draft.Body.String())
	}

	created := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"windows-x64","channel":"stable","version":"1.2.3",
		"releaseName":"Reactor 1.2.3","releaseNotesZh":"## 修复\n- 下载页",
		"releaseNotesEn":"## Fixes\n- Download page"
	}`, map[string]string{"Content-Type": "application/json"})
	if created.Code != http.StatusCreated {
		t.Fatalf("创建发布失败: %d %s", created.Code, created.Body.String())
	}
	uploaded := request(t, router, http.MethodPut, "/updates/releases/2/file", "installer-bytes",
		map[string]string{"X-File-Name": "Reactor Setup.exe"})
	if uploaded.Code != http.StatusOK {
		t.Fatalf("上传产物失败: %d %s", uploaded.Code, uploaded.Body.String())
	}
	published := request(t, router, http.MethodPatch, "/updates/releases/2", `{"published":true}`, nil)
	if published.Code != http.StatusOK {
		t.Fatalf("上线失败: %d %s", published.Code, published.Body.String())
	}

	response := request(t, router, http.MethodGet, "/download", "", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("下载页 status=%d body=%s", response.Code, response.Body.String())
	}
	body := response.Body.String()
	for _, want := range []string{
		"Reactor 1.2.3",
		"v1.2.3",
		"Reactor Setup.exe",
		"/api/v1/releases/electron/files/",
		"## 修复",
		"Windows（64 位）",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("下载页缺少 %q: %s", want, body)
		}
	}
	for _, unwanted := range []string{"草稿版本", "9.9.9", "草稿说明"} {
		if strings.Contains(body, unwanted) {
			t.Fatalf("下载页泄漏未发布草稿 %q: %s", unwanted, body)
		}
	}
}
