/**
 * HTML5 拖入时的 OCR 缓存探测：drop 那一刻真实路径还没到（走的是路径旁路，
 * 见 useFileDrop.ts），所以先记下这批参数，等 Rust 把路径回传（通常几百毫秒内）
 * 再探缓存命中数，把提示条更新成「已命中缓存 x/N」。
 *
 * 超过提示条的展示窗口（2.2s，与 FloatingBall 的 showHint 默认时长一致）就不再
 * 更新 —— 免得提示已经消失又冒出来一条过时的。探测失败保留原文案，
 * 识别结果稍后自然揭晓。
 */

import { useRef } from "react";

import { filterAccepted } from "../../lib/dropGeometry";
import {
  ocrCacheHits,
  onDroppedFilePaths,
  type DroppedFilePathsPayload,
  type OcrCacheProbe,
} from "../../lib/ipc";
import { useTauriListen } from "../../lib/useTauriListen";

/** 提示条的展示窗口：drop 后超过这么久的旁路路径就不再触发探测更新 */
export const HINT_VISIBLE_MS = 2200;

type PendingProbe = {
  presetName: string;
  itemNames: string[];
  /** 落点没对准预设球、回退默认预设时带上的提示语，探测更新时保留在 detail 里 */
  fallbackNote?: string;
  at: number;
};

/** 探测结果 → 提示条主文案；0 命中但其他预设识别过时，顺带把原因讲清楚 */
export function probeHintText(probe: OcrCacheProbe): string {
  if (probe.hits > 0) {
    return `已命中缓存 ${probe.hits}/${probe.total} 个文件`;
  }
  const others = probe.otherPresets ?? [];
  if (others.length > 0) {
    return `缓存未命中 · 这些文件已按「${others.join("」「")}」识别过`;
  }
  return `已命中缓存 0/${probe.total} 个文件`;
}

export function useDropCacheProbe(
  /** 用探测结果替换提示条内容；不带定时器 —— 计时归 FloatingBall 的 showHint 管 */
  updateHint: (hint: { text: string; detail?: string; tone?: "info" | "error" }) => void,
) {
  const pendingProbeRef = useRef<PendingProbe | null>(null);
  const updateHintRef = useRef(updateHint);
  updateHintRef.current = updateHint;

  /** HTML5 通道：drop 时没有真实路径，先记下这批参数 */
  const deferProbe = (presetName: string, itemNames: string[], fallbackNote?: string) => {
    pendingProbeRef.current = { presetName, itemNames, fallbackNote, at: Date.now() };
  };

  useTauriListen<DroppedFilePathsPayload>(
    onDroppedFilePaths,
    ({ paths }) => {
      const pending = pendingProbeRef.current;
      pendingProbeRef.current = null;
      if (!pending || paths.length === 0) return;
      if (Date.now() - pending.at > HINT_VISIBLE_MS) return;
      // 与识别同口径过滤，total 才对得上；不支持的后端也探不到，只是白白撑大分母
      void ocrCacheHits(filterAccepted(paths), pending.presetName, pending.itemNames)
        .then((probe) => {
          if (Date.now() - pending.at > HINT_VISIBLE_MS) return;
          updateHintRef.current({
            text: probeHintText(probe),
            detail: pending.fallbackNote
              ? `${pending.fallbackNote} · 识别中…`
              : `${pending.presetName} · 识别中…`,
          });
        })
        .catch(() => {
          /* 探测失败就保留原文案，识别结果稍后自然揭晓 */
        });
    },
    { label: "FloatingBall/probe" },
  );

  return { deferProbe };
}
