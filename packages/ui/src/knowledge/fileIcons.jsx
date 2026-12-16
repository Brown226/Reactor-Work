/**
 * 文件类型图标：按扩展名映射到「彩色 lucide 图标 + 主题色」。
 *
 * 移植自 Octop（`dashboard/src/utils/fileTreeIcon.tsx`），只保留知识库会遇到的
 * 文档格式 + 兜底。改动原因：原表格只有文件名纯文本，扫一列下来分不出哪份是
 * PDF、哪份是 Excel，只能靠「类型」列那三个字母的扩展名去辨认。
 */
import {
  Archive,
  Box,
  Code2,
  Database,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Globe,
  NotebookText,
  Presentation,
  ScrollText,
  Table,
  Terminal,
} from "lucide-react";

const DEFAULT_COLOR = "#94a3b8";

/** 按扩展名配置：知识库侧只需覆盖常见文档、表格、代码与媒体。 */
const EXT_MAP = {
  // 文档
  pdf: { Icon: FileType, color: "#dc2626" },
  doc: { Icon: FileText, color: "#2563eb" },
  docx: { Icon: FileText, color: "#2563eb" },
  rtf: { Icon: FileText, color: "#2563eb" },
  odt: { Icon: FileText, color: "#2563eb" },
  pages: { Icon: FileText, color: "#2563eb" },
  md: { Icon: NotebookText, color: "#0ea5e9" },
  markdown: { Icon: NotebookText, color: "#0ea5e9" },
  mdx: { Icon: NotebookText, color: "#0ea5e9" },
  txt: { Icon: ScrollText, color: "#64748b" },
  log: { Icon: ScrollText, color: "#94a3b8" },
  rst: { Icon: NotebookText, color: "#0ea5e9" },

  // 表格
  xls: { Icon: FileSpreadsheet, color: "#16a34a" },
  xlsx: { Icon: FileSpreadsheet, color: "#16a34a" },
  xlsm: { Icon: FileSpreadsheet, color: "#16a34a" },
  csv: { Icon: Table, color: "#16a34a" },
  tsv: { Icon: Table, color: "#16a34a" },

  // 幻灯片
  ppt: { Icon: Presentation, color: "#ea580c" },
  pptx: { Icon: Presentation, color: "#ea580c" },
  key: { Icon: Presentation, color: "#ea580c" },

  // 结构化数据
  json: { Icon: FileJson, color: "#eab308" },
  jsonl: { Icon: FileJson, color: "#eab308" },
  yaml: { Icon: FileCode, color: "#a855f7" },
  yml: { Icon: FileCode, color: "#a855f7" },
  xml: { Icon: FileCode, color: "#a855f7" },
  toml: { Icon: FileCode, color: "#a855f7" },
  sql: { Icon: Database, color: "#336791" },

  // 代码
  js: { Icon: Code2, color: "#eab308" },
  jsx: { Icon: Code2, color: "#eab308" },
  ts: { Icon: Code2, color: "#3178c6" },
  tsx: { Icon: Code2, color: "#3178c6" },
  py: { Icon: Code2, color: "#3572A5" },
  go: { Icon: Code2, color: "#00ADD8" },
  rs: { Icon: Code2, color: "#dea584" },
  java: { Icon: Code2, color: "#b07219" },
  c: { Icon: Code2, color: "#555555" },
  cpp: { Icon: Code2, color: "#f34b7d" },
  h: { Icon: Code2, color: "#555555" },
  sh: { Icon: Terminal, color: "#22c55e" },
  bash: { Icon: Terminal, color: "#22c55e" },

  // Web
  html: { Icon: Globe, color: "#e44d26" },
  htm: { Icon: Globe, color: "#e44d26" },
  css: { Icon: Globe, color: "#264de4" },

  // 图片 / 音视频
  png: { Icon: FileImage, color: "#8b5cf6" },
  jpg: { Icon: FileImage, color: "#8b5cf6" },
  jpeg: { Icon: FileImage, color: "#8b5cf6" },
  gif: { Icon: FileImage, color: "#8b5cf6" },
  webp: { Icon: FileImage, color: "#8b5cf6" },
  svg: { Icon: FileImage, color: "#8b5cf6" },
  mp4: { Icon: FileVideo, color: "#7c3aed" },
  mov: { Icon: FileVideo, color: "#7c3aed" },
  mp3: { Icon: FileAudio, color: "#0d9488" },
  wav: { Icon: FileAudio, color: "#0d9488" },
  m4a: { Icon: FileAudio, color: "#0d9488" },

  // 3D / 压缩
  glb: { Icon: Box, color: "#0ea5e9" },
  stl: { Icon: Box, color: "#0ea5e9" },
  obj: { Icon: Box, color: "#0ea5e9" },
  dwg: { Icon: Box, color: "#0ea5e9" },
  zip: { Icon: FileArchive, color: "#78716c" },
  rar: { Icon: Archive, color: "#78716c" },
  "7z": { Icon: Archive, color: "#78716c" },
  gz: { Icon: Archive, color: "#78716c" },
  tar: { Icon: Archive, color: "#78716c" },
};

function basename(path) {
  return String(path || "").split(/[\\/]/).filter(Boolean).pop() || String(path || "");
}

function extensionOf(name) {
  const base = basename(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** 扩展名标签：`report.v2.PDF` → `PDF`，最多 5 个字符。 */
export function fileExtLabel(name) {
  return extensionOf(name).toUpperCase().slice(0, 5);
}

/** 返回 `{ Icon, color }`；未知扩展名回落到灰文档图标。 */
export function fileIconSpec(name) {
  return EXT_MAP[extensionOf(name)] || { Icon: FileText, color: DEFAULT_COLOR };
}

/**
 * 文件名前的类型图标：彩色图标 + 同色 8% 底，14px。
 * `isDir` 时画文件夹（橙），与知识库左侧树的文件夹保持一致。
 */
export function FileTypeIcon({ filename, isDir = false, size = 14, className }) {
  const { Icon, color } = isDir
    ? { Icon: FileText, color: "#d97706" }
    : fileIconSpec(filename);
  return (
    <span
      aria-hidden="true"
      className={className || "ko-file-icon"}
      style={{ color, background: `${color}14` }}
    >
      <Icon size={size} strokeWidth={2} />
    </span>
  );
}
