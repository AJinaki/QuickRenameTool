/**
 * 标签输入行：一个输入框 + 右边的圆形添加按钮。
 * 回车或点按钮添加；去掉首尾空白，空值忽略。
 */

import { useState } from "react";
import { Plus } from "lucide-react";

import { CircleButton } from "./CircleButton";

type Props = {
  placeholder: string;
  /** 添加按钮的无障碍名称 */
  addLabel: string;
  onAdd: (text: string) => void;
};

export function TagInput({ placeholder, addLabel, onAdd }: Props) {
  const [value, setValue] = useState("");

  const add = () => {
    const text = value.trim();
    if (!text) return;
    onAdd(text);
    setValue("");
  };

  return (
    <div className="tag-input-row">
      <input
        className="text-input tag-input"
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          // 输入法里按回车是在确认候选词，不是添加
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          add();
        }}
      />
      <CircleButton aria-label={addLabel} title={addLabel} onClick={add}>
        <Plus size={20} strokeWidth={2.25} aria-hidden />
      </CircleButton>
    </div>
  );
}
