/**
 * 订阅应用配置：挂载时读一次，之后每次保存（`qrt:config-changed`）自动重读。
 * 悬浮球和重命名页都用它，所以两边的预设永远和设置页保存的一致。
 *
 * 读失败时退回兜底配置（纯浏览器预览里没有 Tauri），页面不至于空白。
 */

import { useEffect, useState } from "react";

import { FALLBACK_CONFIG, type AppConfig } from "../lib/config";
import { getConfig, onConfigChanged } from "../lib/ipc";

export function useAppConfig(): AppConfig {
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const load = () => {
      void getConfig()
        .then((next) => {
          if (!disposed) setConfig(next);
        })
        .catch((err) => {
          console.error("[useAppConfig] 读取配置失败，使用兜底配置", err);
        });
    };

    // 监听器注册完成前组件就卸载了（React 开发模式的 StrictMode 会这样）：立刻取消
    const track = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten)))
        .catch(() => {
          /* 纯浏览器预览里没有 Tauri 事件 */
        });
    };

    load();
    track(onConfigChanged(load));

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  return config;
}
