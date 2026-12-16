// Command load-resources 在部署阶段把随包的外部资源（标准库清单、插件、技能、专家）
// 通过管理台 API 幂等导入 Server-V2。
//
// 资源目录结构由 build_bundle.py 生成：
//
//	standards/standards.xlsx
//	plugins/plugins.json + *.zip + icons/
//	skills/*.zip + skill-icons/
//	experts/experts.json + avatars/
//
// 只依赖 Go 标准库，编译后作为静态二进制随部署包分发。
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type client struct {
	base   string
	http   *http.Client
	cookie string
}

type uploadFile struct {
	field string
	name  string
	path  string
}

func (u uploadFile) open() (io.ReadCloser, error) {
	if u.path == "" {
		return nil, errors.New("file path empty")
	}
	return os.Open(u.path)
}

func (c *client) request(method, path string, body io.Reader, contentType string, headers map[string]string) (int, []byte, *http.Response, error) {
	req, err := http.NewRequest(method, c.base+path, body)
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("User-Agent", "reactor-resource-loader/1.0")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c.cookie != "" {
		req.Header.Set("Cookie", "monkeyai_session="+c.cookie)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return resp.StatusCode, nil, resp, err
	}
	return resp.StatusCode, data, resp, nil
}

func (c *client) requestJSON(method, path string, payload any, headers map[string]string) (int, []byte, *http.Response, error) {
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, nil, err
		}
		body = bytes.NewReader(raw)
	}
	return c.request(method, path, body, "application/json", headers)
}

func (c *client) requestMultipart(method, path string, fields map[string]string, files []uploadFile, headers map[string]string) (int, []byte, *http.Response, error) {
	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	contentType := mw.FormDataContentType()
	go func() {
		var writeErr error
		keys := make([]string, 0, len(fields))
		for k := range fields {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if writeErr = mw.WriteField(k, fields[k]); writeErr != nil {
				break
			}
		}
		for _, f := range files {
			if writeErr != nil {
				break
			}
			part, err := mw.CreateFormFile(f.field, f.name)
			if err != nil {
				writeErr = err
				break
			}
			file, err := f.open()
			if err != nil {
				writeErr = err
				break
			}
			_, err = io.Copy(part, file)
			_ = file.Close()
			if err != nil {
				writeErr = err
				break
			}
		}
		if writeErr == nil {
			writeErr = mw.Close()
		}
		_ = pw.CloseWithError(writeErr)
	}()
	return c.request(method, path, pr, contentType, headers)
}

func (c *client) login(user, password string) error {
	status, body, resp, err := c.requestJSON(http.MethodPost, "/api/auth/v1/admin/login", map[string]string{
		"email": user, "password": password,
	}, nil)
	if err != nil {
		return fmt.Errorf("登录管理接口失败: %w", err)
	}
	if status != http.StatusOK {
		return fmt.Errorf("登录管理接口失败: HTTP %d %s", status, strings.TrimSpace(string(body)))
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name == "monkeyai_session" && cookie.Value != "" {
			c.cookie = cookie.Value
			return nil
		}
	}
	return errors.New("登录成功但响应里没有 monkeyai_session Cookie")
}

func jsonObject(data []byte) map[string]any {
	var m map[string]any
	_ = json.Unmarshal(data, &m)
	return m
}

func numberText(v any) string {
	switch value := v.(type) {
	case float64:
		return strconv.FormatInt(int64(value), 10)
	case string:
		return value
	case nil:
		return ""
	default:
		return fmt.Sprint(value)
	}
}

type existingItem struct {
	id       string
	revision string
	version  string
}

func (c *client) listItems(path string) ([]map[string]any, error) {
	status, body, _, err := c.request(http.MethodGet, path, nil, "", nil)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("GET %s HTTP %d %s", path, status, strings.TrimSpace(string(body)))
	}
	obj := jsonObject(body)
	raw, _ := obj["items"].([]any)
	items := make([]map[string]any, 0, len(raw))
	for _, entry := range raw {
		if m, ok := entry.(map[string]any); ok {
			items = append(items, m)
		}
	}
	return items, nil
}

func findResource(c *client, listPath, name string) (existingItem, bool, error) {
	items, err := c.listItems(listPath)
	if err != nil {
		return existingItem{}, false, err
	}
	for _, item := range items {
		if item["deleted_at"] != nil {
			continue
		}
		if fmt.Sprint(item["name"]) == name {
			return existingItem{
				id:       numberText(item["id"]),
				revision: numberText(item["revision"]),
				version:  numberText(item["version"]),
			}, true, nil
		}
	}
	return existingItem{}, false, nil
}

