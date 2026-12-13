package identity

// Reactor：成员 Excel 批量导入（对齐标准清单的 Excel 模式：模板下载 + 文件解析 + 逐行结果）。
//
// 模板列：姓名 / 账号 / 分组（可选，多个用顿号或逗号分隔）。角色固定 user——
// 管理员账号涉及 ≥12 位密码策略，仍走单个创建；初始密码由服务端生成
// （与单个创建一致，默认「账号@123」），创建后标记首次登录强制改密。
// 兼容旧模板：账号列若填的是邮箱，按邮箱前缀推导账号并把该邮箱保存到用户资料。
// 逐行独立处理：单行失败不影响其它行，响应里给出逐行结果供管理台展示。

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xuri/excelize/v2"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
)

const userImportMaxRows = 500

var userImportTemplateHeaders = []string{"姓名", "账号", "分组（可选，多个用顿号分隔）"}

type userImportRow struct {
	Row        int    `json:"row"`
	Name       string `json:"name"`
	LoginName  string `json:"login_name"`
	Email      string `json:"email,omitempty"`
	Status     string `json:"status"`
	Message    string `json:"message,omitempty"`
	InitialPWD string `json:"initial_password,omitempty"`
}

func (s *Service) userImportTemplate(w http.ResponseWriter, r *http.Request) {
	book := excelize.NewFile()
	sheet := book.GetSheetName(0)
	for i, header := range userImportTemplateHeaders {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		if err := book.SetCellValue(sheet, cell, header); err != nil {
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", err.Error())
			return
		}
	}
	// 示例行：让管理员拿到模板就知道每列填什么。
	samples := []string{"张三", "zhangsan", "CAD 岗位、BIM 岗位"}
	for i, sample := range samples {
		cell, _ := excelize.CoordinatesToCellName(i+1, 2)
		if err := book.SetCellValue(sheet, cell, sample); err != nil {
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", err.Error())
			return
		}
	}
	buf, err := book.WriteToBuffer()
	if err != nil {
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="member-import-template.xlsx"`)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(buf.Bytes())
}

func (s *Service) importUsers(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	actor, ok := UserFromContext(r.Context())
	if !ok {
		writeError(r.Context(), w, http.StatusUnauthorized, "unauthorized", "缺少管理员身份")
		return
	}
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请上传 xlsx 文件")
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "缺少导入文件")
		return
	}
	defer func() { _ = file.Close() }()
	book, err := excelize.OpenReader(file)
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "文件不是有效的 xlsx")
		return
	}
	defer func() { _ = book.Close() }()
	rows, err := book.GetRows(book.GetSheetName(0))
	if err != nil || len(rows) < 2 {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "表格没有数据行")
		return
	}
	if len(rows)-1 > userImportMaxRows {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request",
			fmt.Sprintf("单次最多导入 %d 行，请分批处理", userImportMaxRows))
		return
	}
	items := make([]userImportRow, 0, len(rows)-1)
	seen := map[string]int{}
	created, failed := 0, 0
	for i, row := range rows[1:] {
		lineNo := i + 2
		pad := func(index int) string {
			if index < len(row) {
				return strings.TrimSpace(row[index])
			}
			return ""
		}
		name := pad(0)
		identifier := strings.ToLower(pad(1))
		// 兼容旧模板：账号列填邮箱时按前缀推导账号，邮箱仍保存到用户资料。
		email := ""
		if strings.Contains(identifier, "@") {
			email = identifier
			identifier = accountFromEmail(identifier)
		}
		loginName := identifier
		item := userImportRow{Row: lineNo, Name: name, LoginName: loginName, Email: email, Status: "created"}
		if name == "" && loginName == "" {
			continue // 整行空白：不算失败，直接跳过
		}
		var groupIDs []string
		valid := true
		switch {
		case name == "" || !validLoginName(loginName):
			item.Status, item.Message = "failed", "姓名或账号无效"
			valid = false
		case seen[loginName] != 0:
			item.Status, item.Message = "failed", fmt.Sprintf("与第 %d 行账号重复", seen[loginName])
			valid = false
		default:
			seen[loginName] = lineNo
		}
		if valid {
			groupIDs, err = s.resolveGroupNames(r.Context(), pad(2))
			if err != nil {
				item.Status, item.Message = "failed", err.Error()
				valid = false
			}
		}
		if !valid {
			failed++
			items = append(items, item)
			continue
		}
		// 批量导入的默认密码与账号绑定（账号@123），首次登录强制改密。
		password := loginName + "@123"
		user, err := s.writer.CreateUser(r.Context(), member.CreateUser{
			ActorID: actor.ID, Name: name, LoginName: loginName, Email: email,
			Role: "user", Password: password, GroupIDs: groupIDs,
		})
		if err != nil {
			item.Status, item.Message = "failed", classifyUserWriteError(err)
			failed++
			items = append(items, item)
			continue
		}
		if err := s.markPasswordChangeRequired(r.Context(), user.ID); err != nil {
			item.Status, item.Message = "failed", "创建成功但标记首次改密失败，请重置密码"
			failed++
			items = append(items, item)
			continue
		}
		item.InitialPWD = password
		created++
		items = append(items, item)
	}
	writeJSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "created": created, "failed": failed,
	})
}

// resolveGroupNames 按名称解析分组 id；名称不区分大小写。返回错误文案直接面向管理台。
func (s *Service) resolveGroupNames(ctx context.Context, raw string) ([]string, error) {
	names := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '、' || r == ',' || r == '，' || r == ';' || r == '；' || r == ' ' || r == '\t'
	})
	ids := make([]string, 0, len(names))
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		var id string
		err := s.db.QueryRow(ctx,
			`SELECT id FROM groups WHERE deleted_at IS NULL AND lower(name) = lower($1) LIMIT 1`,
			name).Scan(&id)
		if err != nil {
			return nil, fmt.Errorf("分组不存在: %s", name)
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// classifyUserWriteError 把成员写入错误翻译成管理台逐行结果文案（与单个创建同语义）。
func classifyUserWriteError(err error) string {
	var dbError *pgconn.PgError
	switch {
	case errors.Is(err, member.ErrSeatsExceeded):
		return "授权席位不足"
	case errors.Is(err, member.ErrSeatsUnavailable):
		return "席位授权不可用"
	case errors.Is(err, member.ErrGroupUnavailable):
		return "分组不可用"
	case errors.As(err, &dbError) && dbError.Code == "23505" && dbError.ConstraintName == "users_login_name_active_key":
		return "该账号已存在"
	case errors.As(err, &dbError) && dbError.Code == "23505" && dbError.ConstraintName == "users_email_active_key":
		return "该邮箱已存在"
	default:
		return "创建失败"
	}
}
