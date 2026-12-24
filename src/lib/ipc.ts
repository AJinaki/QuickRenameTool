/** IPC 类型化封装。所有 invoke 只从这里出去，便于以后换实现或加埋点。 */

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";

import type { AppConfig, Preset, ThemeMode } from "./config";

/** 把 invoke 抛出的错误转成能直接展示的文本（Tauri 的 reject 是字符串） */
export function describeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

type PassthroughMode = "hittest" | "region";

/** 等前端首帧画完再显示窗口，避免 WebView2 冷启动白闪 */
export async function showBall(): Promise<void> {
  await invoke("show_ball");
}

/**
 * 通知 Rust 侧当前是展开还是收起。
 * 收起时只有球附近参与命中，展开时整窗参与。
 */
export async function setBallOpen(open: boolean): Promise<void> {
  await invoke("set_ball_open", { open });
}

/** 把球窗口移到物理像素坐标 */
export async function moveBallTo(x: number, y: number): Promise<void> {
  await invoke("move_ball_to", { x, y });
}

/** 落盘球心逻辑坐标 */
export async function saveBallPosition(
  centerX: number,
  centerY: number,
): Promise<void> {
  await invoke("save_ball_position", { centerX, centerY });
}

/** 切换穿透实现，用于 L3 的 A1/A2 对比 */
export async function setPassthroughMode(mode: PassthroughMode): Promise<void> {
  await invoke("set_passthrough_mode", { mode });
}

export async function appExit(): Promise<void> {
  await invoke("app_exit");
}

/**
 * 打开重命名窗口，并把这次重命名的请求一起带过去：预设名（null = 默认预设）、
 * 文件路径、悬浮球已经做完的 OCR 结果。
 * Rust 侧会先把请求交给重命名页，再把悬浮球藏起来 —— 球是 alwaysOnTop，
 * 不藏会压在窗口上面。
 */
export async function openRenameWindow(
  presetName: string | null,
  paths: string[],
  ocr: OcrBatchResult | null,
): Promise<void> {
  await invoke("open_rename_window", { presetName, paths, ocr });
}

/** 关闭重命名窗口（hide，下次复用），并让悬浮球回来。 */
export async function closeRenameWindow(): Promise<void> {
  await invoke("close_rename_window");
}

/** 打开设置窗口。Rust 侧同样会把悬浮球藏起来。 */
export async function openSettingsWindow(): Promise<void> {
  await invoke("open_settings_window");
}

/** 关闭设置窗口（hide，下次复用），并让悬浮球回来。落不落盘由调用方决定。 */
export async function closeSettingsWindow(): Promise<void> {
  await invoke("close_settings_window");
}

// ---------- 应用配置（Rust 侧见 config.rs / commands/config.rs） ----------

/** 配置保存后广播的事件名 —— 必须与 Rust 侧 CONFIG_CHANGED_EVENT 一致 */
const CONFIG_CHANGED_EVENT = "qrt:config-changed";

/** 读配置。第一次运行时 Rust 会从旧版配置导入，没有旧版配置就给出厂默认。 */
export async function getConfig(): Promise<AppConfig> {
  return invoke<AppConfig>("config_get");
}

/**
 * 保存配置。返回 Rust 整理过的版本（去空白、修正默认预设名），调用方应当用它覆盖自己手里的副本。
 * 校验不过时 reject，错误信息可以直接展示给用户。
 */
export async function saveConfig(config: AppConfig): Promise<AppConfig> {
  return invoke<AppConfig>("config_save", { config });
}

/** 监听配置变更（保存成功后 Rust 会广播），返回取消监听的函数。 */
export function onConfigChanged(handler: () => void): Promise<() => void> {
  return listen(CONFIG_CHANGED_EVENT, () => handler());
}

// ---------- 预设文件导入 / 导出（Rust 侧见 commands/config.rs） ----------

/**
 * 弹出打开对话框，读入预设文件。Rust 侧已做过格式与名称校验。
 * 返回 null 表示用户取消了对话框；超过 MAX_PRESETS 的文件原样返回全部，由调用方截断。
 */
export async function importPresetFile(): Promise<Preset[] | null> {
  return invoke<Preset[] | null>("presets_import");
}

/**
 * 弹出保存对话框，把预设写成 JSON 文件（与旧版导出文件同格式）。
 * 返回 null 表示用户取消了对话框，否则是写入的文件路径。
 */
export async function exportPresetFile(
  presets: Preset[],
  suggestedName: string,
): Promise<string | null> {
  return invoke<string | null>("presets_export", { presets, suggestedName });
}

/** 导出文件默认名里的时间戳：YYYYMMDD_HHMM（本地时间，与旧版导出文件的命名一致） */
export function exportPresetFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `QuickRenameTool预设_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}.json`;
}

