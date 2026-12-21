/**
 * Tauri 事件监听的统一注册点：把「注册竞态 + 卸载清理」的样板收进一个 hook。
 *
 * 直接调 `listen()` / `onXxx()` 时，每个调用点都要自己写 disposed / unlisten：
 * 监听注册是异步的，如果组件在注册完成前就卸载（React 开发模式的 StrictMode
 * 必然如此），必须在拿到 unlisten 的当场退订。这个 hook 把这段守卫收进来，
 * 调用方只给订阅函数和处理器。
 *
 * handler 存进 ref：监听器只注册一次，触发时永远调最新一帧的 handler，
 * 所以回调里可以直接用最新的 props / state，不必担心闭包过期。
 *
 * 不适合本 hook 的场景：
 * - 注册完成后还要「补拉一次」的（listen-then-take，如重命名页接收悬浮球交来的
 *   请求）：补拉必须严格排在注册完成之后，时序敏感，保留各自的 useEffect；
 * - 非 React 环境的订阅（lib/theme.ts 的 followThemeEvents 返回退订函数）；
 * - useAppConfig 需要在纯浏览器预览里静默容错，保留自己的 track() 写法。
 */

import { useEffect, useRef } from "react";

type ListenOptions = {
  /** false 时不注册（如 ?preview= 调试模式没有 Tauri 命令可调） */
  enabled?: boolean;
  /** 出错日志的前缀，便于定位是哪个监听 */
  label?: string;
};

export function useTauriListen<T>(
  subscribe: (handler: (payload: T) => void) => Promise<() => void>,
  handler: (payload: T) => void,
  options?: ListenOptions,
): void {
  const { enabled = true, label } = options ?? {};
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const un = await subscribe((payload) => handlerRef.current(payload));
        if (disposed) {
          un();
          return;
        }
        unlisten = un;
      } catch (err) {
        console.error(`[useTauriListen${label ? ` ${label}` : ""}] 注册监听失败`, err);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
    // subscribe 由调用方保证稳定（模块级函数或静态引用）；handler 走 ref，不进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}
