/**
 * 重命名窗口（label = "rename"）。
 *
 * 布局（结构见 rename.css 文件头）：
 * - 标题行：「重命名」+ 当前文件的源文件名（翻页时变化）；
 *   这一行同时是窗口的标题栏，按住可以拖动窗口（见 rename.css 的 .rename-head）
 * - 识别内容：OCR 识别到的字段，点选后参与拼接文件名
 * - 关键词：两个开关（放在前面 / 所有文件共用）+ 关键词标签
 * - 悬浮底栏：上一个 / 文件名输入框 / 下一个 / 确认；文件名为空或含非法字符时
 *   红字提示并禁用确认（对齐旧版 WPF 的 ValidateName）
 * - 结果页：点确认后 DistortionWave 从确认按钮向上掀起，展示逐文件的重命名结果
 *   （对齐旧版的结果汇总：成功数 / 失败明细 / 被移除的非法字符）；
 *   这一面不显示底栏（文件都已改名），关闭走右上角的 ×；
 *   全部成功时短暂展示后自动关窗，有失败则停留等用户看完明细
 *
 * 命名规则见 `lib/renameModel.ts`（对齐旧版 WPF 的 NamingPopupWindow）。
 *
 * 数据来源：
 * - 请求来自悬浮球：拖入后球自己做完 OCR（Rust 侧腾讯云 ExtractDocMulti），再带着
 *   「预设名 + 文件路径 + 识别结果」打开本窗口（见 `rename_request.rs`）。这一页不发起
 *   识别，所以没有加载态，打开即是有内容的状态；
 * - 识别内容标签、关键词、两个开关、分隔符都来自应用配置（`lib/config.ts`）：
 *   按悬浮球送来的预设名找，没传或找不到时退回默认预设；
 * - 单个文件识别失败、或整批识别失败，用警告 Toast 提示（该文件按无识别内容处理）。
 *
 * 调试入口：?preview=rename 用示例配置和示例文件填充页面（确认后展示示例结果，
 * 不会真的改文件名），不用真的拖文件进来就能手调结果页样式。
 * 窗口是 `decorations: false` 自绘的，所以关闭必须走自己的 command。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { PencilSparkles, RefreshCw, X } from "lucide-react";
import { DistortionWave } from "distortion-waves";

import { Chip } from "../components/rename/Chip";
import { RefreshOverlay } from "../components/rename/RefreshOverlay";
import { RenameBar } from "../components/rename/RenameBar";
import { RenameResults } from "../components/rename/RenameResults";
import { Switch } from "../components/ui/Switch";
import { useRenameSession } from "../components/rename/useRenameSession";
import { Toast } from "../components/ui/Toast";
import { useAppConfig } from "../components/useAppConfig";
import { baseName } from "../lib/dropGeometry";
import { debugParam } from "../lib/debugFlags";
import {
  PREVIEW_CONFIG,
  resolvePreset,
  toRenamePreset,
} from "../lib/config";
import {
  closeRenameWindow,
  ocrCancelRefresh,
  ocrRefreshFile,
  onRenameRequest,
  renameFile,
  takeRenameRequest,
  type RenameOutcome,
  type RenameRequest,
} from "../lib/ipc";
import {
  MOCK_PREVIEW_PATHS,
  MOCK_RENAME_RESULTS,
  mockFilesFor,
} from "../debug/rename.mock";
import {
  findInvalidChars,
  isFieldSelected,
  isKeywordSelected,
  nameFor,
  orderFieldsForDisplay,
  type RenameFile,
  type RenamePreset,
} from "../lib/renameModel";

/** 全部成功后自动关窗的等待：给结果页留一拍展示时间；有失败时不自动关 */
const AUTO_CLOSE_MS = 3500;

/** 刷新按钮的目标：由 RenamePanel 挂载时登记，按钮只管调用 */
type RefreshTarget = { start: () => void };

let refreshTaskSeq = 0;
function newRefreshTaskId(): string {
  refreshTaskSeq += 1;
  return `ocr-refresh-${Date.now()}-${refreshTaskSeq}`;
}