/** 某一组环境变量「设了没有」。只返回状态，不带变量的值。 */
export type CredentialStatus = {
  configured: boolean;
  keys: { name: string; configured: boolean }[];
};

/** 重命名单个文件的结果（对齐 WPF 结果汇总：新名 / 失败原因 / 被移除的字符） */
export type RenameOutcome = {
  oldPath: string;
  /** 成功时的新文件名（不含目录）；失败为 null */
  newName: string | null;
  ok: boolean;
  error: string | null;
  /** 失败的严重程度：warning = 保持原名的软失败（结果页橘色描边）；error = 硬失败（红色）；成功为 null */
  severity: "error" | "warning" | null;
  /** 清理时被移除的非法字符（去重） */
  removedChars: string[];
};

/**
 * 重命名单个文件：oldPath 旧路径，newName 新文件名（不含扩展名）。
 * 失败不 reject —— 看 ok / error；逐文件结果由结果页汇总展示。
 */
export async function renameFile(oldPath: string, newName: string): Promise<RenameOutcome> {
  return invoke<RenameOutcome>("rename_file", { oldPath, newName });
}

/** 腾讯云 OCR 的凭据状态（SECRET_ID / SECRET_KEY） */
export async function ocrCredentialStatus(): Promise<CredentialStatus> {
  return invoke<CredentialStatus>("ocr_credential_status");
}

/** 大模型的凭据状态（LLM_API_KEY） */
export async function llmCredentialStatus(): Promise<CredentialStatus> {
  return invoke<CredentialStatus>("llm_credential_status");
}

/** 测试腾讯云 OCR 连接，返回人类可读结果 */
export async function ocrTestConnection(): Promise<string> {
  return invoke<string>("ocr_test_connection");
}

/** 测试大模型连接（读已保存的 Llm 配置 + LLM_API_KEY 环境变量），返回人类可读结果 */
export async function llmTestConnection(): Promise<string> {
  return invoke<string>("llm_test_connection");
}

/** OCR 缓存条数 */
export async function ocrCacheCount(): Promise<number> {
  return invoke<number>("ocr_cache_count");
}

/** 清空 OCR 缓存，返回删除条数 */
export async function ocrCacheClear(): Promise<number> {
  return invoke<number>("ocr_cache_clear");
}

/** 批量识别文件，返回每文件结果 */
export type OcrFileResult = {
  path: string;
  fields: { name: string; value: string }[];
  rawText: string;
  fromCache: boolean;
  error: string | null;
  /** 识别引擎："tencent" / "llm"；缓存命中的旧条目可能为 null */
  engine: string | null;
};

export type OcrBatchResult = {
  files: OcrFileResult[];
  warnings: string[];
  cacheHits: number;
};

export async function ocrRecognizeBatch(
  paths: string[],
  itemNames: string[],
  presetName: string,
): Promise<OcrBatchResult> {
  return invoke<OcrBatchResult>("ocr_recognize_batch", {
    paths,
    itemNames,
    presetName,
  });
}

/** 单文件强制刷新结果：取消时 result 为 null */
export type OcrRefreshOutcome = {
  cancelled: boolean;
  result: OcrFileResult | null;
};

/**
 * 强制刷新单个文件的 OCR：跳过缓存读取，成功后覆盖缓存。
 * 与 ocrCancelRefresh(taskId) 并发调用可取消；取消后不会写缓存、结果按 cancelled 返回。
 */
export async function ocrRefreshFile(
  taskId: string,
  path: string,
  itemNames: string[],
  presetName: string,
): Promise<OcrRefreshOutcome> {
  return invoke<OcrRefreshOutcome>("ocr_refresh_file", {
    taskId,
    path,
    itemNames,
    presetName,
  });
}

/** 取消正在执行的单文件刷新任务（幂等；任务尚未注册时会先记下，注册时立即生效） */
export async function ocrCancelRefresh(taskId: string): Promise<boolean> {
  return invoke<boolean>("ocr_cancel_refresh", { taskId });
}

/** 缓存命中探测结果：这批文件里有几条已在缓存里 */
export type OcrCacheProbe = {
  hits: number;
  total: number;
  /** 本批文件在其他预设下已有的缓存预设名（解释「为什么 0 命中」用；探测失败为空） */
  otherPresets?: string[];
};

/**
 * 探测一批文件的 OCR 缓存命中数（悬浮球拖入后提示「已命中缓存 x/N」用）。
 * 只读不改缓存，不发起网络请求；命中条件与识别时一致（同文件 + 同预设名 + 同识别字段）。
 */
