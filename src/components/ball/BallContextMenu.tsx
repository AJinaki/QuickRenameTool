/**
 * 球的右键菜单（设置 / 退出）。
 *
 * 为什么 React 自绘而不用系统原生菜单：WS_EX_NOACTIVATE 窗口上原生菜单会被
 * 系统立刻取消，这正是旧版「右键没反应」的根因（见 FloatingBall 文件头）。
 *
 * 这个组件还管两件配套的事：
 * - 开菜单时把整窗命中打开、关菜单时收回 —— 菜单画在球右下方、大部分落在
 *   收起态的命中区之外，不开整窗命中就点不到菜单项；
 * - 点菜单外的地方要能关掉菜单。
 */

import { useEffect, useRef } from "react";

import { WINDOW_SIZE } from "../../lib/dropGeometry";
import { setBallOpen } from "../../lib/ipc";

type BallContextMenuProps = {
  /** 菜单锚点（球右下方）；null = 关闭 */
  menu: { x: number; y: number } | null;
  /** 球当前的展开态：决定菜单关闭时要不要把命中区收回球 */
  open: boolean;
  onClose: () => void;
  onSettings: () => void;
  onExit: () => void;
};

export function BallContextMenu({ menu, open, onClose, onSettings, onExit }: BallContextMenuProps) {
  // open 只在 menu 变化的 effect 里被读一次，存 ref 保持依赖表只有 [menu]
  const openRef = useRef(open);
  openRef.current = open;

  // 菜单开着时点别处关闭。
  // 必须排除菜单自身：pointerdown 会先于 click 触发，若无视地点在菜单按钮上，
  // React 会在 click 之前就把按钮卸载掉，onClick 永远等不到 —— 这正是
  // 之前「点退出没反应」的第二个原因。
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest(".ctx-menu")) return;
      onClose();
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu, onClose]);

  // 菜单开着时整窗都要可命中：收起态下 Win32 只放行球半径以内，
  // 而菜单画在球右下方、大部分落在球外，不打开整窗命中就点不到菜单项。
  useEffect(() => {
    if (menu) {
      void setBallOpen(true);
    } else if (!openRef.current) {
      // 菜单没有动画，收起态下可以直接把命中区收回球
      void setBallOpen(false);
    }
  }, [menu]);

  const menuStyle = menu
    ? {
        left: Math.min(menu.x, WINDOW_SIZE - 148),
        top: Math.min(Math.max(menu.y, 4), WINDOW_SIZE - 104),
      }
    : undefined;

  if (!menu) return null;

  return (
    <div className="ctx-menu" style={menuStyle} role="menu">
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onSettings();
        }}
      >
        设置
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onExit();
        }}
      >
        退出
      </button>
    </div>
  );
}