export function RenamePage() {
  // 调试入口：?preview=rename 用示例配置和示例文件填充页面
  const preview = useMemo(() => debugParam("preview") === "rename", []);
  const loaded = useAppConfig();
  const { request, ocrNotice, dismissNotice, showNotice } =
    useRenameRequest(preview);
  /** 离开结果页的出口：RenamePanel 挂载后登记，右上角的 × 先走它再关窗 */
  const leaveResultsRef = useRef<(() => void) | null>(null);
  /** 重新识别当前文件的入口：同样由 RenamePanel 登记 */
  const refreshRef = useRef<RefreshTarget | null>(null);

  const config = preview ? PREVIEW_CONFIG : loaded;
  // 这次用的预设：按悬浮球送来的名字找，找不到退回默认预设
  const preset = resolvePreset(config, request?.presetName ?? null);
  const renamePreset = useMemo(() => toRenamePreset(preset), [preset]);

  // 这次要处理的文件：预览模式用示例；真实模式直接用悬浮球识别好的结果
  const paths = preview ? MOCK_PREVIEW_PATHS : (request?.paths ?? []);
  const filesForPanel = useMemo(() => {
    if (preview) return mockFilesFor(MOCK_PREVIEW_PATHS, preset.ItemNames);
    if (!request) return [];
    // 整批识别失败（ocr 为 null）时仍按文件列表展示，字段为空，可以手改名。
    // 字段顺序按当前预设 ItemNames 排（设置页顺序只影响展示，不影响点击拼名顺序），
    // 空值和「不存在」等占位值在这里隐藏，不占标签位置。
    return request.ocr
      ? request.ocr.files.map((r) => ({
          path: r.path,
          fields: orderFieldsForDisplay(r.fields, preset.ItemNames),
        }))
      : request.paths.map((p) => ({ path: p, fields: [] }));
  }, [preview, preset.ItemNames, request]);

  return (
    <div className="rename-root">
      <button
        type="button"
        className="rename-refresh"
        aria-label="重新识别当前文件"
        title="重新识别当前文件"
        disabled={paths.length === 0 && !preview}
        onClick={() => refreshRef.current?.start()}
      >
        <RefreshCw size={17} strokeWidth={2.25} aria-hidden />
      </button>

      <button
        type="button"
        className="rename-close"
        aria-label="关闭"
        title="关闭"
        onClick={() => {
          // 结果页上底栏是藏着的，× 兼作它的关闭：先离开结果页（停掉自动关窗）。
          // 预览模式可能在纯浏览器里开着，那时没有 Tauri command 可调，到这里为止
          leaveResultsRef.current?.();
          if (!preview) void closeRenameWindow();
        }}
      >
        <X size={18} strokeWidth={2.25} aria-hidden />
      </button>

      {paths.length === 0 && !preview ? (
        <RenameFrame>
          <p className="rename-hint">还没有拖入文件</p>
        </RenameFrame>
      ) : (
        // key 跟着请求、预设、分隔符走：每来一次新请求、或者换了预设，就整棵重挂，
        // 上一批的选择和手改不残留
        <RenamePanel
          key={`${request?.id ?? 0}|${preset.Name}|${config.Separator}`}
          preview={preview}
          files={filesForPanel}
          preset={renamePreset}
          presetName={preset.Name}
          itemNames={preset.ItemNames}
          separator={config.Separator}
          leaveResultsRef={leaveResultsRef}
          refreshRef={refreshRef}
          onRefreshNotice={showNotice}
        />
      )}

      {ocrNotice && (
        <Toast
          key={ocrNotice.id}
          type="warning"
          message={ocrNotice.text}
          duration={3200}
          onDone={dismissNotice}
        />
      )}
    </div>
  );
}

/** 一次带序号的请求：id 每来一次 +1，用作 RenamePanel 的 key */
type IncomingRequest = RenameRequest & { id: number };

/**
 * 悬浮球交来的请求：这次用哪个预设、哪些文件、识别结果是什么。
 *
 * 识别是悬浮球做的（见 FloatingBall），这一页只接收结果，所以没有加载态。
 * 主要靠事件；挂载时补拉一次只是为了兜住监听器注册完成之前发生的请求。
 */
