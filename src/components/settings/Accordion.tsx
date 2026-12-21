/**
 * 手风琴（Accordion）—— 移植自 transitions.dev 的官方组件。
 *
 * 展开动画是三件事同时发生（都是 250ms、同一条缓出曲线）：
 * - 面板高度：grid-template-rows 从 0fr 到 1fr（不用测 scrollHeight，内容变高也不用改）；
 * - 内容：淡入 + 从 2px 模糊变清晰；
 * - 右侧箭头：上下翻转。
 *
 * 受控组件：展开与否由页面决定。同时只展开一个还是可以全展开，由页面自己管。
 */

import type { ReactNode } from "react";

type Props = {
  /** 标题（可以带状态徽标之类的附属内容） */
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
};

export function Accordion({ title, open, onToggle, children }: Props) {
  return (
    <div className="acc" data-open={open ? "true" : "false"}>
      <button type="button" className="acc-head" aria-expanded={open} onClick={onToggle}>
        <span className="acc-title">{title}</span>
        <span className="acc-chevron" aria-hidden="true">
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 6.5L8 10.5L12 6.5" />
          </svg>
        </span>
      </button>
      <div className="acc-panel">
        <div className="acc-panel-inner">{children}</div>
      </div>
    </div>
  );
}
