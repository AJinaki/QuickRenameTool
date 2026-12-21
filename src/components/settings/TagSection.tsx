/**
 * 设置页的标签编辑节（「识别内容」/「关键词」两节的公共骨架）：
 * 标题（可选右侧开关组）+ TagInput + TagChips。
 * 两节的接线原本逐行重复，抽出来后差异全部由 props 表达。
 */

import type { ReactNode } from "react";

import { TagChips } from "./TagChips";
import { TagInput } from "./TagInput";

type TagSectionProps = {
  /** 节标题（也传给 TagChips 做无障碍标签，除非单独给 chipsLabel） */
  title: string;
  /** TagChips 的无障碍标签；默认跟 title 一致（识别内容节是「识别内容标签」） */
  chipsLabel?: string;
  /** 标题行右侧的开关组（关键词节有两个，识别内容节没有） */
  headerExtra?: ReactNode;
  placeholder: string;
  addLabel: string;
  items: string[];
  /** 返回 false 就不添加（关键词节用它挡重复添加） */
  canAdd?: (text: string) => boolean;
  onAdd: (text: string) => void;
  onChange: (values: string[]) => void;
};

export function TagSection({
  title,
  chipsLabel,
  headerExtra,
  placeholder,
  addLabel,
  items,
  canAdd,
  onAdd,
  onChange,
}: TagSectionProps) {
  return (
    <section className="settings-section">
      {headerExtra ? (
        <div className="settings-kw-row">
          <h2 className="settings-label">{title}</h2>
          <div className="settings-switches">{headerExtra}</div>
        </div>
      ) : (
        <h2 className="settings-label">{title}</h2>
      )}
      <TagInput
        placeholder={placeholder}
        addLabel={addLabel}
        onAdd={(text) => {
          if (canAdd && !canAdd(text)) return;
          onAdd(text);
        }}
      />
      <TagChips label={chipsLabel ?? title} items={items} onChange={onChange} />
    </section>
  );
}
