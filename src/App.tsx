import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { FloatingBall } from "./components/ball/FloatingBall";
import { GooeyProbe } from "./debug/GooeyProbe";
import { debugParam } from "./lib/debugFlags";
import { setPassthroughMode, showBall } from "./lib/ipc";
import { followThemeEvents, initTheme } from "./lib/theme";
import { RenamePage } from "./pages/RenamePage";
import { SettingsPage } from "./pages/SettingsPage";
import "./styles/tokens.css";
import "./styles/ball.css";
import "./styles/rename.css";
import "./styles/settings.css";
import "./styles/dialog.css";
import "./styles/bubble.css";

/** L3 对比用：?passthrough=region 切到 SetWindowRgn 方案 */
function applyPassthrough() {
  const mode = debugParam("passthrough");
  if (mode === "region" || mode === "hittest") {
    void setPassthroughMode(mode);
  }
}

/**
 * 窗口 label 决定渲染哪个页面：
 * ball = 悬浮球，rename = 重命名窗口，settings = 设置窗口。
 * 其余 label（目前没有）按悬浮球处理。
 */
function currentWindowLabel(): string {
  // 纯浏览器调试入口（?preview=rename|settings）没有 Tauri 窗口可问，按预览参数路由
  const preview = debugParam("preview");
  if (preview === "rename" || preview === "settings") return preview;
  return getCurrentWindow().label;
}

export const WINDOW_LABEL = currentWindowLabel();

// 模块加载时就把主题画上，赶在 React 第一次渲染之前：
// 这样深色系统 / 深色主题不会先闪一帧浅色（配置里的主题随后异步到位，见 lib/theme.ts）
void initTheme();

export default function App() {
  useEffect(() => {
    // 主题：从配置里读（?theme= 调试参数优先），之后跟着设置页的预览和保存事件走。
    // 逻辑都在 lib/theme.ts，这里只负责在卸载时取消订阅。
    const stopFollowing = followThemeEvents();

    // 下面这些只对悬浮球窗口有意义
    if (WINDOW_LABEL !== "ball") return stopFollowing;

    applyPassthrough();

    // 等主题落定、再等两帧，才让 Rust 显示窗口：
    // 压掉 WebView2 首帧白闪，也避免「系统深色 + 设置浅色」时先闪一下深色的球。
    let disposed = false;
    let raf1 = 0;
    let raf2 = 0;
    void initTheme().finally(() => {
      if (disposed) return;
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          void showBall();
        });
      });
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      stopFollowing();
    };
  }, []);

  if (WINDOW_LABEL === "rename") return <RenamePage />;
  if (WINDOW_LABEL === "settings") return <SettingsPage />;

  const probe = debugParam("probe");
  return probe === "gooey" ? <GooeyProbe /> : <FloatingBall />;
}