type pluginEntry struct {
	Name        string `json:"name"`
	Version     string `json:"version"`
	File        string `json:"file"`
	DisplayName string `json:"displayName"`
	Description string `json:"description"`
	Category    string `json:"category"`
	Author      string `json:"author"`
	IconFile    string `json:"iconFile"`
}

type expertEntry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
	AvatarFile  string `json:"avatarFile"`
}

type result struct {
	ok     int
	skip   int
	failed int
}

func (r *result) fail(label string, format string, args ...any) {
	r.failed++
	fmt.Printf("  FAIL %-28s %s\n", label, fmt.Sprintf(format, args...))
}

func findIcon(dir, name string) string {
	for _, ext := range []string{".png", ".jpg", ".jpeg", ".webp", ".svg"} {
		p := filepath.Join(dir, name+ext)
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func loadStandards(c *client, dir string, dryRun bool, res *result) {
	path := filepath.Join(dir, "standards", "standards.xlsx")
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		fmt.Println("  SKIP 标准库清单（未找到 standards/standards.xlsx）")
		res.skip++
		return
	}
	if dryRun {
		fmt.Printf("  DRY  标准库清单 %s (%.0f KB)\n", filepath.Base(path), float64(info.Size())/1024)
		res.ok++
		return
	}
	status, body, _, err := c.requestMultipart(http.MethodPost, "/api/admin/v1/standards/import-excel", nil,
		[]uploadFile{{field: "file", name: filepath.Base(path), path: path}}, nil)
	if err != nil {
		res.fail("标准库清单", "%v", err)
		return
	}
	if status != http.StatusOK {
		res.fail("标准库清单", "HTTP %d %s", status, strings.TrimSpace(string(body)))
		return
	}
	obj := jsonObject(body)
	fmt.Printf("  OK   标准库清单 imported=%s skipped=%s invalid=%s\n",
		numberText(obj["inserted"]), numberText(obj["skipped"]), numberText(obj["invalid"]))
	res.ok++
}

func loadSkills(c *client, dir string, dryRun bool, res *result) {
	pattern := filepath.Join(dir, "skills", "*.zip")
	files, _ := filepath.Glob(pattern)
	sort.Strings(files)
	if len(files) == 0 {
		fmt.Println("  SKIP 技能（skills/ 下没有 zip）")
		return
	}
	fmt.Printf("== 技能 %d ==\n", len(files))
	for _, zipPath := range files {
		name := strings.TrimSuffix(filepath.Base(zipPath), ".zip")
		if dryRun {
			icon := findIcon(filepath.Join(dir, "skill-icons"), name)
			fmt.Printf("  DRY  技能 %-26s icon=%v\n", name, icon != "")
			res.ok++
			continue
		}
		metadata, _ := json.Marshal(map[string]any{
			"name": name,
			"grants": []map[string]any{
				{"all_users": true, "usage_requirement": "optional"},
			},
		})
		existing, found, err := findResource(c, "/api/admin/v1/skills?limit=500", name)
		if err != nil {
			res.fail(name, "查询既有技能失败: %v", err)
			continue
		}
		var status int
		var body []byte
		if found {
			status, body, _, err = c.requestMultipart(http.MethodPut, "/api/admin/v1/skills/"+url.PathEscape(existing.id)+"/package",
				map[string]string{"metadata": string(metadata)},
				[]uploadFile{{field: "package", name: name + ".zip", path: zipPath}},
				map[string]string{"If-Match": `"` + existing.revision + `"`})
		} else {
			status, body, _, err = c.requestMultipart(http.MethodPost, "/api/admin/v1/skills",
				map[string]string{"metadata": string(metadata)},
				[]uploadFile{{field: "package", name: name + ".zip", path: zipPath}}, nil)
		}
		if err != nil {
			res.fail(name, "上传技能失败: %v", err)
			continue
		}
		if status != http.StatusOK && status != http.StatusCreated {
			res.fail(name, "HTTP %d %s", status, strings.TrimSpace(string(body)))
			continue
		}
		id := existing.id
		if obj := jsonObject(body); numberText(obj["id"]) != "" {
			id = numberText(obj["id"])
		}
		tag := "新建"
		if found {
			tag = "更新"
		}
		if id == "" {
			res.fail(name, "响应缺少技能 id")
			continue
		}
		if iconPath := findIcon(filepath.Join(dir, "skill-icons"), name); iconPath != "" {
			iconStatus, iconBody, _, iconErr := c.requestMultipart(http.MethodPut, "/api/admin/v1/skills/"+url.PathEscape(id)+"/icon", nil,
				[]uploadFile{{field: "icon", name: filepath.Base(iconPath), path: iconPath}}, nil)
			if iconErr != nil || (iconStatus != http.StatusOK && iconStatus != http.StatusCreated) {
				if iconErr != nil {
					res.fail(name, "%s技能成功但上传图标失败: %v", tag, iconErr)
				} else {
					res.fail(name, "%s技能成功但上传图标失败: HTTP %d %s", tag, iconStatus, strings.TrimSpace(string(iconBody)))
				}
				continue
			}
		}
		fmt.Printf("  OK   %s技能 %-24s id=%s\n", tag, name, id)
		res.ok++
	}
}

func loadExperts(c *client, dir string, dryRun bool, res *result) {
	manifestPath := filepath.Join(dir, "experts", "experts.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		fmt.Println("  SKIP 专家（未找到 experts/experts.json）")
		return
	}
	var experts []expertEntry
	if err := json.Unmarshal(raw, &experts); err != nil {
		res.fail("专家清单", "解析 experts.json 失败: %v", err)
		return
	}
	fmt.Printf("== 专家 %d ==\n", len(experts))
	for _, exp := range experts {
		if dryRun {
			fmt.Printf("  DRY  专家 %-26s prompt=%d字 avatar=%s\n", exp.Name, len([]rune(exp.Prompt)), exp.AvatarFile)
			res.ok++
			continue
		}
		avatarPath := filepath.Join(dir, "experts", "avatars", exp.AvatarFile)
		if info, err := os.Stat(avatarPath); err != nil || info.IsDir() {
			res.fail(exp.Name, "缺少头像文件 %s", exp.AvatarFile)
			continue
		}
		metadata, _ := json.Marshal(map[string]any{
			"name":        exp.Name,
			"description": exp.Description,
			"prompt":      exp.Prompt,
			"enabled":     true,
			"grants": []map[string]any{
				{"all_users": true, "usage_requirement": "optional"},
			},
		})
		existing, found, err := findResource(c, "/api/admin/v1/experts?limit=500", exp.Name)
		if err != nil {
			res.fail(exp.Name, "查询既有专家失败: %v", err)
			continue
		}
		var status int
		var body []byte
		if found {
			status, body, _, err = c.requestMultipart(http.MethodPut, "/api/admin/v1/experts/"+url.PathEscape(existing.id),
				map[string]string{"metadata": string(metadata)},
				[]uploadFile{{field: "avatar", name: filepath.Base(avatarPath), path: avatarPath}},
				map[string]string{"If-Match": `"` + existing.revision + `"`})
		} else {
			status, body, _, err = c.requestMultipart(http.MethodPost, "/api/admin/v1/experts",
				map[string]string{"metadata": string(metadata)},
				[]uploadFile{{field: "avatar", name: filepath.Base(avatarPath), path: avatarPath}}, nil)
		}
		if err != nil {
			res.fail(exp.Name, "保存专家失败: %v", err)
			continue
		}
		if status != http.StatusOK && status != http.StatusCreated {
			res.fail(exp.Name, "HTTP %d %s", status, strings.TrimSpace(string(body)))
			continue
		}
		tag := "新建"
		if found {
			tag = "更新"
		}
		fmt.Printf("  OK   %s专家 %-24s\n", tag, exp.Name)
		res.ok++
	}
}

func loadPlugins(c *client, dir string, dryRun bool, res *result) {
	manifestPath := filepath.Join(dir, "plugins", "plugins.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		fmt.Println("  SKIP 插件（未找到 plugins/plugins.json）")
		return
	}
	var plugins []pluginEntry
	if err := json.Unmarshal(raw, &plugins); err != nil {
		res.fail("插件清单", "解析 plugins.json 失败: %v", err)
		return
	}
	fmt.Printf("== 插件 %d ==\n", len(plugins))
	existingItems, listErr := c.listItems("/api/admin/v1/plugins?pageSize=200")
	if dryRun {
		existingItems, listErr = nil, nil
	}
	if listErr != nil {
		res.fail("插件清单", "查询既有插件失败: %v", listErr)
		return
	}
	exists := map[string]existingItem{}
	for _, item := range existingItems {
		key := fmt.Sprint(item["name"]) + "@" + fmt.Sprint(item["version"])
		exists[key] = existingItem{id: numberText(item["id"]), revision: numberText(item["revision"])}
	}
	for _, plug := range plugins {
		zipPath := filepath.Join(dir, "plugins", plug.File)
		info, statErr := os.Stat(zipPath)
		if statErr != nil || info.IsDir() {
			res.fail(plug.Name, "缺少插件包 %s", plug.File)
			continue
		}
		if dryRun {
			fmt.Printf("  DRY  插件 %-26s %s (%.1f MB)\n", plug.Name, plug.Version, float64(info.Size())/(1024*1024))
			res.ok++
			continue
		}
		key := plug.Name + "@" + plug.Version
		if _, ok := exists[key]; ok {
			fmt.Printf("  SKIP 插件 %-26s %s 已存在\n", plug.Name, plug.Version)
			res.skip++
			continue
		}
		fields := map[string]string{
			"display_name": plug.DisplayName,
			"category":     plug.Category,
			"description":  plug.Description,
			"author":       plug.Author,
		}
		files := []uploadFile{{field: "package", name: plug.File, path: zipPath}}
		if plug.IconFile != "" {
			iconPath := filepath.Join(dir, "plugins", "icons", plug.IconFile)
			if iconInfo, err := os.Stat(iconPath); err == nil && !iconInfo.IsDir() {
				files = append(files, uploadFile{field: "icon", name: plug.IconFile, path: iconPath})
			}
		}
		status, body, _, err := c.requestMultipart(http.MethodPost, "/api/admin/v1/plugins", fields, files, nil)
		if err != nil {
			res.fail(plug.Name, "上传插件失败: %v", err)
			continue
		}
		if status == http.StatusConflict {
			fmt.Printf("  SKIP 插件 %-26s %s 已存在（409）\n", plug.Name, plug.Version)
			res.skip++
			continue
		}
		if status != http.StatusCreated && status != http.StatusOK {
			res.fail(plug.Name, "HTTP %d %s", status, strings.TrimSpace(string(body)))
			continue
		}
		fmt.Printf("  OK   新建插件 %-24s %s\n", plug.Name, plug.Version)
		res.ok++
	}
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func main() {
	base := flag.String("base", envOr("REACTOR_LOAD_BASE_URL", "http://control:8080"), "Server-V2 control 管理接口地址")
	dir := flag.String("dir", envOr("REACTOR_RESOURCES_DIR", "/resources/bundle"), "资源目录")
	user := flag.String("user", envOr("REACTOR_ADMIN_USER", "admin"), "管理员账号")
	only := flag.String("only", "", "只加载指定类别，逗号分隔：standards,skills,experts,plugins")
	dryRun := flag.Bool("dry-run", false, "只校验资源目录并打印计划，不登录也不写服务端")
	flag.Parse()

	selected := map[string]bool{}
	for _, item := range strings.Split(*only, ",") {
		if item = strings.TrimSpace(item); item != "" {
			selected[item] = true
		}
	}
	enabled := func(kind string) bool { return len(selected) == 0 || selected[kind] }

	if _, err := os.Stat(*dir); err != nil {
		fmt.Fprintf(os.Stderr, "资源目录不可用: %v\n", err)
		os.Exit(1)
	}
	c := &client{
		base: strings.TrimRight(*base, "/"),
		http: &http.Client{Timeout: 20 * time.Minute},
	}
	if !*dryRun {
		if err := c.login(*user, os.Getenv("REACTOR_ADMIN_PASSWORD")); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(3)
		}
	}

	res := &result{}
	if enabled("standards") {
		fmt.Println("== 标准库清单 ==")
		loadStandards(c, *dir, *dryRun, res)
	}
	if enabled("skills") {
		loadSkills(c, *dir, *dryRun, res)
	}
	if enabled("experts") {
		loadExperts(c, *dir, *dryRun, res)
	}
	if enabled("plugins") {
		loadPlugins(c, *dir, *dryRun, res)
	}
	fmt.Printf("\n完成：成功 %d / 跳过 %d / 失败 %d\n", res.ok, res.skip, res.failed)
	if res.failed > 0 {
		os.Exit(1)
	}
}
