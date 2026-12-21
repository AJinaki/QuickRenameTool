/**
 * 常驻警告气泡：矩形气泡，底边中心带一个朝下的小尖角，悬浮在锚点元素上方。
 * 左侧是红色圆形白感叹号图标（失败 / 非法一类的提示）。
 *
 * 用法：把锚点元素（输入框等）包进 `position: relative` 的容器，气泡作为容器的
 * 子元素会自动吸在容器上沿、水平居中，尖角朝下指向锚点。
 *
 * 常驻：显示与隐藏完全由调用方控制（传不传这个组件），不会自动消失；
 * `pointer-events: none`，不挡下面的点击，z-index 高于普通内容。
 * 样式见 styles/bubble.css，颜色全部来自 tokens.css。
 */

import { ExclamationMark } from "lucide-react";
import type { ReactNode } from "react";

export function BubbleToast({ children }: { children: ReactNode }) {
  return (
    <div className="bubble-toast" role="alert">
      <span className="bubble-toast-icon" aria-hidden="true">
        <ExclamationMark size={12} strokeWidth={3} />
      </span>
      <span className="bubble-toast-message">{children}</span>
    </div>
  );
}
