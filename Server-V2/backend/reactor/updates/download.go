package reactorupdates

import (
	"fmt"
	"html/template"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

var downloadPlatformLabels = map[string]string{
	"windows-x64":   "Windows（64 位）",
	"windows-arm64": "Windows（ARM64）",
	"windows-ia32":  "Windows（32 位）",
	"darwin-arm64":  "macOS（Apple 芯片）",
	"darwin-x64":    "macOS（Intel）",
	"linux-x64":     "Linux（x64）",
	"linux-arm64":   "Linux（ARM64）",
}

var downloadChannelLabels = map[string]string{
	"stable":  "正式版",
	"preview": "预览版",
}

type downloadReleaseView struct {
	Platform      string
	PlatformLabel string
	Channel       string
	ChannelLabel  string
	Version       string
	Name          string
	FileName      string
	SizeLabel     string
	PublishedAt   string
	DownloadPath  string
}

type downloadChangelogView struct {
	Version      string
	Channel      string
	ChannelLabel string
	Name         string
	Notes        string
	PublishedAt  string
}

type downloadPageView struct {
	Releases  []downloadReleaseView
	Changelog []downloadChangelogView
}

func (s *Service) publicDownloadPage(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	releases, err := s.store.ListLatestPublished(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	changelog, err := s.store.ListPublishedChangelog(r.Context(), 50)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	view := downloadPageView{
		Releases:  make([]downloadReleaseView, 0, len(releases)),
		Changelog: make([]downloadChangelogView, 0, len(changelog)),
	}
	for _, item := range releases {
		if item == nil || !item.hasArtifact() {
			continue
		}
		path := downloadPath(item.StoredName)
		if path == nil || strings.TrimSpace(*path) == "" {
			continue
		}
		view.Releases = append(view.Releases, downloadReleaseView{
			Platform:      item.Platform,
			PlatformLabel: platformLabel(item.Platform),
			Channel:       item.Channel,
			ChannelLabel:  channelLabel(item.Channel),
			Version:       item.Version,
			Name:          releaseName(item),
			FileName:      derefString(item.FileName),
			SizeLabel:     formatSize(item.SizeBytes),
			PublishedAt:   derefString(formatOptionalReleaseTime(item.PublishedAt)),
			DownloadPath:  *path,
		})
	}
	for _, item := range changelog {
		notesZh := strings.TrimSpace(derefString(item.ReleaseNotesZh))
		notesEn := strings.TrimSpace(derefString(item.ReleaseNotesEn))
		notes := notesZh
		if notes == "" {
			notes = notesEn
		}
		if notes == "" {
			continue
		}
		view.Changelog = append(view.Changelog, downloadChangelogView{
			Version: item.Version, Channel: item.Channel, ChannelLabel: channelLabel(item.Channel),
			Name: releaseName(item), Notes: notes, PublishedAt: derefString(formatOptionalReleaseTime(item.PublishedAt)),
		})
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if err := downloadPageTemplate.Execute(w, view); err != nil {
		return
	}
}

func platformLabel(value string) string {
	if label, ok := downloadPlatformLabels[value]; ok {
		return label
	}
	return value
}

func channelLabel(value string) string {
	if label, ok := downloadChannelLabels[value]; ok {
		return label
	}
	return value
}

func releaseName(item *release) string {
	if name := strings.TrimSpace(derefString(item.ReleaseName)); name != "" {
		return name
	}
	return "Reactor " + item.Version
}

func formatSize(value *int64) string {
	if value == nil || *value <= 0 {
		return ""
	}
	size := float64(*value)
	if size < 1024 {
		return fmt.Sprintf("%d B", *value)
	}
	if size < 1024*1024 {
		return fmt.Sprintf("%.1f KB", size/1024)
	}
	return fmt.Sprintf("%.1f MB", size/1024/1024)
}

var downloadPageTemplate = template.Must(template.New("download").Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>下载 Reactor</title>
<meta name="description" content="下载 Reactor 桌面端安装包与查看更新日志" />
<style>
  :root { color-scheme: dark; --bg:#161616; --panel:#1b1c20; --line:#2a2c31; --text:#e8eaee; --muted:#a3a8b2; --accent:#5b8df7; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; -webkit-font-smoothing:antialiased; }
  .wrap { max-width:900px; margin:0 auto; padding:0 24px; }
  header { border-bottom:1px solid var(--line); }
  .bar { height:60px; display:flex; align-items:center; gap:12px; }
  .brand { font-weight:700; font-size:16px; letter-spacing:-.2px; }
  .brand span { color:var(--muted); font-weight:400; font-size:13px; margin-left:6px; }
  main { padding:48px 0 96px; }
  h1 { font-size:clamp(28px,4vw,40px); margin:0 0 12px; letter-spacing:-.4px; }
  .sub { color:var(--muted); line-height:1.7; margin:0 0 36px; }
  h2 { font-size:18px; margin:36px 0 14px; }
  .list { display:grid; gap:14px; }
  .card { display:flex; align-items:center; justify-content:space-between; gap:18px; flex-wrap:wrap; border:1px solid var(--line); border-radius:12px; padding:18px 20px; background:var(--panel); }
  .name { font-weight:600; font-size:15px; }
  .meta { color:var(--muted); font-size:13px; margin-top:6px; line-height:1.7; }
  .ver { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; color:#8b9099; margin-top:4px; }
  .btn { flex:none; display:inline-block; background:var(--accent); color:#fff; text-decoration:none; padding:10px 20px; border-radius:999px; font-size:14px; font-weight:600; }
  .btn:hover { filter:brightness(1.08); }
  .empty { border:1px dashed var(--line); border-radius:12px; padding:28px; text-align:center; color:var(--muted); line-height:1.8; }
  .notes { white-space:pre-wrap; color:var(--muted); font-size:13px; line-height:1.7; margin-top:8px; }
  .foot { margin-top:40px; color:#6d727b; font-size:12.5px; line-height:1.8; }
</style>
</head>
<body>
<header><div class="wrap bar"><div class="brand">Reactor<span>数智堆脑</span></div></div></header>
<main class="wrap">
  <h1>下载 Reactor 桌面端</h1>
  <p class="sub">这里只列出已在 Server-V2 发布且产物已上传的版本。没有产物时不会生成下载链接。</p>
  <h2>可用安装包</h2>
  <div class="list">
  {{if .Releases}}
    {{range .Releases}}
    <div class="card">
      <div>
        <div class="name">{{.Name}}</div>
        <div class="meta">{{.PlatformLabel}} · {{.ChannelLabel}}{{if .SizeLabel}} · {{.SizeLabel}}{{end}}</div>
        <div class="ver">v{{.Version}}{{if .FileName}} · {{.FileName}}{{end}}{{if .PublishedAt}} · {{.PublishedAt}}{{end}}</div>
      </div>
      <a class="btn" href="{{.DownloadPath}}" download>下载</a>
    </div>
    {{end}}
  {{else}}
    <div class="empty">当前还没有已发布的安装包。请联系内网管理员在管理台上传并上线一个版本。</div>
  {{end}}
  </div>
  <h2>更新日志</h2>
  <div class="list">
  {{if .Changelog}}
    {{range .Changelog}}
    <div class="card">
      <div>
        <div class="name">{{.Name}}</div>
        <div class="meta">v{{.Version}} · {{.ChannelLabel}}{{if .PublishedAt}} · {{.PublishedAt}}{{end}}</div>
        <div class="notes">{{.Notes}}</div>
      </div>
    </div>
    {{end}}
  {{else}}
    <div class="empty">暂无更新说明。</div>
  {{end}}
  </div>
  <p class="foot">下载链接复用公开产物接口，支持断点续传。若链接失效，请联系管理员检查更新产物数据卷。</p>
</main>
</body>
</html>`))