function useRenameRequest(preview: boolean): {
  request: IncomingRequest | null;
  /** 识别警告的 Toast（单文件给具体原因，多文件给汇总；整批失败单独一句） */
  ocrNotice: { id: number; text: string } | null;
  /** 关掉当前警告 Toast */
  dismissNotice: () => void;
  /** 显示一条警告 Toast（单文件刷新失败等场景） */
  showNotice: (text: string) => void;
} {
  const [request, setRequest] = useState<IncomingRequest | null>(null);
  const [ocrNotice, setOcrNotice] = useState<{ id: number; text: string } | null>(null);
  const seq = useRef(0);
  const noticeSeq = useRef(0);
  const dismissNotice = useCallback(() => setOcrNotice(null), []);
  const showNotice = useCallback((text: string) => {
    setOcrNotice({ id: noticeSeq.current++, text });
  }, []);

  useEffect(() => {
    if (preview) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const accept = (next: RenameRequest) => {
      setRequest({ ...next, id: seq.current++ });
      const text = ocrNoticeFor(next);
      if (text) setOcrNotice({ id: noticeSeq.current++, text });
    };

    (async () => {
      try {
        const un = await onRenameRequest(accept);
        const missed = await takeRenameRequest();
        if (disposed) {
          un();
          return;
        }
        unlisten = un;
        if (missed) accept(missed);
      } catch (err) {
        console.error("[RenamePage] 获取重命名请求失败", err);
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [preview]);

  return { request, ocrNotice, dismissNotice, showNotice };
}

/** 识别结果里要提示的那句话；没有要提示的返回 null。
 *  失败（警告）与「走了大模型」（信息）分开统计，避免多文件批次里
 *  大模型提示被失败汇总吞掉、或全成功时出现「0/N 未能识别」的误导。 */
function ocrNoticeFor(request: RenameRequest): string | null {
  const ocr = request.ocr;
  // 整批失败：文件仍按列表展示（字段为空），提示一句
  if (!ocr) return "识别失败，已按无识别内容处理";

  const failed = ocr.files.filter((r) => r.error).length;
  const llmUsed = ocr.files.filter((r) => r.engine === "llm").length;
  if (failed === 0 && llmUsed === 0) return null;

  console.warn("[RenamePage] OCR 警告", ocr.warnings);
  // 单文件失败时保留 warnings 原文（带具体原因，比 x/y 汇总更有用）
  if (ocr.files.length === 1 && failed > 0) return ocr.warnings[0];

  const parts: string[] = [];
  if (failed > 0) {
    parts.push(`${failed}/${ocr.files.length} 个文件未能识别，已按无识别内容处理`);
  }
  if (llmUsed > 0) {
    parts.push(`${llmUsed} 个文件由大模型识别`);
  }
  return parts.join("；");
}

/** 窗口脚手架：滚动容器 + 内容列 + 可拖动的标题行（children 是标题下方的内容） */
function RenameFrame({
  children,
  source,
}: {
  children: ReactNode;
  /** 标题行右侧的当前文件源文件名（翻页时变化） */
  source?: ReactNode;
}) {
  return (
    <div className="rename-scroll">
      <div className="rename-content">
        <header className="rename-head" data-tauri-drag-region="deep">
          <RenameTitle />
          {source}
        </header>
        {children}
      </div>
    </div>
  );
}

/** 标题：图标 + 「重命名」 */
function RenameTitle() {
  return (
    <h1 className="rename-title">
      <PencilSparkles className="rename-title-icon" size={20} aria-hidden />
      重命名
    </h1>
  );
}

function RenamePanel({
  preview,
  files,
  preset,
  presetName,
  itemNames,
  separator,
  leaveResultsRef,
  refreshRef,
  onRefreshNotice,
}: {
  /** ?preview=rename 调试模式：不碰磁盘，结果用示例数据 */
  preview: boolean;
  files: RenameFile[];
  /** 当前预设里与命名有关的部分（关键词 + 两个开关） */
  preset: RenamePreset;
  /** 当前预设名：强制刷新时作为缓存键的一部分 */
  presetName: string;
  /** 当前预设的识别字段：强制刷新时发给 OCR */
  itemNames: string[];
  separator: string;
  /** 把「离开结果页」登记给右上角的 ×（见 RenamePage） */
  leaveResultsRef: RefObject<(() => void) | null>;
  /** 把「重新识别当前文件」登记给右上角的刷新按钮 */
  refreshRef: RefObject<RefreshTarget | null>;
  /** 刷新失败 / 走了大模型时给一条 Toast */
  onRefreshNotice: (text: string) => void;
}) {
  const { state, dispatch } = useRenameSession(files, preset, separator);
  const file = state.files[state.index] ?? state.files[0];
  const fileIndex = state.index;

  // 当前刷新任务：非 null 时显示遮罩；taskId 用来忽略已取消 / 已卸载任务的迟到结果
  const [activeRefresh, setActiveRefresh] = useState<string | null>(null);
  const activeTaskRef = useRef<string | null>(null);
  const previewRefreshTimer = useRef<number | null>(null);

  const cancelRefresh = () => {
    const taskId = activeTaskRef.current;
    if (!taskId) return;
    activeTaskRef.current = null;
    setActiveRefresh(null);
    if (previewRefreshTimer.current !== null) {
      window.clearTimeout(previewRefreshTimer.current);
      previewRefreshTimer.current = null;
    }
    if (!preview) {
      void ocrCancelRefresh(taskId).catch((err) => {
        console.error("[RenamePage] 取消刷新任务失败", err);
      });
    }
  };

  const startRefresh = async () => {
    if (!file || activeTaskRef.current) return;
    const taskId = newRefreshTaskId();
    activeTaskRef.current = taskId;
    setActiveRefresh(taskId);

    // 预览模式没有后端：只演示遮罩和取消失效，不改示例内容
    if (preview) {
      previewRefreshTimer.current = window.setTimeout(() => {
        if (activeTaskRef.current !== taskId) return;
        activeTaskRef.current = null;
        previewRefreshTimer.current = null;
        setActiveRefresh(null);
      }, 2200);
      return;
    }

    const targetIndex = fileIndex;
    const targetPath = file.path;
    try {
      const outcome = await ocrRefreshFile(taskId, targetPath, itemNames, presetName);
      if (activeTaskRef.current !== taskId) return;
      activeTaskRef.current = null;
      setActiveRefresh(null);
      if (outcome.cancelled || !outcome.result) return;

      const result = outcome.result;
      if (result.error) {
        onRefreshNotice(`重新识别失败：${result.error}`);
        return;
      }
      dispatch({ type: "replace-fields", index: targetIndex, fields: result.fields });
      if (result.engine === "llm") {
        onRefreshNotice("当前文件由大模型识别");
      }
    } catch (err) {
      if (activeTaskRef.current !== taskId) return;
      activeTaskRef.current = null;
      setActiveRefresh(null);
      onRefreshNotice(`重新识别失败：${String(err)}`);
    }
  };

  // 按钮只读最新一次渲染的 startRefresh；这个 effect 只在面板卸载 / 换请求时清理
  const latestStartRefresh = useRef(startRefresh);
  latestStartRefresh.current = startRefresh;
  useEffect(() => {
    refreshRef.current = { start: () => void latestStartRefresh.current() };
    return () => {
      refreshRef.current = null;
      const taskId = activeTaskRef.current;
      if (taskId) {
        activeTaskRef.current = null;
        if (!preview) {
          void ocrCancelRefresh(taskId).catch((err) => {
            console.error("[RenamePage] 卸载时取消刷新任务失败", err);
          });
        }
      }
      if (previewRefreshTimer.current !== null) {
        window.clearTimeout(previewRefreshTimer.current);
        previewRefreshTimer.current = null;
      }
    };
  }, [preview, refreshRef]);

  // DistortionWave 的波浪从确认按钮上掀起来：ref 要在按钮和 wave 之间共享
  const confirmRef = useRef<HTMLButtonElement>(null);
  // 重命名结果：null = 还在编辑视图；非 null = 结果页
  const [results, setResults] = useState<RenameOutcome[] | null>(null);
  // 全部成功后的自动关窗定时器
  const closeTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );
  // 结果页上底栏是藏着的，没有自己的关闭按钮：右上角的 × 先走这里再关窗 ——
  // 停掉自动关窗的定时器（免得窗口关了它还在跑），浪收回编辑视图
  useEffect(() => {
    leaveResultsRef.current = () => {
      if (closeTimer.current !== null) {
        window.clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      setResults(null);
    };
    return () => {
      leaveResultsRef.current = null;
    };
  }, [leaveResultsRef]);

  if (!file) {
    return (
      <RenameFrame>
        <p className="rename-hint">未识别到内容</p>
      </RenameFrame>
    );
  }
  const goTo = (index: number) => dispatch({ type: "go-to", index });

  // 实时校验（对齐 WPF ValidateName）：文件名为空不提示、只禁用确认；
  // 含非法字符时用常驻气泡在输入框上方提醒（后端会静默清理，这里先拦下来让用户看得见）。
  const currentName = nameFor(state);
  const invalidChars = findInvalidChars(currentName);
  const nameEmpty = currentName.trim().length === 0;
  const errorHint =
    invalidChars.length > 0 ? `文件名不能包含：${invalidChars.join(" ")}` : null;
  const canConfirm = !nameEmpty && invalidChars.length === 0;

  const confirmRename = async () => {
    if (!canConfirm) return;

    const outcomes: RenameOutcome[] = [];
    if (preview) {
      // 预览模式不碰磁盘，用示例结果（成功/失败都有）方便手调结果页
      outcomes.push(...MOCK_RENAME_RESULTS);
    } else {
      for (let i = 0; i < state.files.length; i++) {
        outcomes.push(await renameFile(state.files[i].path, nameFor(state, i)));
      }
    }
    setResults(outcomes);
    // 全部成功：短暂展示后自动关窗；有失败时留着明细等用户看完
    if (!preview && outcomes.every((r) => r.ok)) {
      closeTimer.current = window.setTimeout(
        () => void closeRenameWindow(),
        AUTO_CLOSE_MS,
      );
    }
  };

  return (
    <>
      <DistortionWave
        className="rename-wave"
        revealed={results !== null}
      source={confirmRef}
      type="vertical"
      palette="ocean"
      revealedContent={
        results ? <RenameResults results={results} /> : null
      }
      overlay={
        // 结果页上整条底栏藏起来，只留右上角的 ×；底栏保持挂载（它是波浪的起点，见 RenameBar）
        <RenameBar
          value={nameFor(state)}
          onValueChange={(text) => dispatch({ type: "manual", text })}
          onPrev={() => goTo(state.index - 1)}
          onNext={() => goTo(state.index + 1)}
          canPrev={state.index > 0}
          canNext={state.index < state.files.length - 1}
          onConfirm={() => void confirmRename()}
          errorHint={errorHint}
          canConfirm={canConfirm}
          confirmRef={confirmRef}
          hidden={results !== null}
        />
      }
    >
      <RenameFrame
        source={
          <span className="rename-source" title={file.path}>
            {baseName(file.path)}
          </span>
        }
      >
          <section className="rename-section">
            <h2 className="rename-label">识别内容</h2>
            {file.fields.length === 0 ? (
              <p className="rename-hint">未识别到内容</p>
            ) : (
              <div className="chip-row">
                {file.fields.map((f, k) => (
                  <Chip
                    key={`${f.name}-${k}`}
                    pressed={isFieldSelected(state, k)}
                    title={`${f.name}：${f.value}`}
                    onToggle={() => dispatch({ type: "toggle-field", index: k })}
                  >
                    {f.name}：{f.value}
                  </Chip>
                ))}
              </div>
            )}
          </section>

          <section className="rename-section">
            <div className="rename-kw-row">
              <h2 className="rename-label">关键词</h2>
              <div className="rename-switches">
                <Switch
                  label="放在前面"
                  checked={state.keywordsFirst}
                  onChange={(value) => dispatch({ type: "keywords-first", value })}
                />
                <Switch
                  label="所有文件共用"
                  checked={state.keywordsShared}
                  onChange={(value) => dispatch({ type: "keywords-shared", value })}
                />
              </div>
            </div>
            {preset.keywords.length === 0 ? (
              <p className="rename-hint">预设里没有关键词</p>
            ) : (
              <div className="chip-row">
                {preset.keywords.map((k, i) => (
                  <Chip
                    key={`${k}-${i}`}
                    pressed={isKeywordSelected(state, k)}
                    onToggle={() => dispatch({ type: "toggle-keyword", keyword: k })}
                  >
                    {k}
                  </Chip>
                ))}
              </div>
            )}
          </section>
      </RenameFrame>
      </DistortionWave>

      {activeRefresh && <RefreshOverlay onCancel={cancelRefresh} />}
    </>
  );
}
