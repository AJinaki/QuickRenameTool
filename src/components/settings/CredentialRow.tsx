/**
 * 凭据状态行（设置页 OCR / 大模型手风琴里用）：环境变量名 + 设了没有 + 复制变量名。
 * 从 SettingsPage 拆出，样式类（cred-*）在 settings.css。
 */

import { useEffect, useRef, useState } from "react";

/** OCR / LLM 徽标的配色类（settings.css 的 .cred-badge）：ok 已配置 / missing 未配置 / off 已关闭 */
export type BadgeState = "ok" | "missing" | "off";

export function badgeClass(state: BadgeState): string {
  return `cred-badge is-${state}`;
}

/** 徽标文字与配色一一对应 */
export function badgeLabel(state: BadgeState): string {
  return state === "off" ? "已关闭" : state === "ok" ? "已配置" : "未配置";
}

/** 一行凭据状态：叫法 + 环境变量名 + 设了没有 + 复制变量名 */
export function CredentialRow({ env, configured }: { env: string; configured: boolean }) {
  return (
    <div className="cred-row">
      <code className="cred-env">{env}</code>
      <span className={`cred-state ${configured ? "is-ok" : "is-missing"}`}>
        {configured ? "已配置" : "未配置"}
      </span>
      <CopyEnvNameButton name={env} />
    </div>
  );
}

/** 把环境变量名复制到剪贴板，方便去系统设置里粘贴 */
function CopyEnvNameButton({ name }: { name: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(name);
      setState("done");
    } catch (err) {
      console.error("[SettingsPage] 复制失败", err);
      setState("failed");
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1500);
  };

  return (
    <button type="button" className="pill-btn" onClick={() => void copy()}>
      {state === "done" ? "已复制" : state === "failed" ? "复制失败" : "复制变量名"}
    </button>
  );
}
