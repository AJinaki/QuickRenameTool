/**
 * 通用确认弹窗：标题（操作类型）+ 中间内容 + 左取消 / 右确认。
 *
 * 两种状态：
 * - normal：取消淡色、确认蓝色 —— 普通操作；
 * - danger：取消蓝色、确认红色 —— 危险操作（如删除预设）。
 *
 * 危险状态默认焦点放在「取消」上（对齐 WPF 删除预设 MessageBox 的做法，
 * 手一抖按 Enter 不会直接删掉）；Esc 或点遮罩 = 取消，Enter 触发焦点按钮。
 * 样式见 styles/dialog.css，颜色全部来自 tokens.css。
 */

import type { ReactNode } from "react";

type ConfirmDialogProps = {
  /** 操作类型，如「删除预设」 */
  title: string;
  /** 弹窗中间的内容 */
  children: ReactNode;
  /** 默认 normal */
  variant?: "normal" | "danger";
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  title,
  children,
  variant = "normal",
  confirmLabel = "确认",
  cancelLabel = "取消",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    // 点遮罩 = 取消。Esc 的 keydown 从焦点按钮冒泡上来，也归到取消
    <div
      className="dialog-overlay"
      onClick={onCancel}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">{title}</h2>
        <div className="dialog-content">{children}</div>
        <div className="dialog-foot">
          <button
            type="button"
            className={`dialog-btn dialog-btn--cancel-${variant}`}
            autoFocus={variant === "danger"}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`dialog-btn dialog-btn--confirm-${variant}`}
            autoFocus={variant === "normal"}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
