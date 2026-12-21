/**
 * 圆形悬浮按钮：40px、白色、柔和投影，悬停抬起、按下收紧。
 * 样式与重命名页的翻页按钮 / 关闭按钮一致（见 settings.css 的 .circle-btn）。
 *
 * variant：
 * - default  白底深色图标（新增预设、设为默认预设、导入 / 导出预设）
 * - confirm  对勾（保存）：配色走单独的「对勾按钮」令牌，和重命名页的确认 ✓ 同一组
 * - danger   浅红圆底 + 红色 ×（删除、放弃修改）
 *
 * aria-pressed="true" 时呈按下态（图钉：这个预设已经是默认预设）。
 */

import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "confirm" | "danger";
};

export function CircleButton({ variant = "default", className, ...rest }: Props) {
  const cls = [
    "circle-btn",
    variant !== "default" && `circle-btn--${variant}`,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button type="button" className={cls} {...rest} />;
}
