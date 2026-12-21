/**
 * 重命名页底栏的确认修改按钮：Lucide Pencil + metal-fx 的 Circle Button 金属圆环。
 *
 * - 主题走 App 自己的 data-theme（metal-fx 的 theme="auto" 只认系统主题，不能用）。
 * - 禁用 / 结果页隐藏 / 系统要求减少动态效果时暂停 shader 并关掉漫游光晕；
 *   静止的那一帧金属环仍然保留，不会突然消失。
 * - 真正的 <button> 仍由调用方传 ref：DistortionWave 的波浪要从这颗按钮上掀起来。
 *   MetalFx 会规范化子按钮的边框 / 背景 / outline，按钮的普通圆形外观只作为
 *   WebGL2 不可用时的降级样式（见 rename.css）。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { MetalFx, useMetalBend } from "metal-fx";
import { Pencil } from "lucide-react";

import {
  getResolvedTheme,
  subscribeResolvedTheme,
} from "../../lib/theme";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia(REDUCED_MOTION).matches,
  );

  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION);
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return reduced;
}

type MetalConfirmButtonProps = {
  /** 空名或含非法字符时禁用 */
  disabled?: boolean;
  /** 结果页：底栏隐藏但保持挂载（波浪起点还在），同时停掉 shader */
  hidden?: boolean;
  /** 挂在真正的 <button> 上，供 DistortionWave 取波浪起点 */
  confirmRef?: Ref<HTMLButtonElement>;
  onConfirm?: () => void;
};

export function MetalConfirmButton({
  disabled = false,
  hidden = false,
  confirmRef,
  onConfirm,
}: MetalConfirmButtonProps) {
  const theme = useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedTheme,
    getResolvedTheme,
  );
  const reduceMotion = usePrefersReducedMotion();

  const fxRef = useRef<HTMLDivElement>(null);
  useMetalBend(fxRef);

  const still = reduceMotion || disabled || hidden;

  return (
    <MetalFx
      ref={fxRef}
      className={`rename-confirm-metal${disabled ? " is-disabled" : ""}`}
      variant="circle"
      preset="chromatic"
      theme={theme}
      strength={0.9}
      innerShadow
      paused={still}
      disableGlow={still}
    >
      <button
        type="button"
        className="rename-confirm"
        ref={confirmRef}
        aria-label="确认修改"
        title="确认修改"
        disabled={disabled}
        onClick={() => void onConfirm?.()}
      >
        <Pencil size={18} strokeWidth={2.25} aria-hidden />
      </button>
    </MetalFx>
  );
}
