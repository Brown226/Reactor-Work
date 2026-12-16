import React from "react";
import { IconChevron, IconFile, IconFolder } from "./knowledge-owned-icons.jsx";
import { docDisplayName } from "./knowledge-owned-helpers.js";

export function CatalogTreeNodes({
  node,
  level,
  expanded,
  onToggle,
  selectedDocId,
  onSelectDoc,
  onRenameFolder,
  onDeleteFolder,
  onMoveDoc,
  onCreateSubfolder,
  onDropDoc,
  onDropFolder,
  dragDocId,
  setDragDocId,
  dragFolderPath,
  setDragFolderPath,
}) {
  return (
    <>
      {node.children.map((folder) => {
        const open = expanded.has(folder.path);
        const hasKids = folder.children.length > 0 || folder.docs.length > 0;
        const dragging = dragFolderPath === folder.path;
        return (
          <div key={`f:${folder.path}`}>
            <div
              className={`ko-tree-item${dragging ? " is-dragging" : ""}`}
              draggable
              style={{ "--level": level }}
              title={`${folder.name}（可拖拽到其他文件夹）`}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/ko-folder-path", folder.path);
                e.dataTransfer.effectAllowed = "move";
                setDragFolderPath?.(folder.path);
                setDragDocId?.("");
              }}
              onDragEnd={() => setDragFolderPath?.("")}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                e.currentTarget.classList.add("is-drop");
              }}
              onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.classList.remove("is-drop");
                const folderFrom = e.dataTransfer.getData("text/ko-folder-path") || dragFolderPath;
                const docId = e.dataTransfer.getData("text/ko-doc-id") || dragDocId;
                if (folderFrom) {
                  if (folderFrom !== folder.path) {
                    onDropFolder?.({ fromPath: folderFrom, parentPath: folder.path });
                  }
                  return;
                }
                if (docId) onDropDoc?.({ docId, folderPath: folder.path });
              }}
            >
              <button
                className="ko-tree-chevron"
                disabled={!hasKids}
                onClick={() => onToggle(folder.path)}
                type="button"
                title={open ? "收起" : "展开"}
              >
                {hasKids ? (
                  <IconChevron open={open} />
                ) : (
                  <span className="ko-tree-chevron-spacer" />
                )}
              </button>
              <button
                className="ko-tree-label"
                onClick={() => onToggle(folder.path)}
                title={folder.name}
                type="button"
              >
                <span className="ko-tree-type-icon">
                  <IconFolder />
                </span>
                <span className="ko-tree-title">{folder.name}</span>
              </button>
              <div className="ko-tree-ops">
                <button
                  className="ko-tree-op"
                  onClick={() => onCreateSubfolder?.(folder.path)}
                  title="新建子文件夹"
                  type="button"
                >
                  +
                </button>
                <button
                  className="ko-tree-op"
                  onClick={() => onRenameFolder?.(folder.path, folder.name)}
                  title="重命名"
                  type="button"
                >
                  改
                </button>
                <button
                  className="ko-tree-op"
                  onClick={() => onDeleteFolder?.(folder.path)}
                  title="删除文件夹"
                  type="button"
                >
                  删
                </button>
              </div>
            </div>
            {open ? (
              <CatalogTreeNodes
                dragDocId={dragDocId}
                dragFolderPath={dragFolderPath}
                expanded={expanded}
                level={level + 1}
                node={folder}
                onCreateSubfolder={onCreateSubfolder}
                onDeleteFolder={onDeleteFolder}
                onDropDoc={onDropDoc}
                onDropFolder={onDropFolder}
                onMoveDoc={onMoveDoc}
                onRenameFolder={onRenameFolder}
                onSelectDoc={onSelectDoc}
                onToggle={onToggle}
                selectedDocId={selectedDocId}
                setDragDocId={setDragDocId}
                setDragFolderPath={setDragFolderPath}
              />
            ) : null}
          </div>
        );
      })}
      {node.docs.map((doc) => {
        const active = doc.id === selectedDocId;
        const title = docDisplayName(doc);
        const extIdx = title.lastIndexOf(".");
        const stem = extIdx > 0 ? title.slice(0, extIdx) : title;
        const ext = extIdx > 0 ? title.slice(extIdx) : "";
        return (
          <div
            className={`ko-tree-item${active ? " is-active" : ""}${dragDocId === doc.id ? " is-dragging" : ""}`}
            draggable
            key={doc.id}
            style={{ "--level": level }}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/ko-doc-id", doc.id);
              e.dataTransfer.effectAllowed = "move";
              setDragDocId?.(doc.id);
              setDragFolderPath?.("");
            }}
            onDragEnd={() => setDragDocId?.("")}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              e.currentTarget.classList.add("is-drop");
            }}
            onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.classList.remove("is-drop");
              const folderFrom = e.dataTransfer.getData("text/ko-folder-path") || dragFolderPath;
              if (folderFrom) {
                // Drop folder onto a doc → move folder to that doc's parent folder
                const parent = String(doc.folderPath || "");
                onDropFolder?.({ fromPath: folderFrom, parentPath: parent });
                return;
              }
              const id = e.dataTransfer.getData("text/ko-doc-id") || dragDocId;
              if (id && id !== doc.id) onDropDoc?.({ docId: id, beforeDocId: doc.id });
            }}
          >
            <span className="ko-tree-chevron-spacer" />
            <button
              className={`ko-tree-label${active ? " is-active" : ""}`}
              onClick={() => onSelectDoc(doc.id)}
              title={`${title}（可拖拽排序/移入文件夹）`}
              type="button"
            >
              <span className="ko-tree-type-icon">
                <IconFile active={active} />
              </span>
              <span className="ko-tree-title">
                <span className="ko-tree-title__stem">{stem}</span>
                {ext ? <span className="ko-tree-title__ext">{ext}</span> : null}
              </span>
            </button>
            <div className="ko-tree-ops">
              <button
                className="ko-tree-op"
                onClick={() => onMoveDoc?.(doc)}
                title="移动到文件夹"
                type="button"
              >
                移
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
