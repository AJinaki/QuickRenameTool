/**
 * 通用信息弹窗：标题 + 内容 + 单个按钮。测试连接结果这类只读信息用；
 * 要确认 / 取消的用 ConfirmDialog。样式复用 styles/dialog.css。
 */

import type { ReactNode } from "react";

type InfoDialogProps = {
  /** 弹窗标题，如「腾讯云 OCR 测试」 */
  title: string;
  /** 弹窗中间的内容 */
  children: ReactNode;
  /** 确认按钮文字，默认「好」 */
  confirmLabel?: string;
  onClose: () => void;
};

export function InfoDialog({
  title,
  children,
  confirmLabel = "好",
  onClose,
}: InfoDialogProps) {
  return (
    // 点遮罩 = 关闭。Esc 的 keydown 从焦点按钮冒泡上来，也归到关闭
    <div
      className="dialog-overlay"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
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
            className="dialog-btn dialog-btn--confirm-normal"
            autoFocus
            onClick={onClose}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
