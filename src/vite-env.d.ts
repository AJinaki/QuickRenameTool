/// <reference types="vite/client" />

/** 应用版本号：vite.config.ts 的 define 注入，值取自 src-tauri/tauri.conf.json */
declare const __APP_VERSION__: string;

/**
 * WebView2 宿主注入到页面的桥（`window.chrome.webview`）。
 * 只在 WebView2 里存在；纯浏览器调试（vite dev 直接开 localhost）下没有，调用前必须判空。
 */
interface Window {
  chrome?: {
    webview?: {
      /**
       * 消息 + 附加对象一起发给宿主（Rust）。
       * message 必须是 JSON 字符串：wry 的 IPC handler 用
       * TryGetWebMessageAsString 读消息，传对象会被它拦掉、原生侧收不到。
       */
      postMessageWithAdditionalObjects(message: string, objects: File[]): void;
    };
  };
}
