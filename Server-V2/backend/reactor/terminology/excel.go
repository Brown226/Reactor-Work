package reactorterminology

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/xuri/excelize/v2"
)

const terminologySheet = "术语清单"

var terminologyHeaders = []string{"术语", "分类", "别名"}

const excelMIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

// buildTemplateWorkbook 生成管理台下载的空模板，附带填写说明。
func buildTemplateWorkbook() ([]byte, error) {
	book := excelize.NewFile()
	defer func() { _ = book.Close() }()
	index, err := book.NewSheet(terminologySheet)
	if err != nil {
		return nil, err
	}
	book.SetActiveSheet(index)
	if err := writeHeader(book); err != nil {
		return nil, err
	}
	help := "填写说明"
	if _, err := book.NewSheet(help); err != nil {
		return nil, err
	}
	lines := [][]any{
		{"术语", "必填，例如 反应堆压力容器"},
		{"分类", "可选，留空归入默认分类（通用）"},
		{"别名", "可选，多个别名用中文逗号、顿号或英文逗号分隔"},
		{"幂等键", "术语 + 分类；同键重复导入不会重复插入"},
	}
	for i, line := range lines {
		for j, value := range line {
			cell, _ := excelize.CoordinatesToCellName(j+1, i+1)
			_ = book.SetCellValue(help, cell, value)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// parseTerminologyWorkbook 读取第一张工作表的表头与数据行。
// 表头支持中文与英文（term/category/aliases）；非法行计入 invalid，不阻断其余行。
func parseTerminologyWorkbook(data []byte) ([]createInput, int, error) {
	book, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, 0, errors.New("无法读取 Excel 文件")
	}
	defer func() { _ = book.Close() }()
	sheets := book.GetSheetList()
	if len(sheets) == 0 {
		return nil, 0, errors.New("Excel 文件没有工作表")
	}
	sheet := sheets[0]
	for _, name := range sheets {
		if name == terminologySheet {
			sheet = name
			break
		}
	}
	rows, err := book.GetRows(sheet)
	if err != nil || len(rows) == 0 {
		return nil, 0, errors.New("Excel 文件没有数据")
	}

	columns := map[string]int{}
	for index, header := range rows[0] {
		columns[normalizeHeader(header)] = index
	}
	termColumn, ok := columns["term"]
	if !ok {
		termColumn, ok = columns["术语"]
	}
	if !ok {
		return nil, 0, errors.New("Excel 缺少「术语」列")
	}
	categoryColumn, hasCategory := columns["category"]
	if !hasCategory {
		categoryColumn, hasCategory = columns["分类"]
	}
	aliasesColumn, hasAliases := columns["aliases"]
	if !hasAliases {
		aliasesColumn, hasAliases = columns["别名"]
	}

	items := make([]createInput, 0, len(rows)-1)
	invalid := 0
	for _, row := range rows[1:] {
		term := strings.TrimSpace(cellAt(row, termColumn))
		if term == "" {
			continue
		}
		input := createInput{Term: term}
		if hasCategory {
			if category := strings.TrimSpace(cellAt(row, categoryColumn)); category != "" {
				input.Category = &category
			}
		}
		if hasAliases {
			if aliases := splitAliases(cellAt(row, aliasesColumn)); len(aliases) > 0 {
				if raw, err := json.Marshal(aliases); err == nil {
					input.Aliases = raw
				}
			}
		}
		if _, err := input.fields(); err != nil {
			invalid++
			continue
		}
		items = append(items, input)
	}
	if len(items) == 0 {
		return nil, invalid, errors.New("Excel 里没有可用条目")
	}
	return items, invalid, nil
}

func splitAliases(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		switch r {
		case ',', '，', '、', ';', '；':
			return true
		}
		return false
	})
	cleaned := make([]string, 0, len(parts))
	for _, part := range parts {
		if part = strings.TrimSpace(part); part != "" {
			cleaned = append(cleaned, part)
		}
	}
	return cleaned
}

func normalizeHeader(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func cellAt(row []string, index int) string {
	if index < 0 || index >= len(row) {
		return ""
	}
	return row[index]
}

func writeHeader(book *excelize.File) error {
	for i, header := range terminologyHeaders {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		if err := book.SetCellValue(terminologySheet, cell, header); err != nil {
			return err
		}
	}
	return book.SetColWidth(terminologySheet, "A", "C", 24)
}

func writeExcel(w http.ResponseWriter, name string, data []byte) {
	w.Header().Set("Content-Type", excelMIME)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Service) template(w http.ResponseWriter, r *http.Request) {
	data, err := buildTemplateWorkbook()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	writeExcel(w, "terminology-template.xlsx", data)
}

func (s *Service) importExcel(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_form", "请使用 multipart/form-data 上传 file"))
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("file_required", "file 不能为空"))
		return
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, 32<<20+1))
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("file_read_failed", "读取 Excel 失败"))
		return
	}
	if len(data) > 32<<20 {
		resource.Fail(r.Context(), w, badRequest("file_too_large", "Excel 不能超过 32MB"))
		return
	}
	items, invalid, err := parseTerminologyWorkbook(data)
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_excel", err.Error()))
		return
	}
	fields := make([]termFields, 0, len(items))
	for _, input := range items {
		value, err := input.fields()
		if err != nil {
			invalid++
			continue
		}
		fields = append(fields, value)
	}
	if len(fields) == 0 {
		resource.Fail(r.Context(), w, badRequest("items_required", "Excel 里没有可用条目"))
		return
	}
	inserted, err := s.importTerminology(r.Context(), fields)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"received": len(fields), "inserted": inserted,
		"skipped": int64(len(fields)) - inserted, "invalid": invalid,
	})
}
