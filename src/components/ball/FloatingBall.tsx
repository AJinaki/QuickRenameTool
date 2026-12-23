/**
 * 悬浮球容器：状态机、球拖动、右键菜单、拖入文件后的落点反馈。
 *
 * 拆分：拖动 → useBallDrag；右键菜单 → BallContextMenu；
 * HTML5 拖入的缓存探测 → useDropCacheProbe；?debug=1 诊断面板 → debugHud。
 *
 * 交互约定（2026-12 收敛）：
 * - **左键单击球无任何反应**，左键按住拖动仍然有效。
 * - 展开**只由拖入文件触发**（enter 展开；leave / drop 收起）。
 * - **识别在球上做**：拖到预设上 → 收起 → 等 OCR（收起动画结束后还没识别完才显示
 *   「识别中」）→ 带着「预设 + 路径 + 结果」打开重命名窗口；重命名页只接收结果
 *   （见 startRecognize）。
 * - 右键弹出「设置 / 退出」自绘菜单。
 *
 * 与 WPF 旧版的三处关键差异（都是旧版翻车的地方）：
 * 1. 右键菜单用 React 自绘，不用系统原生菜单 —— WS_EX_NOACTIVATE 窗口上
 *    原生菜单会被系统立刻取消，这正是旧版"右键没反应"的根因。
 * 2. 拖动不走 startDragging()，自己算屏幕坐标 + setPosition —— 避免
 *    NOACTIVATE 窗口下窗口拖拽行为不可靠。
 * 3. 穿透由 Rust 侧 WM_NCHITTEST / SetWindowRgn 负责，前端只上报展开态。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { defaultPreset, type Preset } from "../../lib/config";
import { debugParam } from "../../lib/debugFlags";
import {
  COLLAPSE_ANIM_MS,
  IDLE_MS,
  LEAVE_COLLAPSE_MS,
  MAX_NODES,
  OVERFLOW_ID,
  baseName,
  buildNodes,
  filterAccepted,
  hitTestNodes,
} from "../../lib/dropGeometry";
import {
  appExit,
  ocrCacheHits,
  ocrRecognizeBatch,
  onAlreadyRunning,
  openRenameWindow,
  openSettingsWindow,
  setBallOpen,
  type OcrBatchResult,
} from "../../lib/ipc";
import { useTauriListen } from "../../lib/useTauriListen";
import { GooeyPresetMenu } from "./GooeyPresetMenu";
import { useFileDrop, type DroppedFiles } from "./useFileDrop";
import { useBallDrag } from "./useBallDrag";
import { BallContextMenu } from "./BallContextMenu";
import {
  HINT_VISIBLE_MS,
  probeHintText,
  useDropCacheProbe,
  type HintUpdate,
} from "./useDropCacheProbe";
import { DebugHud, DropDebug } from "./debugHud";
import { useAppConfig } from "../useAppConfig";

/**
 * 等路径旁路回传的上限。HTML5 通道下 drop 那一刻只有文件名，真实路径要等 Rust
 * 从 ICoreWebView2File::Path() 读出来再广播（通常几百毫秒内）。超过这么久还没等到，
 * 就按「这次拖入没有可用的磁盘路径」处理：窗口照常打开，球不会一直转。
 */
const PATHS_WAIT_MS = 2000;

/** 二次启动的脉冲时长：CSS 里 900ms × 2 下 */
const PULSE_MS = 1800;

/**
 * 拖放流程的阶段。
 *
 * 之前只有一个 `open` 布尔，无法表达「选完模板要进加载态」这件事，
 * 所以这次扩成显式状态机。
 */
export type DropPhase =
  | { kind: "idle" }
  | { kind: "choosing" }
  | {
      kind: "loading";
      names: string[];
      /** 真实磁盘路径；HTML5 通道下为空 */
      realPaths: string[];
      /** 文件内容；HTML5 通道下是拖进来的 File，Tauri 通道下为空 */
      blobs: File[];
      /** 这次要用的预设名（就是节点的 fullName） */
      presetName: string;
    }
  | { kind: "window" };

