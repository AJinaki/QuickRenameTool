/**
 * 重命名页「重新识别当前文件」的等待遮罩。
 *
 * 白色磨砂半透明盖住整个窗口（包括右上角按钮，避免刷新过程中翻页 / 改文件 / 关窗）；
 * 中间是 libraries.dev/orbs 的 Composing 状态，下方是纯文字取消按钮。
 * 通过 portal 挂到 body：不受 DistortionWave 的层叠上下文影响。
 */

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ThinkingOrb } from "thinking-orbs";

export function RefreshOverlay({ onCancel }: { onCancel: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  return createPortal(
    <div
      className="rename-refresh-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="正在重新识别当前文件"
      aria-busy="true"
      onKeyDown={(e) => {
        // 遮罩里只有「取消」一个可聚焦控件：把 Tab 留在它身上，避免键盘跑到底下的页面。
        if (e.key === "Tab") {
          e.preventDefault();
          cancelRef.current?.focus();
        }
      }}
    >
      <div className="rename-refresh-content">
        <ThinkingOrb state="composing" size={64} theme="light" aria-hidden />
        <button
          ref={cancelRef}
          type="button"
          className="rename-refresh-cancel"
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>,
    document.body,
  );
}
