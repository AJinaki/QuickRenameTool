/**
 * 悬浮在页面最下方的底栏：上一个 / 文件名输入框 / 下一个 / 确认。
 * 翻页 = 在多个待重命名文件之间切换；输入框里的就是当前文件的新文件名（不含扩展名）。
 *
 * 校验：文件名为空或含非法字符时由调用方传 errorHint，底栏在输入框上方红字提示
 * 并禁用确认按钮（对齐 WPF NamingPopupWindow 的 ValidateName）。
 *
 * 结果页（hidden）：点确认后整条底栏藏起来 —— 文件都已经改名，没有可切换的文件、
 * 可改的名字，关闭走右上角的 ×。但底栏不卸载：确认按钮是 DistortionWave 波浪的起点
 * （confirmRef），卸载了波浪就只能从默认位置掀起。
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Ref } from "react";

import { BubbleToast } from "../ui/BubbleToast";
import { MetalConfirmButton } from "./MetalConfirmButton";

type RenameBarProps = {
  value: string;
  onValueChange: (text: string) => void;
  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  /** 确认按钮；null = 空名或含非法字符，按钮禁用 */
  errorHint?: string | null;
  canConfirm?: boolean;
  /** 传给确认按钮的 ref（DistortionWave 的波浪要从这颗按钮上掀起来） */
  confirmRef?: Ref<HTMLButtonElement>;
  /** 结果页：整条底栏藏起来（不可见、不可点、不可聚焦），但保持挂载（见文件头） */
  hidden?: boolean;
  onConfirm?: () => void;
};

export function RenameBar({
  value,
  onValueChange,
  onPrev,
  onNext,
  canPrev,
  canNext,
  errorHint = null,
  canConfirm = true,
  confirmRef,
  hidden = false,
  onConfirm,
}: RenameBarProps) {
  return (
    <div className="rename-bar" inert={hidden}>
      <button
        type="button"
        className="rename-nav"
        aria-label="上一个文件"
        title="上一个文件"
        disabled={!canPrev}
        onClick={onPrev}
      >
        <ChevronLeft size={20} strokeWidth={2.25} aria-hidden />
      </button>

      <div className="rename-name-wrap">
        <input
          className="rename-name"
          type="text"
          value={value}
          placeholder="点选标签或输入文件名"
          aria-label="新文件名"
          aria-invalid={errorHint ? true : undefined}
          spellCheck={false}
          onChange={(e) => onValueChange(e.target.value)}
        />
        {/* 校验提示（对齐 WPF ValidateName）：常驻气泡悬浮在输入框上方 */}
        {errorHint && <BubbleToast>{errorHint}</BubbleToast>}
      </div>

      <button
        type="button"
        className="rename-nav"
        aria-label="下一个文件"
        title="下一个文件"
        disabled={!canNext}
        onClick={onNext}
      >
        <ChevronRight size={20} strokeWidth={2.25} aria-hidden />
      </button>

      <MetalConfirmButton
        disabled={canConfirm === false}
        hidden={hidden}
        confirmRef={confirmRef}
        onConfirm={onConfirm}
      />
    </div>
  );
}
