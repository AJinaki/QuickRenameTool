/**
 * 主题：三种模式（亮 / 暗 / 跟随系统），最终都归结为 `<html data-theme>` 上的一个值，
 * 颜色由 tokens.css 按这个值切换。
 *
 * 主题是全局设置，悬浮球、重命名、设置三个窗口要同时变，所以分三步：
 * 1. 启动：每个窗口自己 `initTheme()` —— 先按系统主题画一遍，再从配置读出主题覆盖；
 * 2. 设置页切主题：本窗口 `applyTheme()`，同时 `previewTheme()` 广播给其他窗口，
 *    立刻就能看到效果，不用等保存；
 * 3. 保存之后 Rust 会广播 `qrt:config-changed`，各窗口再按配置里的值对齐一次。
 *
 * 跟随系统时监听 `prefers-color-scheme`，系统切深浅色会实时跟着变。
 *
 * `?theme=light|dark` 调试参数优先级最高：写死主题，配置和预览事件都不再改动它，
 * 用来在浏览器里单独检查某个主题的外观。
 */

import { getConfig, onConfigChanged, onThemePreview, previewTheme } from "./ipc";
import { debugParam } from "./debugFlags";
import type { ThemeMode } from "./config";

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

let mode: ThemeMode = "system";
let override: "light" | "dark" | null = null;
let ready: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** 实际生效的主题（设置里选的是「跟随系统」时，这里才是真正的答案） */
export function getResolvedTheme(): "light" | "dark" {
  if (override) return override;
  return mode === "system" ? (systemDark.matches ? "dark" : "light") : mode;
}

/** 订阅实际生效主题的变化（供 Canvas / WebGL 组件同步明暗，如 metal-fx） */
export function subscribeResolvedTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function paint() {
  const theme = getResolvedTheme();
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
  }
  listeners.forEach((listener) => listener());
}

/** 应用某个主题模式（本窗口立即生效）。 */
export function applyTheme(next: ThemeMode) {
  mode = next;
  paint();
}

/** 调试参数 `?theme=` 是否写死了主题。写死时配置里的主题不再生效。 */
function isThemeOverridden(): boolean {
  return override !== null;
}

function readOverride() {
  const raw = debugParam("theme");
  override = raw === "light" || raw === "dark" ? raw : null;
}

/**
 * 启动时调用一次：先处理调试参数并按系统主题画一遍，再从配置读主题覆盖。
 * 重复调用返回同一个 Promise；读配置失败时保持跟随系统，Promise 照样 resolve。
 *
 * 悬浮球窗口要等这个 Promise 落定再显示：系统是深色、设置却是浅色时，
 * 否则会先闪一下深色的球。
 */
export function initTheme(): Promise<void> {
  if (ready) return ready;
  readOverride();
  paint();
  ready = override
    ? Promise.resolve()
    : getConfig()
        .then((config) => applyTheme(config.Theme))
        .catch((err) => {
          console.error("[theme] 读取主题失败，保持跟随系统", err);
        });
  return ready;
}

/** 设置页切主题时调用：其他窗口立即跟着变（即时预览，未保存）。 */
export async function previewThemeEverywhere(next: ThemeMode): Promise<void> {
  applyTheme(next);
  try {
    await previewTheme(next);
  } catch (err) {
    // 纯浏览器预览里没有 Tauri 事件，本窗口已经生效就够了
    console.error("[theme] 广播主题失败", err);
  }
}

// 跟随系统：系统切深浅色时实时跟着变（调试参数写死的不动）
systemDark.addEventListener("change", () => {
  if (mode === "system") paint();
});

/**
 * 订阅其他窗口发来的主题预览、以及保存后的配置变更。
 * 返回取消订阅的函数（事件监听注册完成前就已经卸载时内部会自行清理）。
 */
export function followThemeEvents(): () => void {
  let disposed = false;
  const unlisteners: Array<() => void> = [];
  const track = (promise: Promise<() => void>) => {
    promise
      .then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten)))
      .catch(() => {
        /* 纯浏览器预览里没有 Tauri 事件 */
      });
  };

  track(
    onThemePreview((next) => {
      if (!isThemeOverridden()) applyTheme(next);
    }),
  );
  track(
    onConfigChanged(() => {
      if (isThemeOverridden()) return;
      void getConfig()
        .then((config) => applyTheme(config.Theme))
        .catch(() => {
          /* 读不到就保持现状 */
        });
    }),
  );

  return () => {
    disposed = true;
    unlisteners.forEach((unlisten) => unlisten());
  };
}
