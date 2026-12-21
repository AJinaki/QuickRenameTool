/**
 * 预设卡片正面的内容（PresetStack 的 renderFront 渲染）：
 * 改名按钮 / 名字或改名输入框 / 默认图钉角标 / 删除按钮。
 * 从 SettingsPage 拆出 —— 卡片正面只负责展示与回调，改名状态仍归页面管。
 */

import type { RefObject } from "react";
import { PenLine, Pin, X } from "lucide-react";

import type { DraftPreset } from "./useSettingsDraft";

type PresetCardFrontProps = {
  preset: DraftPreset;
  /** 这张卡是不是正处于改名状态 */
  editing: boolean;
  /** 是不是默认预设（右上角画图钉角标） */
  isDefault: boolean;
  /** 能不能删（至少保留一个预设） */
  canDelete: boolean;
  renameValue: string;
  /** 改名输入框 ref：出现时页面侧要全选旧名字 */
  renameInputRef: RefObject<HTMLInputElement | null>;
  onRenameValueChange: (value: string) => void;
  onStartRename: () => void;
  onFinishRename: () => void;
  onCancelRename: () => void;
  /** 点删除：先弹危险确认，确认了才真删 */
  onRequestDelete: () => void;
};

export function PresetCardFront({
  preset,
  editing,
  isDefault,
  canDelete,
  renameValue,
  renameInputRef,
  onRenameValueChange,
  onStartRename,
  onFinishRename,
  onCancelRename,
  onRequestDelete,
}: PresetCardFrontProps) {
  return (
    <>
      <button
        type="button"
        className="stack-card-btn"
        aria-label="重命名预设"
        title="重命名预设"
        onClick={onStartRename}
      >
        <PenLine size={16} strokeWidth={2} aria-hidden />
      </button>
      {editing ? (
        <input
          ref={renameInputRef}
          className="stack-card-input"
          type="text"
          value={renameValue}
          aria-label="预设名称"
          autoFocus
          onChange={(e) => onRenameValueChange(e.target.value)}
          onBlur={onFinishRename}
          onKeyDown={(e) => {
            // 输入法里按回车是在确认候选词，不是提交
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") onFinishRename();
            else if (e.key === "Escape") onCancelRename();
          }}
        />
      ) : (
        <>
          <span className="stack-card-name" title={preset.Name}>
            {preset.Name}
          </span>
          {/* 默认预设的图钉角标：顺时针转 45°，跟「设为默认」按钮同一枚图标 */}
          {isDefault && (
            <Pin
              className="stack-card-default-pin"
              size={14}
              strokeWidth={2.25}
              aria-hidden
            />
          )}
        </>
      )}
      <button
        type="button"
        className="stack-card-btn stack-card-btn--danger"
        aria-label="删除预设"
        title={canDelete ? "删除预设" : "至少保留一个预设"}
        disabled={!canDelete}
        onClick={onRequestDelete}
      >
        <X size={16} strokeWidth={2.25} aria-hidden />
      </button>
    </>
  );
}
