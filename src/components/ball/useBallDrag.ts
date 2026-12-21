/**
 * 球拖动：指针按下 → 移动（rAF 节流 setPosition）→ 松手（边界夹紧 + 落盘球心）。
 *
 * - 不走 startDragging()：NOACTIVATE 窗口下窗口拖拽行为不可靠，自己算
 *   屏幕坐标 + moveBallTo（见 FloatingBall 文件头的关键差异 2）。
 * - 位移小于 CLICK_MOVE_TOLERANCE 就是纯点击 —— 按交互约定左键单击无任何反应。
 * - `onInteract` 在按下 / 确认拖动时被调（调用方用来收掉右键菜单）。
 * - 全局兜底：pointerup 可能落在别的元素上，必须无条件清掉拖动状态。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { BALL_RADIUS, WINDOW_SIZE } from "../../lib/dropGeometry";
import { moveBallTo, saveBallPosition } from "../../lib/ipc";

/** 位移小于这个值（CSS px）不算拖动，算一次纯左键点击 */
const CLICK_MOVE_TOLERANCE = 4;

type DragState = {
  el: HTMLElement | null;
  pointerId: number;
  startScreenX: number;
  startScreenY: number;
  origin: { x: number; y: number } | null;
  moved: boolean;
  raf: number;
  pending: { x: number; y: number } | null;
  current: { x: number; y: number } | null;
};

export function useBallDrag(onInteract?: () => void) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;

  const flushMove = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    d.raf = 0;
    if (d.pending) {
      const p = d.pending;
      d.pending = null;
      d.current = p;
      void moveBallTo(p.x, p.y);
    }
  }, []);

  const onBallPointerDown = useCallback(
    async (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      onInteractRef.current?.();
      const btn = e.currentTarget;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        /* 忽略 */
      }

      dragRef.current = {
        el: btn as HTMLElement,
        pointerId: e.pointerId,
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        origin: null,
        moved: false,
        raf: 0,
        pending: null,
        current: null,
      };

      try {
        const pos = await getCurrentWindow().outerPosition();
        if (dragRef.current) dragRef.current.origin = { x: pos.x, y: pos.y };
      } catch (err) {
        console.error("[drag] 取窗口位置失败", err);
      }
    },
    [],
  );

  const onBallPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;

      // 守卫：左键已经松开却还收到 move（pointerup 丢失）时，立刻终止拖动，
      // 否则残留状态会让后续鼠标移动把窗口拖走。
      if ((e.buttons & 1) === 0) {
        dragRef.current = null;
        try {
          d.el?.releasePointerCapture(d.pointerId);
        } catch {
          /* 忽略 */
        }
        setDragging(false);
        return;
      }

      const dxCss = e.screenX - d.startScreenX;
      const dyCss = e.screenY - d.startScreenY;
      if (!d.moved) {
        if (Math.hypot(dxCss, dyCss) < CLICK_MOVE_TOLERANCE) return;
        d.moved = true;
        setDragging(true);
        onInteractRef.current?.();
      }
      if (!d.origin) return;

      const dpr = window.devicePixelRatio || 1;
      const next = {
        x: Math.round(d.origin.x + dxCss * dpr),
        y: Math.round(d.origin.y + dyCss * dpr),
      };
      d.pending = next;
      if (!d.raf) d.raf = requestAnimationFrame(flushMove);
    },
    [flushMove],
  );

  const endDrag = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      if (d.raf) cancelAnimationFrame(d.raf);
      setDragging(false);
      try {
        e.currentTarget.releasePointerCapture(d.pointerId);
      } catch {
        /* 忽略 */
      }

      // 没移动就是一次纯左键点击 —— 按约定无任何反应，直接返回
      if (!d.moved) return;

      const dpr = window.devicePixelRatio || 1;
      const last = d.current ?? d.pending ?? d.origin;
      if (!last) return;

      // 球心逻辑坐标 = 物理左上角 / dpr + 144
      let cx = last.x / dpr + WINDOW_SIZE / 2;
      let cy = last.y / dpr + WINDOW_SIZE / 2;

      const margin = BALL_RADIUS + 6;
      const maxX = (window.screen.availWidth || 1920) - margin;
      const maxY = (window.screen.availHeight || 1080) - margin;
      const clampedX = Math.min(Math.max(cx, margin), maxX);
      const clampedY = Math.min(Math.max(cy, margin), maxY);

      if (clampedX !== cx || clampedY !== cy) {
        cx = clampedX;
        cy = clampedY;
        void moveBallTo(
          Math.round((cx - WINDOW_SIZE / 2) * dpr),
          Math.round((cy - WINDOW_SIZE / 2) * dpr),
        );
      }
      void saveBallPosition(cx, cy);
    },
    [],
  );

  // 全局兜底：pointerup 可能落在别的元素上，必须无条件清掉拖动状态
  useEffect(() => {
    const stop = () => {
      if (!dragRef.current) return;
      const d = dragRef.current;
      dragRef.current = null;
      if (d.raf) cancelAnimationFrame(d.raf);
      try {
        d.el?.releasePointerCapture(d.pointerId);
      } catch {
        /* 忽略：未捕获或已释放 */
      }
      setDragging(false);
    };
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
      window.removeEventListener("blur", stop);
    };
  }, []);

  return { dragging, onBallPointerDown, onBallPointerMove, onBallPointerUp: endDrag };
}