export async function ocrCacheHits(
  paths: string[],
  presetName: string,
  itemNames: string[],
): Promise<OcrCacheProbe> {
  return invoke<OcrCacheProbe>("ocr_cache_hits", { paths, presetName, itemNames });
}

/** 打开系统的「环境变量」编辑窗口 */
export async function openEnvSettings(): Promise<void> {
  await invoke("open_env_settings");
}

/**
 * 用系统默认浏览器打开外部链接（Rust 侧见 commands/config.rs 的 open_external_url，
 * 只放行 GitHub 的 https 地址）。纯浏览器预览下没有 Tauri，退化为 window.open。
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external_url", { url });
}

/** 注册表里有没有开机自启的 Run 值 */
export async function getAutostart(): Promise<boolean> {
  return invoke<boolean>("autostart_get");
}

/** 写 / 删开机自启的 Run 值 */
export async function setAutostart(enabled: boolean): Promise<void> {
  await invoke("autostart_set", { enabled });
}

// ---------- 悬浮球交给重命名页的请求（Rust 侧见 rename_request.rs） ----------

/** 广播事件名 —— 必须与 Rust 侧 RENAME_REQUEST_EVENT 一致 */
const RENAME_REQUEST_EVENT = "qrt:rename-request";

/** 悬浮球交给重命名页的一次请求：预设名 + 文件路径 + 已经做完的 OCR 结果 */
export type RenameRequest = {
  /** 这次用的预设名；null = 默认预设 */
  presetName: string | null;
  /** 这次拖入的真实路径（只含支持的类型）；为空 = 没拿到可用的磁盘路径 */
  paths: string[];
  /** OCR 结果；null = 整批识别失败（按无识别内容处理） */
  ocr: OcrBatchResult | null;
};

/**
 * 取走 Rust 侧暂存的最近一次请求（取后即清）。重命名窗口挂载时调用。
 * null 表示还没有请求过。
 */
export async function takeRenameRequest(): Promise<RenameRequest | null> {
  return invoke<RenameRequest | null>("take_rename_request");
}

/** 监听「重命名页要处理哪一次请求」 */
export function onRenameRequest(
  handler: (request: RenameRequest) => void,
): Promise<() => void> {
  return listen<RenameRequest>(RENAME_REQUEST_EVENT, (e) => handler(e.payload));
}

// ---------- 主题预览（跨窗口即时生效，未保存） ----------

/** 事件名只在前端内部使用，不经过 Rust */
const THEME_PREVIEW_EVENT = "qrt:theme-preview";

/** 把主题广播给所有窗口（含本窗口之外的悬浮球 / 重命名页） */
export async function previewTheme(mode: ThemeMode): Promise<void> {
  await emit(THEME_PREVIEW_EVENT, mode);
}

export function onThemePreview(handler: (mode: ThemeMode) => void): Promise<() => void> {
  return listen<ThemeMode>(THEME_PREVIEW_EVENT, (e) => handler(e.payload));
}

// ---------- 拖入文件路径旁路（Rust 侧见 file_drop.rs / file_paths.rs） ----------

/** 旁路回传事件名 —— 必须与 Rust 侧 file_paths.rs 的常量一致 */
const DROPPED_FILE_PATHS_EVENT = "qrt:dropped-file-paths";

// ---------- 单实例（Rust 侧见 commands/window.rs 的 on_second_instance） ----------

/** 「又一次启动了这个软件」的事件名 —— 必须与 Rust 侧 ALREADY_RUNNING_EVENT 一致 */
const ALREADY_RUNNING_EVENT = "qrt:already-running";

/**
 * 监听「软件已经开着，又被启动了一次」。
 * `ballShown` = 悬浮球此刻在桌面上：为真时球自己脉冲 + 提示；
 * 为假说明球被面板盖住了，由开着的面板提示。Rust 侧已经判断好，这里照做即可。
 */
export function onAlreadyRunning(
  handler: (ballShown: boolean) => void,
): Promise<() => void> {
  return listen<boolean>(ALREADY_RUNNING_EVENT, (e) => handler(e.payload));
}

export type DroppedFilePathsPayload = {
  /** 真实磁盘绝对路径；空数组说明这次 drop 没有可用的路径 */
  paths: string[];
};

/**
 * 监听旁路回传：Rust 从 ICoreWebView2File::Path() 读出路径后广播。
 * 消费者是悬浮球 —— HTML5 通道下它要等路径回来才能发起识别。
 */
export async function onDroppedFilePaths(
  handler: (payload: DroppedFilePathsPayload) => void,
): Promise<() => void> {
  const unlisten = await listen<DroppedFilePathsPayload>(
    DROPPED_FILE_PATHS_EVENT,
    (e) => handler(e.payload),
  );
  return unlisten;
}