type Hint = {
  text: string;
  detail?: string;
  /** error = 红色（类型不符等）；默认 info 用普通配色 */
  tone?: "info" | "error";
} | null;

/** 识别一批文件后的交付物：预设 + 过滤后的路径 + OCR 结果（null = 整批识别失败） */
type Recognized = { preset: Preset; paths: string[]; ocr: OcrBatchResult | null };

/** 缓存探测失败时退回的原文案：文件名预览 → 预设名 */
function dropHintText(files: { names: string[] }, presetName: string): string {
  const preview = files.names.slice(0, 2).join("、");
  const more = files.names.length > 2 ? ` 等 ${files.names.length} 个文件` : "";
  return `${preview}${more} → ${presetName}`;
}

export function FloatingBall() {
  // 预设来自应用配置；设置页保存后会广播 config-changed，这里自动重读
  const config = useAppConfig();
  const nodes = useMemo(
    () =>
      buildNodes(
        config.Presets.map((p) => ({ id: p.Name, name: p.Name })),
        MAX_NODES,
        defaultPreset(config).Name,
      ),
    [config],
  );

  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(-1);
  const [dropActive, setDropActive] = useState(false);
  const [hint, setHint] = useState<Hint>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [phase, setPhase] = useState<DropPhase>(() =>
    // 调试入口：?phase=loading 直接进加载态，便于单独检查 BotAvatar 的外观，
    // 不用真的拖一个文件进来。
    debugParam("phase") === "loading"
      ? { kind: "loading", names: ["preview.png"], realPaths: [], blobs: [], presetName: "" }
      : { kind: "idle" },
  );
  /** ?debug=1 时的诊断事件流，只在开发期用 */
  const [dbgEvents, setDbgEvents] = useState<{ type: string; detail: string }[]>([]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const loading = phase.kind === "loading";

  const openRef = useRef(open);
  openRef.current = open;

  const hoverRef = useRef(-1);
  hoverRef.current = hover;

  const idleTimer = useRef<number | null>(null);
  // 空闲收起的「活动心跳」：指针在窗口内移动就算活跃，避免停在节点上被收走
  const lastActivityAt = useRef(0);
  const [activity, setActivity] = useState(0);
  const leaveTimer = useRef<number | null>(null);
  const hintTimer = useRef<number | null>(null);
  /** 当前提示条是否是「识别中」的常驻提示（只有它允许缓存探测更新） */
  const recognizeHintActiveRef = useRef(false);
  /** 每次拖入 / 普通提示递增：缓存探测异步返回时用它确认自己还属于当前提示 */
  const hintSessionRef = useRef(0);
  /** 识别计时 interval：常驻提示的「识别中，已耗时 N 秒」每秒刷新 */
  const recognizeClockRef = useRef<{ timer: number; startedAt: number } | null>(null);
  const [recognizeElapsed, setRecognizeElapsed] = useState<number | null>(null);
  const collapseSyncTimer = useRef<number | null>(null);
  /** 正在等路径旁路回传的那次拖入；null = 没有在等的（见 waitDroppedPaths） */
  const droppedPathsRef = useRef<{
    /** 这次拖入的文件名（小写、已排序），用来核对回传的路径确实是这批文件 */
    expected: string[];
    resolve: (paths: string[]) => void;
    timer: number;
  } | null>(null);
  /** 当前这次识别的序号：识别期间又拖了一批时，旧的那次作废 */
  const recognizeSeq = useRef(0);

  // ---------- 展开 / 收起 ----------

  const clearTimer = (t: React.RefObject<number | null>) => {
    if (t.current !== null) {
      window.clearTimeout(t.current);
      t.current = null;
    }
  };

  /** 停掉识别计时行（清 interval + 收起「识别中，已耗时」行） */
  const stopRecognizeClock = useCallback(() => {
    const clock = recognizeClockRef.current;
    if (clock) {
      window.clearInterval(clock.timer);
      recognizeClockRef.current = null;
    }
    setRecognizeElapsed(null);
  }, []);

  /** 提示条：显示 + 定时消失（默认 2.2s）。detail / tone 可省；同一句连触也能重播 */
  const showHint = useCallback(
    (
      text: string,
      detail?: string,
      tone?: NonNullable<Hint>["tone"],
      ms = HINT_VISIBLE_MS,
    ) => {
      // 普通提示出现时，识别提示（含计时）作废，避免旧的探测结果 / 完成回调再改它
      recognizeHintActiveRef.current = false;
      hintSessionRef.current += 1;
      stopRecognizeClock();
      setHint({
        text,
        ...(detail !== undefined ? { detail } : {}),
        ...(tone !== undefined ? { tone } : {}),
      });
      clearTimer(hintTimer);
      hintTimer.current = window.setTimeout(() => setHint(null), ms);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stopRecognizeClock],
  );

  /**
   * 识别中的常驻提示：不设定时消失，等识别完成由 finishRecognitionHint 关闭；
   * 返回本次会话 token，缓存探测结果只有 token 对得上才允许更新提示内容。
   */
  const startRecognizingHint = useCallback(
    (text: string, detail?: string) => {
      recognizeHintActiveRef.current = true;
      const token = ++hintSessionRef.current;
      clearTimer(hintTimer);
      setHint({ text, ...(detail !== undefined ? { detail } : {}) });
      const prev = recognizeClockRef.current;
      if (prev) window.clearInterval(prev.timer);
      const startedAt = Date.now();
      setRecognizeElapsed(0);
      const timer = window.setInterval(() => {
        setRecognizeElapsed(Math.floor((Date.now() - startedAt) / 1000));
      }, 1000);
      recognizeClockRef.current = { timer, startedAt };
      return token;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** 缓存探测返回后更新识别提示的文案（会话已过期 / 已被普通提示替换则忽略） */
  const updateRecognitionHint = useCallback((next: HintUpdate, token: number) => {
    if (!recognizeHintActiveRef.current || token !== hintSessionRef.current) return;
    setHint((prev) => (prev ? { ...prev, ...next } : prev));
  }, []);

  /** 识别完成（成功 / 失败 / 打开结果窗）：关掉计时与常驻提示 */
  const finishRecognitionHint = useCallback(
    (token: number) => {
      if (token !== hintSessionRef.current) return;
      recognizeHintActiveRef.current = false;
      stopRecognizeClock();
      clearTimer(hintTimer);
      setHint(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stopRecognizeClock],
  );

  /** 拖动全套（按下 / 移动 / 松手 + 全局兜底）；onInteract 在交互开始时收掉右键菜单 */
  const { dragging, onBallPointerDown, onBallPointerMove, onBallPointerUp } = useBallDrag(
    () => setMenu(null),
  );

  const collapse = useCallback(() => {
    clearTimer(idleTimer);
    setHover(-1);
    setDropActive(false);
    setOpen(false);
    // 收起动画期间保持整窗可命中，动画结束再缩回，避免动画被裁掉或点击漏到桌面
    clearTimer(collapseSyncTimer);
    collapseSyncTimer.current = window.setTimeout(() => {
      if (!openRef.current) void setBallOpen(false);
    }, COLLAPSE_ANIM_MS);
  }, []);

  const expand = useCallback(() => {
    clearTimer(leaveTimer);
    if (openRef.current) return;
    setOpen(true);
    void setBallOpen(true);
  }, []);

  // 展开后 8s 无操作自动收起；指针停在节点上或有鼠标活动时不收
  useEffect(() => {
    if (!open || dropActive) return;
    if (loading) return; // 识别中不做空闲收起
    if (hover >= 0) return;
    clearTimer(idleTimer);
    idleTimer.current = window.setTimeout(collapse, IDLE_MS);
    return () => clearTimer(idleTimer);
  }, [open, dropActive, hover, activity, collapse, loading]);

  // 卸载时清理
  useEffect(() => {
    return () => {
      clearTimer(idleTimer);
      clearTimer(leaveTimer);
      clearTimer(hintTimer);
      clearTimer(collapseSyncTimer);
      clearTimer(pulseTimer);
      const clock = recognizeClockRef.current;
      if (clock) window.clearInterval(clock.timer);
    };
  }, []);

  // ---------- 拖入文件 ----------

  /** 结束当前这一次「等路径」：清定时器、摘掉接收器、给出结果 */
  const settlePaths = useCallback((paths: string[]) => {
    const waiter = droppedPathsRef.current;
    droppedPathsRef.current = null;
    if (!waiter) return;
    window.clearTimeout(waiter.timer);
    waiter.resolve(paths);
  }, []);

  /**
   * 等这次拖入的真实路径：拿得到就直接给（Tauri OLE 通道），否则挂一个接收器等旁路
   * 回传，超时按「没拿到路径」处理。又拖了一批新的，上一次还在等的直接作废。
   */
  const waitDroppedPaths = useCallback(
    (files: DroppedFiles): Promise<string[]> => {
      if (files.realPaths.length > 0) return Promise.resolve(files.realPaths);
      settlePaths([]);
      return new Promise((resolve) => {
        droppedPathsRef.current = {
          expected: files.names.map((n) => n.toLowerCase()).sort(),
          resolve,
          timer: window.setTimeout(() => settlePaths([]), PATHS_WAIT_MS),
        };
      });
    },
    [settlePaths],
  );

  /**
   * 路径旁路回传（见 useFileDrop 的通道 C）。回传是全局广播，不带「属于哪一次拖入」
   * 的标记，所以按文件名核对：基名集合和这次拖入对不上就不认，继续等 ——
   * 重命名会改磁盘文件，宁可等到超时，也不能拿别的文件去重命名。
   */
  const onDroppedPaths = useCallback(
    (paths: string[]) => {
      const waiter = droppedPathsRef.current;
      if (!waiter) return;
      const got = filterAccepted(paths)
        .map((p) => baseName(p).toLowerCase())
        .sort();
      if (got.length !== waiter.expected.length || got.some((n, i) => n !== waiter.expected[i])) {
        return;
      }
      settlePaths(paths);
    },
    [settlePaths],
  );

  /**
   * 发起 OCR：等路径 → 按支持的类型过滤 → 批量识别。
   * 返回 null 表示这次识别已经作废（期间又拖了一批）。整批失败不抛：ocr 给 null，
   * 重命名页按「无识别内容」处理，照样可以手改名。
   */
  const recognize = useCallback(
    async (seq: number, files: DroppedFiles, preset: Preset): Promise<Recognized | null> => {
      let paths: string[] = [];
      let ocr: OcrBatchResult | null = null;
      try {
        paths = filterAccepted(await waitDroppedPaths(files));
        if (seq !== recognizeSeq.current) return null;
        if (paths.length > 0) {
          ocr = await ocrRecognizeBatch(paths, preset.ItemNames, preset.Name);
        }
      } catch (err) {
        console.error("[FloatingBall] OCR 识别失败", err);
        ocr = null;
      }
      if (seq !== recognizeSeq.current) return null;
      return { preset, paths, ocr };
    },
    [waitDroppedPaths],
  );

  /**
   * 识别这次拖入的文件，识别完打开重命名窗口（把预设名、路径、结果一起带过去）。
   *
   * 两件事并行：识别立刻开始，藏在收起动画里跑；收起动画结束还没识别完才进加载态
   * （小机器人「识别中」）。两边都完成才开窗 —— 缓存命中时窗口在收起动画一结束就
   * 打开，不会闪一下加载态。
   *
   * 识别期间又拖了一批：序号对不上，这一次的结果直接作废，不开窗。
   */
  const startRecognize = useCallback(
    (files: DroppedFiles, preset: Preset, hintToken: number) => {
      const seq = ++recognizeSeq.current;
      const recognized = recognize(seq, files, preset);
      clearTimer(collapseSyncTimer);
      collapseSyncTimer.current = window.setTimeout(() => {
        if (seq !== recognizeSeq.current) return;
        setPhase({
          kind: "loading",
          names: files.names,
          realPaths: [],
          blobs: files.blobs,
          presetName: preset.Name,
        });
        void recognized.then((result) => {
          if (!result || seq !== recognizeSeq.current) return;
          // 识别完成：常驻提示（含「已耗时」行）这时才关
          finishRecognitionHint(hintToken);
          setPhase({ kind: "window" });
          void openRenameWindow(preset.Name, result.paths, result.ocr);
        });
      }, COLLAPSE_ANIM_MS);
    },
    [recognize, finishRecognitionHint],
  );

  useFileDrop({
    nodes,
    onPaths: onDroppedPaths,
    onEvent: (e) => {
      if (debugParam("debug") !== "1") return;
      setDbgEvents((prev) => [...prev.slice(-7), e]);
    },
    onEnter: (_files: DroppedFiles) => {
      clearTimer(leaveTimer);
      setDropActive(true);
      setPhase({ kind: "choosing" });
      expand();
    },
    onOver: (index) => {
      setHover(index);
    },
    onDrop: (files, index) => {
      if (files.names.length === 0) return;

      const node = index >= 0 ? nodes[index] : undefined;
      // 落在节点上就用该预设；没落在节点上（松手在空白处）退回默认预设，
      // 避免用户拖了半天却什么都不发生。
      const chosen =
        node && !node.overflow
          ? config.Presets.find((p) => p.Name === node.id)
          : undefined;
      const preset = chosen ?? defaultPreset(config);
      const presetName = preset.Name;
      // 没对准预设球（松手在空白处 / 溢出节点）时明说用了默认预设，
      // 避免「为什么 0 命中」的困惑（缓存按文件+预设分开，预设变了就不算命中）
      const fallbackNote = chosen ? undefined : `使用默认预设「${presetName}」`;
      const contextDetail = fallbackNote ?? presetName;

      // 提示条：识别期间常驻（不自动消失），识别完成才关；第三行「识别中，已耗时」每秒刷新。
      // 拿得到真实路径就直接探缓存，告诉用户「几条是老结果」。
      // 球窗口关着 dragDropEnabled，实际走的是 HTML5 + WebView2 路径旁路 ——
      // drop 这一瞬间 realPaths 是空的，先显示原文案，等旁路路径回来（几百毫秒内，
      // 见 useDropCacheProbe 的旁路监听）再探测并更新成缓存命中数（token 对齐本次提示）。
      const hintToken = startRecognizingHint(dropHintText(files, presetName), contextDetail);
      if (files.realPaths.length > 0) {
        void ocrCacheHits(filterAccepted(files.realPaths), presetName, preset.ItemNames)
          .then((probe) =>
            updateRecognitionHint(
              { text: probeHintText(probe), detail: contextDetail },
              hintToken,
            ),
          )
          .catch(() => {
            /* 探测失败就保留原文案 */
          });
      } else {
        deferProbe(presetName, preset.ItemNames, fallbackNote, hintToken);
      }

      // 识别在拖入这一刻就开始（路径一回来就发请求），藏在收起动画里跑；
      // 收起动画跑完才进加载态（否则会被收起动画盖住），识别完才开窗（见 startRecognize）
      setHover(-1);
      setDropActive(false);
      collapse();
      startRecognize(files, preset, hintToken);
    },
    onRejected: () => {
      // 类型不符：不展开子球，只在球上方给红色提示（对齐 WPF 的红色 Toast）
      showHint("仅支持 PDF / PNG / JPG 文件", undefined, "error");
    },
    onLeave: () => {
      setDropActive(false);
      setHover(-1);
      // 已经在识别/开窗阶段时，leave 不应把状态打回去
      if (phaseRef.current.kind === "loading" || phaseRef.current.kind === "window") {
        return;
      }
      clearTimer(leaveTimer);
      leaveTimer.current = window.setTimeout(() => {
        collapse();
        setPhase({ kind: "idle" });
      }, LEAVE_COLLAPSE_MS);
    },
  });

  // HTML5 拖入时的缓存探测：等路径旁路把真实路径送回来再探（细节见 useDropCacheProbe）
  const { deferProbe } = useDropCacheProbe(updateRecognitionHint);

  // ---------- 又一次启动（单实例，见 commands/window.rs 的 on_second_instance）----------

  const [pulsing, setPulsing] = useState(false);
  const pulseTimer = useRef<number | null>(null);

  useTauriListen<boolean>(
    onAlreadyRunning,
    (ballShown) => {
      // 球被面板盖住时不提示：设置页会收到同一个事件自己提示
      if (!ballShown) return;
      showHint("QuickRenameTool 已在运行", undefined, undefined, 2000);
      // 先复位再在下一帧打开，连着两次启动也能从头重放（同收起下沉动画的做法）
      setPulsing(false);
      requestAnimationFrame(() => setPulsing(true));
      clearTimer(pulseTimer);
      pulseTimer.current = window.setTimeout(() => setPulsing(false), PULSE_MS);
    },
    { label: "FloatingBall/already-running" },
  );

  // ---------- 交互 ----------

  const onPick = useCallback(
    (index: number) => {
      const node = nodes[index];
      if (!node) return;
      if (node.overflow) {
        showHint("更多预设", "正式版会打开设置页", undefined, 1600);
        collapse();
        return;
      }
      showHint(`已选择预设：${node.fullName}`, "Spike：仅记录选择", undefined, 1600);
      collapse();
    },
    [nodes, collapse, showHint],
  );

  const onBallContextMenu = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: rect.left + rect.width / 2 + 8, y: rect.top + rect.height / 2 - 8 });
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  return (
    <div
      className="ball-root"
      data-pulsing={pulsing ? "true" : "false"}
      onPointerMove={(e) => {
        // 悬停用几何命中判定，不依赖元素级 enter/leave ——
        // 与拖放命中同一套逻辑，行为一致且不受 pointer capture 影响
        const idx = openRef.current
          ? hitTestNodes(nodes, e.clientX, e.clientY)
          : -1;
        if (idx !== hoverRef.current) {
          hoverRef.current = idx;
          setHover(idx);
        }

        const now = performance.now();
        if (now - lastActivityAt.current < 250) return;
        lastActivityAt.current = now;
        setActivity((n) => n + 1);
      }}
      onPointerLeave={() => {
        if (hoverRef.current !== -1) {
          hoverRef.current = -1;
          setHover(-1);
        }
      }}
    >
      <GooeyPresetMenu
        nodes={nodes}
        open={open}
        hover={hover}
        dragging={dragging}
        dropping={dropActive}
        loading={loading}
        onPick={onPick}
        onHover={setHover}
        onBallPointerDown={onBallPointerDown}
        onBallPointerMove={onBallPointerMove}
        onBallPointerUp={onBallPointerUp}
        onBallContextMenu={onBallContextMenu}
      />

      {hint && (
        <div className="drop-hint" data-tone={hint.tone ?? "info"}>
          <div>
            <b>{hint.text}</b>
          </div>
          {hint.detail && <div style={{ opacity: 0.7 }}>{hint.detail}</div>}
          {recognizeElapsed !== null && (
            <div style={{ opacity: 0.7 }}>识别中，已耗时 {recognizeElapsed} 秒</div>
          )}
        </div>
      )}

      <BallContextMenu
        menu={menu}
        open={open}
        onClose={closeMenu}
        onSettings={() => {
          // 不 await：窗口马上就要被藏起来了，等 Promise 没有意义
          void openSettingsWindow();
        }}
        onExit={() => {
          // 不 await：窗口马上就被销毁了，等 Promise 没有意义
          void appExit();
        }}
      />

      <DebugHud
        state={{
          open,
          hover,
          dragging,
          dropActive,
          overflowNode: nodes.some((n) => n.id === OVERFLOW_ID),
        }}
      />

      {/* 拖放诊断（?debug=1）：这个 NOACTIVATE 窗口里 DevTools 不好开，
          所以把事件直接画在屏幕上。 */}
      <DropDebug events={dbgEvents} phase={phase.kind} />
    </div>
  );
}
