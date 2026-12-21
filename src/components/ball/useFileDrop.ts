/**
 * 拖放接入（双通道）。
 *
 * 背景（实测结论）：
 * - Tauri 的 `onDragDropEvent` 走 wry 注册的 OLE drop target，**能拿到真实磁盘路径**，
 *   这是 OCR 和重命名都需要的。但它在窗口子层级上注册，行为受窗口样式影响较大。
 * - HTML5 的 `dragover` / `drop` 走 WebView2 自己的默认处理，**只能拿到 File.name**，
 *   没有完整路径。但作为兜底很可靠。
 *
 * 所以两条都监听：
 * - Tauri 事件带 `paths`（真实路径），标记 `hasRealPath`
 * - HTML5 事件只带文件名，仅在 Tauri 完全没响应时兜底
 *
 * `dragDropEnabled: true` 时 Windows 上两者互斥（OLE 会吃掉 HTML5 事件），
 * 所以正常情况下只会走其中一条。
 *
 * 两个必须注意的点：
 * 1. HTML5 的 `dragover` **必须 preventDefault()**，否则浏览器不派发 `drop`。
 * 2. HTML5 的 `DataTransfer.files` 在 `dragover` 期间为空（安全限制），只有 `drop` 时有值。
 *
 * HTML5 通道拿不到的磁盘路径另走一条旁路：`drop` 时把 File 对象经
 * `postMessageWithAdditionalObjects` 交给 Rust 读 `ICoreWebView2File::Path()`，
 * 结果由 Rust 广播事件回传（见 `BYPASS_MESSAGE_TYPE`），再经 `onPaths` 交给悬浮球 ——
 * 它要等路径回来才能发起识别。
 */

import { useEffect, useRef } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";

import { onDroppedFilePaths, type DroppedFilePathsPayload } from "../../lib/ipc";
import {
  baseName,
  filterAccepted,
  hitTestNodes,
  toCssPoint,
  type PresetNode,
} from "../../lib/dropGeometry";
import { useTauriListen } from "../../lib/useTauriListen";

/**
 * 路径旁路消息的 type —— 必须与 Rust 侧 `file_drop.rs` 的 `MESSAGE_TYPE` 一致。
 * HTML5 的 File 没有磁盘路径；把这个消息 + File 对象交给 Rust，
 * 由 Rust 读 `ICoreWebView2File::Path()`。
 */
const BYPASS_MESSAGE_TYPE = "qrt:file-drop-path";

/**
 * 把拖入的 File 对象原样旁路给 Rust（见 `src-tauri/src/platform/windows/file_drop.rs`）。
 *
 * 只对 `dataTransfer.files` 调用：页面内 `new File()` 出来的对象没有路径。
 * 非 WebView2 环境（浏览器直接开）没有 `chrome.webview`，静默跳过。
 */
function postFilesForPaths(files: File[]): void {
  if (files.length === 0) return;
  try {
    window.chrome?.webview?.postMessageWithAdditionalObjects(
      JSON.stringify({ type: BYPASS_MESSAGE_TYPE }), // 必须是字符串
      files,
    );
  } catch (err) {
    // 旁路失败不能影响拖放本身。实测（运行时 158）：非磁盘文件会让
    // postMessageWithAdditionalObjects 直接抛 TypeError —— 这时只是拿不到路径，
    // 后面的展开 / 收起 / 预设选择照常进行，所以只 warn 不 error。
    console.warn("[useFileDrop] 路径旁路未发送（文件不在磁盘上？）", err);
  }
}

/** 一次拖放携带的文件。`realPaths` 为空时说明只有文件名可用（HTML5 通道）。 */
export type DroppedFiles = {
  /** 用于展示的文件名（总是有） */
  names: string[];
  /**
   * 真实磁盘路径（只有 Tauri OLE 通道才有；HTML5 下为空 —— HTML5 通道的真实路径
   * 走异步旁路，见 `postFilesForPaths`，不进这里）
   */
  realPaths: string[];
  /**
   * 文件内容（HTML5 通道）。OCR 走 base64 上传，本来就不需要磁盘路径，
   * 所以这里直接把字节读出来，避免因为拿不到路径而卡住整条链路。
   * 大文件先只读前 8MB —— 首页 OCR 用不到更多。
   */
  blobs: File[];
};

export type FileDropHandlers = {
  nodes: PresetNode[];
  onEnter: (files: DroppedFiles) => void;
  onOver: (index: number) => void;
  onDrop: (files: DroppedFiles, index: number) => void;
  onLeave: () => void;
  /**
   * 拖进来的是不支持的类型（整批都不可用，比如全是 .txt）。
   * 只在拿得到文件名 / 路径判断时触发：通道 A 的 enter/drop 和 HTML5 的 drop；
   * HTML5 的 enter 拿不到文件列表，不判（防误报）。调用方负责提示，且不应展开子球。
   */
  onRejected?: () => void;
  /**
   * 路径旁路回传的真实路径（通道 C）。HTML5 通道下 drop 那一刻拿不到路径，
   * 悬浮球靠它等路径回来再发起识别。
   */
  onPaths?: (paths: string[]) => void;
  /** 诊断用（?debug=1） */
  onEvent?: (e: { type: string; detail: string }) => void;
};

/** HTML5 的 File 列表 → 文件名数组 */
function html5Names(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  return Array.from(dt.files).map((f) => f.name);
}

/** HTML5 的 File 列表 → File 对象数组 */
function html5Files(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  return Array.from(dt.files);
}

/** 按文件名过滤（保持与 File 对象的对应关系） */
function acceptedFiles(files: File[]): File[] {
  return files.filter((f) => filterAccepted([f.name]).length > 0);
}

