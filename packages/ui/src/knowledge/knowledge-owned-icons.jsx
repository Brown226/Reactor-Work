/** 知识库页面通用小图标（从 knowledge-owned.jsx 拆出）。 */
import React from "react";

export function IconPencil() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M11.3 1.7a1.5 1.5 0 0 1 2.12 0l.88.88a1.5 1.5 0 0 1 0 2.12L6.2 12.8 2 14l1.2-4.2z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function IconTrash() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M3.5 4.5h9M6 4.5V3.2A1.2 1.2 0 0 1 7.2 2h1.6A1.2 1.2 0 0 1 10 3.2v1.3M4.5 4.5l.6 8.2A1.2 1.2 0 0 0 6.3 14h3.4a1.2 1.2 0 0 0 1.2-1.1l.6-8.2"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function IconChunks() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M2.5 3.5h11M2.5 8h11M2.5 12.5h7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function IconFolder() {
  return (
    <svg fill="currentColor" height="16" viewBox="0 0 16 16" width="16" aria-hidden="true">
      <path d="M7 2c.325 0 .64.105.9.3l1.2.9c.26.195.575.3.9.3h3a2 2 0 0 1 2 2V12l-.01.204a2 2 0 0 1-1.786 1.785L13 14H3l-.204-.01A2 2 0 0 1 1 12V4a2 2 0 0 1 2-2z" />
    </svg>
  );
}

export function IconFile({ active }) {
  return (
    <svg fill="none" height="16" viewBox="0 0 16 16" width="16" aria-hidden="true">
      <path
        d="M2 3a2 2 0 0 1 2-2h4.757a3 3 0 0 1 2.122.879L13.12 4.12A3 3 0 0 1 14 6.243V13a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"
        fill={active ? "#0064DB" : "currentColor"}
        opacity={active ? 0.08 : 0}
      />
      <path
        d="M9.054 1.015a3 3 0 0 1 1.825.864L13.12 4.12A3 3 0 0 1 14 6.242V13a2 2 0 0 1-1.796 1.99L12 15H4a2 2 0 0 1-1.99-1.796L2 13V3a2 2 0 0 1 2-2h4.758zM4 2.2a.8.8 0 0 0-.8.8v10a.8.8 0 0 0 .8.8h8a.8.8 0 0 0 .8-.8V6.242a1.8 1.8 0 0 0-.527-1.272L10.03 2.728A1.8 1.8 0 0 0 8.758 2.2z"
        fill={active ? "#0064DB" : "currentColor"}
      />
    </svg>
  );
}

export function IconChevron({ open }) {
  return open ? (
    <svg fill="currentColor" height="14" viewBox="0 0 12 12" width="14" aria-hidden="true">
      <path d="M9.924 3.958a.6.6 0 0 1 0 .847L7.299 7.43a1.836 1.836 0 0 1-2.598 0L2.076 4.805a.599.599 0 1 1 .848-.847l2.625 2.625a.64.64 0 0 0 .902 0l2.625-2.625a.6.6 0 0 1 .848 0" />
    </svg>
  ) : (
    <svg fill="currentColor" height="14" viewBox="0 0 12 12" width="14" aria-hidden="true">
      <path d="M7.761 7.052a1.425 1.425 0 0 0 0-2.015L4.844 2.12a.599.599 0 1 0-.847.847l2.916 2.917a.225.225 0 0 1 0 .319L3.997 9.12a.599.599 0 1 0 .847.847z" />
    </svg>
  );
}
