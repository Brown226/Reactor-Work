package reactorstandards

import (
	"bytes"
	"errors"
	"fmt"
	"strings"

	"github.com/xuri/excelize/v2"
)

const standardsSheet = "标准清单"

var standardHeaders = []string{
	"标准编号", "标准名称", "状态", "分类", "发布日期", "实施日期", "废止日期", "替换信息",
}

// buildTemplateWorkbook 生成管理台下载的空模板，附带填写说明。
func buildTemplateWorkbook() ([]byte, error) {
	book := excelize.NewFile()
	defer func() { _ = book.Close() }()
	index, err := book.NewSheet(standardsSheet)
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
		{"标准编号", "必填，例如 GB/T 50001-2017"},
		{"标准名称", "必填"},
		{"状态", "现行 / 即将实施 / 已废止 / 未知（也接受 current/upcoming/abolished/unknown）"},
		{"分类", "可选，例如 材料/冶金"},
		{"发布日期", "可选，建议 YYYY-MM-DD"},
		{"实施日期", "可选，建议 YYYY-MM-DD"},
		{"废止日期", "可选，建议 YYYY-MM-DD"},
		{"替换信息", "可选，原样保存"},
		{"幂等键", "标准编号 + 标准名称；同键重复导入不会重复插入"},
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

func buildExportWorkbook(items []Standard) ([]byte, error) {
	book := excelize.NewFile()
	defer func() { _ = book.Close() }()
	index, err := book.NewSheet(standardsSheet)
	if err != nil {
		return nil, err
	}
	book.SetActiveSheet(index)
	if err := writeHeader(book); err != nil {
		return nil, err
	}
	for i, item := range items {
		row := []any{
			item.StandardNo, item.StandardName, statusLabel(item.Status),
			textValue(item.Category), textValue(item.PublishDate),
			textValue(item.ImplementDate), textValue(item.AbolishDate),
			textValue(item.ReplaceInfo),
		}
		for j, value := range row {
			cell, _ := excelize.CoordinatesToCellName(j+1, i+2)
			_ = book.SetCellValue(standardsSheet, cell, value)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func writeHeader(book *excelize.File) error {
	for i, header := range standardHeaders {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		if err := book.SetCellValue(standardsSheet, cell, header); err != nil {
			return err
		}
	}
	return book.SetColWidth(standardsSheet, "A", "H", 20)
}

// parseStandardsWorkbook 读取第一张工作表的表头与数据行。
// 表头支持中文与 camelCase/snake_case 英文字段；非法行计入 invalid，不阻断其余行。
func parseStandardsWorkbook(data []byte) ([]standardFields, int, error) {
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
		if name == standardsSheet {
			sheet = name
			break
		}
	}
	rows, err := book.GetRows(sheet)
	if err != nil || len(rows) == 0 {
		return nil, 0, errors.New("Excel 文件没有数据")
	}
	index := mapColumns(rows[0])
	if index["standard_no"] < 0 || index["standard_name"] < 0 {
		return nil, 0, errors.New("表头必须包含“标准编号”和“标准名称”")
	}
	fields := make([]standardFields, 0, len(rows)-1)
	invalid := 0
	for _, row := range rows[1:] {
		input := createInput{
			StandardNo:    cell(row, index["standard_no"]),
			StandardName:  cell(row, index["standard_name"]),
			Status:        cell(row, index["status"]),
			Category:      optionalCell(row, index["category"]),
			PublishDate:   optionalCell(row, index["publish_date"]),
			ImplementDate: optionalCell(row, index["implement_date"]),
			AbolishDate:   optionalCell(row, index["abolish_date"]),
			ReplaceInfo:   optionalCell(row, index["replace_info"]),
		}
		if strings.TrimSpace(input.StandardNo) == "" && strings.TrimSpace(input.StandardName) == "" {
			continue
		}
		value, err := input.importFields()
		if err != nil {
			invalid++
			continue
		}
		fields = append(fields, value)
	}
	return fields, invalid, nil
}

func mapColumns(header []string) map[string]int {
	index := map[string]int{
		"standard_no": -1, "standard_name": -1, "status": -1, "category": -1,
		"publish_date": -1, "implement_date": -1, "abolish_date": -1, "replace_info": -1,
	}
	for i, raw := range header {
		key := strings.TrimSpace(raw)
		switch key {
		case "标准编号", "standardNo", "standard_no":
			index["standard_no"] = i
		case "标准名称", "standardName", "standard_name":
			index["standard_name"] = i
		case "状态", "status":
			index["status"] = i
		case "分类", "category":
			index["category"] = i
		case "发布日期", "publishDate", "publish_date":
			index["publish_date"] = i
		case "实施日期", "implementDate", "implement_date":
			index["implement_date"] = i
		case "废止日期", "abolishDate", "abolish_date":
			index["abolish_date"] = i
		case "替换信息", "replaceInfo", "replace_info":
			index["replace_info"] = i
		}
	}
	return index
}

func cell(row []string, index int) string {
	if index < 0 || index >= len(row) {
		return ""
	}
	return row[index]
}

func optionalCell(row []string, index int) *string {
	value := strings.TrimSpace(cell(row, index))
	if value == "" {
		return nil
	}
	return &value
}

func excelMIME() string {
	return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
}

func excelFileName(prefix string) string {
	return fmt.Sprintf("%s.xlsx", prefix)
}
