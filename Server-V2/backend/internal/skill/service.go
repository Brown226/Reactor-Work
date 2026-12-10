package skill

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/skill/sqlc"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type Service struct {
	CRUD    *resource.CRUD
	storage resource.Storage
	store   *resource.Store
}

func NewService(store *resource.Store, storage resource.Storage) *Service {
	s := &Service{store: store, storage: storage}
	s.CRUD = resource.NewCRUD(store, resource.Definition{Kind: "skill", Repository: func(q resource.Queryer) resource.Repository { return sqlc.New(q) }, Path: "/skills", Fields: []string{"name", "description", "package_file_name", "package_s3_key", "package_size_bytes", "package_sha256", "file_count", "enabled", "package_kind", "package_contents", "name_i18n", "description_i18n"}, UserFields: []string{"name", "description", "content", "tag_ids", "package_bytes"}, OverrideFields: []string{"name", "description", "name_i18n"}, AllowImportedEnabled: true, Hidden: []string{"package_s3_key"}, Validate: s.validate, Decorate: s.decorate, Persist: s.tags, References: func(ctx context.Context, tx pgx.Tx, id string) ([]resource.Object, error) {
		return resource.DecodeObjects(sqlc.New(tx).ListReferences(ctx, id))
	}})
	return s
}
func (s *Service) read(ctx context.Context, object resource.Object) (Package, error) {
	r, err := s.storage.Get(ctx, object.String("package_s3_key"))
	if err != nil {
		return Package{}, err
	}
	defer func() {
		if err := r.Close(); err != nil {
			logging.Event(ctx, slog.Default(), slog.LevelError, "skill.operation.error", "关闭技能包读取流失败", "module", "skill", "operation", "read", "skill_id", object.String("id"), "error", err)
		}
	}()
	b, err := io.ReadAll(io.LimitReader(r, MaxPackage+1))
	if err != nil {
		return Package{}, err
	}
	p, err := Parse(b)
	if err != nil || int64(len(b)) != object.Int("package_size_bytes") || p.SHA != object.String("package_sha256") {
		if err != nil {
			slog.WarnContext(ctx, "操作失败", "module", "skill", "operation", "read", "error", err)
		}
		return Package{}, &resource.Error{Status: 502, Code: "storage_corrupted", Message: "技能包大小或摘要不一致，请重新上传"}
	}
	return p, nil
}
func (s *Service) validate(ctx context.Context, tx pgx.Tx, in, old resource.Object) error {
	var err error
	data, uploaded := in["package_bytes"].([]byte)
	// Reactor：单技能与打包技能互斥解析（ParseAny：pack 失败回退 single）。
	var kind string
	var single Package
	var pack PackPackage
	if uploaded {
		kind, single, pack, err = ParseAny(data)
		if err != nil {
			return resource.InvalidCode("skill_package_invalid", err.Error())
		}
	} else if old.String("id") != "" {
		var b []byte
		if b, err = s.readBytes(ctx, old); err != nil {
			return resource.InvalidCode("skill_package_invalid", err.Error())
		}
		kind, single, pack, err = ParseAny(b)
		if err != nil {
			return resource.InvalidCode("skill_package_invalid", err.Error())
		}
		if kind == PackageKindPack && int64(len(b)) != old.Int("package_size_bytes") {
			return resource.InvalidCode("storage_corrupted", "技能包大小不一致，请重新上传")
		}
	} else {
		return resource.InvalidCode("skill_package_required", "请上传技能 ZIP")
	}
	if kind == PackageKindPack {
		// Reactor：打包技能——名称/描述由表单提供（ZIP 内没有单一 SKILL.md），
		// 包内子技能清单落 package_contents 供管理台展示。
		if in.String("name") == "" || in.String("description") == "" {
			return resource.InvalidCode("skill_package_invalid", "打包技能需要提供名称与描述")
		}
		entries := make([]map[string]string, 0, len(pack.Skills))
		fileCount := 0
		for _, sub := range pack.Skills {
			entries = append(entries, map[string]string{
				"name": sub.Name, "description": sub.Description,
			})
			fileCount += len(sub.Files)
		}
		contents, marshalErr := json.Marshal(map[string]any{
			"skills": entries, "count": len(entries),
		})
		if marshalErr != nil {
			return resource.InvalidCode("skill_package_invalid", marshalErr.Error())
		}
		in["package_kind"] = PackageKindPack
		in["package_contents"] = json.RawMessage(contents)
		in["file_count"] = fileCount
		if !uploaded {
			// 打包技能不做 SKILL.md Rewrite；包字节未变时沿用旧存储位置。
			if pack.SHA != old.String("package_sha256") {
				key := "skills/" + in.String("id") + "/" + resource.ID() + "/package.zip"
				if err = s.storage.Put(ctx, key, pack.Bytes, "application/zip"); err != nil {
					return err
				}
				in["package_s3_key"] = key
				in["package_sha256"] = pack.SHA
				in["package_size_bytes"] = len(pack.Bytes)
			}
			return nil
		}
		key := "skills/" + in.String("id") + "/" + resource.ID() + "/package.zip"
		if err = s.storage.Put(ctx, key, pack.Bytes, "application/zip"); err != nil {
			return err
		}
		in["package_s3_key"] = key
		in["package_sha256"] = pack.SHA
		in["package_size_bytes"] = len(pack.Bytes)
		in["package_file_name"] = in.String("name") + ".zip"
		return nil
	}
	p := single
	if uploaded {
		// 新建时表单允许覆盖包内名称/描述；必须同步重写 SKILL.md，
		// 否则库里的 name 与包内目录名不一致，客户端安装后会错位。
		name := strings.TrimSpace(in.String("name"))
		description := strings.TrimSpace(in.String("description"))
		content := p.Content
		if c, ok := in["content"].(string); ok {
			content = c
		}
		if (name != "" && name != p.Name) || (description != "" && description != p.Description) || content != p.Content {
			if name == "" {
				name = p.Name
			}
			if description == "" {
				description = p.Description
			}
			p, err = p.Rewrite(name, description, content)
			if err != nil {
				return resource.InvalidCode("skill_package_invalid", err.Error())
			}
		}
		// 包内展示字段只在换包时写入：管理员改名称/描述时不应被包里的旧中文名覆盖。
		if len(p.NameI18n) > 0 {
			if b, marshalErr := json.Marshal(p.NameI18n); marshalErr == nil {
				in["name_i18n"] = json.RawMessage(b)
			}
		}
		if len(p.DescriptionI18n) > 0 {
			if b, marshalErr := json.Marshal(p.DescriptionI18n); marshalErr == nil {
				in["description_i18n"] = json.RawMessage(b)
			}
		}
	}
	if !uploaded {
		if _, ok := in["description"]; !ok {
			in["description"] = p.Description
		}
		content := p.Content
		if c, ok := in["content"].(string); ok {
			content = c
		}
		if in.String("name") != p.Name || in.String("description") != p.Description || content != p.Content {
			p, err = p.Rewrite(in.String("name"), in.String("description"), content)
			if err != nil {
				return resource.InvalidCode("skill_package_invalid", err.Error())
			}
		}
	}
	key := old.String("package_s3_key")
	if p.SHA != old.String("package_sha256") {
		key = "skills/" + in.String("id") + "/" + resource.ID() + "/package.zip"
		if err = s.storage.Put(ctx, key, p.Bytes, "application/zip"); err != nil {
			return err
		}
	}
	in["name"] = p.Name
	in["description"] = p.Description
	in["package_s3_key"] = key
	in["package_file_name"] = p.Name + ".zip"
	in["package_sha256"] = p.SHA
	in["package_size_bytes"] = len(p.Bytes)
	in["file_count"] = len(p.Files)
	in["package_kind"] = PackageKindSingle
	contents, marshalErr := json.Marshal(map[string]any{"skills": []map[string]string{}, "count": 0})
	if marshalErr == nil {
		in["package_contents"] = json.RawMessage(contents)
	}
	return nil
}
func (s *Service) decorate(ctx context.Context, q resource.Queryer, o resource.Object) error {
	tags, err := resource.DecodeObjects(sqlc.New(q).ListTags(ctx, o.String("id")))
	if err != nil {
		return err
	}
	o["tags"] = tags
	// 管理台卡片直接展示上传的图标；策展表没有记录时保持 null，前端回落到首字/文档图标。
	icon, err := sqlc.New(q).GetSkillIcon(ctx, o.String("id"))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	o["icon"] = icon
	return nil
}
func (s *Service) tags(ctx context.Context, tx pgx.Tx, in resource.Object) error {
	raw, ok := in["tag_ids"]
	if !ok {
		return nil
	}
	if _, err := sqlc.New(tx).DeleteTags(ctx, in.String("id")); err != nil {
		return err
	}
	for _, id := range resource.Strings(raw) {
		exists, err := sqlc.New(tx).TagExists(ctx, id)
		if err != nil {
			return err
		}

		if !exists {
			return resource.InvalidCode("tags_invalid", "标签不存在")
		}
		if _, err := sqlc.New(tx).CreateTagLink(ctx, sqlc.CreateTagLinkParams{ResourceID: in.String("id"), TagID: id, AssignedByUserID: in.String("actor_id")}); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) RegisterAdmin(r chi.Router) {
	s.CRUD.Register(r)
	r.Post("/skills", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, false) })
	r.Put("/skills/{id}/package", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, false) })
	r.Get("/skills/{id}/package", func(w http.ResponseWriter, r *http.Request) { s.Download(w, r, chi.URLParam(r, "id")) })
	r.Get("/skills/{id}/manifest", func(w http.ResponseWriter, r *http.Request) { s.manifest(w, r, false) })
}
func (s *Service) manifest(w http.ResponseWriter, r *http.Request, personal bool) {
	o, err := resource.DecodeObject(sqlc.New(s.store.Pool).GetSkill(r.Context(), chi.URLParam(r, "id")))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if personal {
		user, _ := identity.UserFromContext(r.Context())
		if o.String("ownership_type") != "user" || o.String("owner_user_id") != user.ID {
			resource.Fail(r.Context(), w, resource.NotFound)
			return
		}
	}
	// Reactor：打包技能没有单一 SKILL.md——返回资源自身名称/描述与包内清单，
	// content 留空（客户端用 /package 下载整包后平铺）。
	if o.String("package_kind") == PackageKindPack {
		resource.ETag(w, o)
		resource.JSON(r.Context(), w, 200, resource.Object{
			"name": o.String("name"), "description": o.String("description"),
			"content": "", "package_kind": PackageKindPack,
			"package_contents": o["package_contents"], "revision": o["revision"],
		})
		return
	}
	p, err := s.read(r.Context(), o)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.ETag(w, o)
	resource.JSON(r.Context(), w, 200, resource.Object{"name": p.Name, "description": p.Description, "content": p.Content, "revision": o["revision"]})
}
func (s *Service) upload(w http.ResponseWriter, r *http.Request, personal bool) {
	r.Body = http.MaxBytesReader(w, r.Body, MaxPackage+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "skill", "operation", "upload", "error", err)
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_package_invalid", "技能包上传无效或超限"))
		return
	}
	defer func() {
		if err := r.MultipartForm.RemoveAll(); err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "skill.operation.error", "清理技能包上传临时文件失败", "module", "skill", "operation", "upload", "error", err)
		}
	}()
	f, _, err := r.FormFile("package")
	if err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "skill", "operation", "upload", "error", err)
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_package_required", "缺少 package"))
		return
	}
	defer func() {
		if err := f.Close(); err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "skill.operation.error", "关闭技能包上传文件失败", "module", "skill", "operation", "upload", "error", err)
		}
	}()
	b, err := io.ReadAll(io.LimitReader(f, MaxPackage+1))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	// Reactor：单技能与打包技能统一走 ParseAny——pack 包没有单一根 SKILL.md，
	// 不能在这里用 Parse 预判（否则 pack 上传会在校验前被拒）。名称由表单提供时优先表单。
	kind, single, _, parseErr := ParseAny(b)
	if parseErr != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_package_invalid", parseErr.Error()))
		return
	}
	in := resource.Object{}
	if meta := r.FormValue("metadata"); meta != "" {
		if err = json.Unmarshal([]byte(meta), &in); err != nil || in == nil {
			if err != nil {
				slog.WarnContext(r.Context(), "操作失败", "module", "skill", "operation", "upload", "error", err)
			}
			resource.Fail(r.Context(), w, resource.InvalidCode("skill_metadata_invalid", "元数据格式无效"))
			return
		}
	}
	if kind == PackageKindPack {
		// 打包技能：名称/描述取表单（ZIP 内没有单一 SKILL.md）。
		if name := strings.TrimSpace(r.FormValue("name")); name != "" {
			in["name"] = name
		}
		if description := strings.TrimSpace(r.FormValue("description")); description != "" {
			in["description"] = description
		}
		if in.String("name") == "" {
			resource.Fail(r.Context(), w, resource.InvalidCode("skill_package_invalid", "打包技能需要提供名称"))
			return
		}
	} else {
		// 表单给了名称就用表单的（validate 会同步重写包内 SKILL.md）；
		// 导入向导不传名称时才回落到包内名称。
		if strings.TrimSpace(in.String("name")) == "" {
			in["name"] = single.Name
		}
	}
	in["package_bytes"] = b
	u, _ := identity.UserFromContext(r.Context())
	save := s.CRUD.Save
	status := http.StatusOK
	if personal {
		save = s.CRUD.SaveUser
		if r.Method == http.MethodPost {
			status = http.StatusCreated
		}
	}
	o, err := save(r.Context(), u.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match"), in)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.ETag(w, o)
	resource.JSON(r.Context(), w, status, o)
}
func (s *Service) Download(w http.ResponseWriter, r *http.Request, id string) {
	o, err := resource.DecodeObject(sqlc.New(s.store.Pool).GetSkill(r.Context(), id))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	s.ServePackage(w, r, o)
}

