/**
 * 轻提示（导入 / 导出预设的结果）。
 *
 * 动效参考 transitions.dev 的 Toast open/close：从下方淡入，同时从模糊变清晰、
 * 由小放大；退出时反向。样式在 settings.css 的 .toast 里。
 *
 * 自动消失：到 duration 收起；退出动画播完后通知父级卸载。
 * prefers-reduced-motion 下动画不播，另有兜底定时器负责卸载。
 * 点击 toast 可提前关闭。
 */

import { Check, X, ExclamationMark  } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type ToastType = "success" | "error" | "warning";

type Props = {
  message: string;
  /** 提示类型：决定左侧图标与底色 */
  type?: ToastType;
  /** 完整显示时长（毫秒） */
  duration?: number;
  /** 退出动画结束、可以从 DOM 移除时调用 */
  onDone: () => void;
};

/** 与 CSS 里 toast-out 的时长对齐，多留 40ms 余量 */
const CLOSE_FALLBACK_MS = 220;

export function Toast({ message, type = "success", duration = 2600, onDone }: Props) {
  const [closing, setClosing] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const finishedRef = useRef(false);

  const finish = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    doneRef.current();
  };

  // 到点收起
  useEffect(() => {
    const timer = window.setTimeout(() => setClosing(true), duration);
    return () => window.clearTimeout(timer);
  }, [duration]);

  // 收起后等退出动画播完；动画被降级/跳过时由定时器兜底
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(finish, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
    // finish 只依赖稳定的 ref，不需要进依赖表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);

  return (
    <div className="toast-viewport" aria-live="polite" aria-atomic="true">
      <div
        className="toast"
        role="status"
        data-state={closing ? "closed" : "open"}
        data-type={type}
        onClick={() => setClosing(true)}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && closing) finish();
        }}
      >
        <span className={`toast-icon toast-icon--${type}`} aria-hidden="true">
          {type === "success" && <Check size={20} strokeWidth={2.8} />}
          {type === "error" && <X size={22} strokeWidth={2.8} />}
          {type === "warning" && <ExclamationMark size={20} strokeWidth={2.8} />}
        </span>
        <span className="toast-message">{message}</span>
      </div>
    </div>
  );
}