export function useFileDrop(handlers: FileDropHandlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  // ---------- 通道 A：Tauri 的 OLE 事件（有真实路径）----------
  useTauriListen<DragDropEvent>(
    (cb) => getCurrentWebview().onDragDropEvent((event) => cb(event.payload)),
    (payload) => {
      const h = ref.current;
      const dpr = window.devicePixelRatio || 1;

      if (payload.type === "leave") {
        h.onEvent?.({ type: "leave", detail: "tauri" });
        h.onLeave();
        return;
      }

      const { x, y } = toCssPoint(payload.position, dpr);

      if (payload.type === "enter") {
        const paths = payload.paths;
        const accepted = filterAccepted(paths);
        h.onEvent?.({
          type: "enter",
          detail: `tauri css=(${x.toFixed(1)},${y.toFixed(1)}) n=${paths.length} accepted=${accepted.length}`,
        });
        if (accepted.length === 0) {
          // 整批都是不支持的类型：不展开子球，只提示（走 HTML5 时 drop 还会再报一次）
          if (paths.length > 0) h.onRejected?.();
          return;
        }
        h.onEnter({ names: accepted.map(baseName), realPaths: accepted, blobs: [] });
        return;
      }

      if (payload.type === "over") {
        const idx = hitTestNodes(h.nodes, x, y);
        h.onEvent?.({
          type: "over",
          detail: `tauri css=(${x.toFixed(1)},${y.toFixed(1)}) hit=${idx}`,
        });
        h.onOver(idx);
        return;
      }

      if (payload.type === "drop") {
        const paths = payload.paths;
        const accepted = filterAccepted(paths);
        const idx = hitTestNodes(h.nodes, x, y);
        h.onEvent?.({
          type: "drop",
          detail: `tauri n=${paths.length} accepted=${accepted.length} hit=${idx}`,
        });
        if (accepted.length === 0) {
          if (paths.length > 0) h.onRejected?.();
          h.onLeave();
          return;
        }
        h.onDrop(
          { names: accepted.map(baseName), realPaths: accepted, blobs: [] },
          idx,
        );
      }
    },
    { label: "useFileDrop/tauri" },
  );

  // ---------- 通道 B：HTML5 兜底（只有文件名）----------
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      const h = ref.current;
      e.preventDefault();
      if (!e.dataTransfer) return;

      // dragenter 时 files 可能为空（安全限制），用 types 判断是否带文件
      const hasFiles = Array.from(e.dataTransfer.types).includes("Files");
      const names = html5Names(e.dataTransfer);
      const accepted = filterAccepted(names);
      h.onEvent?.({
        type: "enter",
        detail: `html5 hasFiles=${hasFiles} n=${names.length} accepted=${accepted.length}`,
      });
      // files 为空但确实是文件拖拽时，先只触发展开；真正的文件在 drop 时才拿得到
      if (hasFiles || accepted.length > 0) {
        h.onEnter({ names: accepted, realPaths: [], blobs: [] });
      }
    };

    const onDragOver = (e: DragEvent) => {
      const h = ref.current;
      // 必须阻止默认，否则不派发 drop
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";

      // clientX/clientY 已是 CSS 像素
      const idx = hitTestNodes(h.nodes, e.clientX, e.clientY);
      h.onEvent?.({
        type: "over",
        detail: `html5 client=(${e.clientX},${e.clientY}) hit=${idx}`,
      });
      h.onOver(idx);
    };

    const onDrop = (e: DragEvent) => {
      const h = ref.current;
      e.preventDefault();

      // ---- 路径旁路（开始）----
      // 把原始 File 对象交给 Rust 去读真实磁盘路径。必须同步发、且在下面任何
      // 业务逻辑之前：File 对象只在本次事件内有效。不 await，与展开/收起互不阻塞。
      // 路径是异步回来的，不进这里的 DroppedFiles，由 `onPaths` 回传给悬浮球
      //（等它回来才发起识别）。
      postFilesForPaths(html5Files(e.dataTransfer));
      // ---- 路径旁路（结束）----

      const files = acceptedFiles(html5Files(e.dataTransfer));
      const names = files.map((f) => f.name);
      const idx = hitTestNodes(h.nodes, e.clientX, e.clientY);
      h.onEvent?.({
        type: "drop",
        detail: `html5 n=${names.length} hit=${idx} [${names.slice(0, 3).join(", ")}]`,
      });

      if (files.length === 0) {
        // drop 时 DataTransfer.files 已经拿得到文件名了：有文件但全被过滤 = 类型不符
        if (html5Files(e.dataTransfer).length > 0) h.onRejected?.();
        h.onLeave();
        return;
      }
      // HTML5 下没有磁盘路径，但 File 对象本身就是可读的内容源
      h.onDrop({ names, realPaths: [], blobs: files }, idx);
    };

    const onDragLeave = (e: DragEvent) => {
      const h = ref.current;
      const rt = e.relatedTarget as Node | null;
      if (rt && document.documentElement.contains(rt)) return;
      h.onEvent?.({ type: "leave", detail: "html5" });
      h.onLeave();
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragleave", onDragLeave);

    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragleave", onDragLeave);
    };
  }, []);

  // ---------- 通道 C：路径旁路的回传（只有路径）----------
  // 真实路径的消费者是悬浮球：drop 那一刻它手里只有文件名，等这里回来才发起识别。
  // 顺带把结果打到 ?debug=1 的诊断面板上，方便确认旁路是否生效。
  useTauriListen<DroppedFilePathsPayload>(
    onDroppedFilePaths,
    ({ paths }) => {
      ref.current.onPaths?.(paths);
      ref.current.onEvent?.({
        type: "paths",
        detail: `rust n=${paths.length} [${paths[0] ?? ""}]`,
      });
    },
    { label: "useFileDrop/paths" },
  );
}
