/**
 * 胶囊标签：识别字段和关键词共用。
 * 选中与否用 aria-pressed 表示，样式见 rename.css 的 .chip。
 */

import type { ReactNode } from "react";

type ChipProps = {
  pressed: boolean;
  onToggle: () => void;
  children: ReactNode;
  /** 悬停提示，比如字段值太长时看全文 */
  title?: string;
};

export function Chip({ pressed, onToggle, children, title }: ChipProps) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={pressed}
      title={title}
      onClick={onToggle}
    >
      {children !== undefined && <span className="chip-text">{children}</span>}
    </button>
  );
}