func (s *Service) ServePackage(w http.ResponseWriter, r *http.Request, o resource.Object) {
	if hash := r.URL.Query().Get("sha256"); hash != "" && hash != o.String("package_sha256") {
		resource.Fail(r.Context(), w, resource.Conflict)
		return
	}
	// Reactor：打包技能没有单一根 SKILL.md，不能用 Parse 校验；只校验大小与摘要。
	b, err := s.readVerified(r.Context(), o)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, o.String("package_file_name")))
	w.Header().Set("Content-Length", strconv.FormatInt(o.Int("package_size_bytes"), 10))
	w.Header().Set("ETag", `"`+o.String("package_sha256")+`"`)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-SHA256", o.String("package_sha256"))
	if _, err := w.Write(b); err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "skill.operation.error", "技能包下载写入失败", "module", "skill", "operation", "ServePackage", "skill_id", o.String("id"), "error", err)
	}
}

// readVerified 只校验存储包的大小与摘要（不做结构解析）——打包技能下载/清单用。
func (s *Service) readVerified(ctx context.Context, object resource.Object) ([]byte, error) {
	b, err := s.readBytes(ctx, object)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(b)
	if int64(len(b)) != object.Int("package_size_bytes") || hex.EncodeToString(sum[:]) != object.String("package_sha256") {
		return nil, &resource.Error{Status: 502, Code: "storage_corrupted", Message: "技能包大小或摘要不一致，请重新上传"}
	}
	return b, nil
}

// readBytes 只读取存储中的技能包字节（不解析）——打包技能的编辑校验用。
func (s *Service) readBytes(ctx context.Context, object resource.Object) ([]byte, error) {
	r, err := s.storage.Get(ctx, object.String("package_s3_key"))
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := r.Close(); err != nil {
			logging.Event(ctx, slog.Default(), slog.LevelError, "skill.operation.error", "关闭技能包读取流失败", "module", "skill", "operation", "readBytes", "skill_id", object.String("id"), "error", err)
		}
	}()
	return io.ReadAll(io.LimitReader(r, MaxPackage+1))
}
