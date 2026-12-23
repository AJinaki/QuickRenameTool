/**
 * HTML5 拖入时的 OCR 缓存探测：drop 那一刻真实路径还没到（走的是路径旁路，
 * 见 useFileDrop.ts），所以先记下这批参数，等 Rust 把路径回传（通常几百毫秒内）
 * 再探缓存命中数，把提示条更新成「已命中缓存 x/N」。
 *
 * 识别期间提示条常驻，不再按 2.2s 展示窗口截断更新；用拖入时分配的 token 对齐会话，
 * 避免上一批的探测结果返回太晚而覆盖新一批的提示。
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

/** 普通提示条（非识别中）的默认展示窗口，与 FloatingBall 的 showHint 默认时长一致 */
export const HINT_VISIBLE_MS = 2200;

export type HintUpdate = {
  text: string;
  detail?: string;
  tone?: "info" | "error";
};

type PendingProbe = {
  presetName: string;
  itemNames: string[];
  /** 落点没对准预设球、回退默认预设时带上的提示语，探测更新时保留在 detail 里 */
  fallbackNote?: string;
  /** 这次拖入的提示会话 token：探测结果回来时用它确认仍是同一批 */
  token: number;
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
  /** 用探测结果替换提示条内容；不带定时器 —— 识别完成后的关闭归 FloatingBall 管 */
  updateHint: (hint: HintUpdate, token: number) => void,
) {
  const pendingProbeRef = useRef<PendingProbe | null>(null);
  const updateHintRef = useRef(updateHint);
  updateHintRef.current = updateHint;

  /** HTML5 通道：drop 时没有真实路径，先记下这批参数 */
  const deferProbe = (
    presetName: string,
    itemNames: string[],
    fallbackNote: string | undefined,
    token: number,
  ) => {
    pendingProbeRef.current = { presetName, itemNames, fallbackNote, token };
  };

  useTauriListen<DroppedFilePathsPayload>(
    onDroppedFilePaths,
    ({ paths }) => {
      const pending = pendingProbeRef.current;
      pendingProbeRef.current = null;
      if (!pending || paths.length === 0) return;
      // 与识别同口径过滤，total 才对得上；不支持的后端也探不到，只是白白撑大分母
      void ocrCacheHits(filterAccepted(paths), pending.presetName, pending.itemNames)
        .then((probe) => {
          updateHintRef.current(
            {
              text: probeHintText(probe),
              detail: pending.fallbackNote ?? pending.presetName,
            },
            pending.token,
          );
        })
        .catch(() => {
          /* 探测失败就保留原文案，识别结果稍后自然揭晓 */
        });
    },
    { label: "FloatingBall/probe" },
  );

  return { deferProbe };
}
