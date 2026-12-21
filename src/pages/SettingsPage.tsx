/**
 * 设置窗口（label = "settings"）。
 *
 * 布局（结构见 settings.css 文件头）：
 * - 标题行：「设置」，兼作窗口的标题栏（按住拖动，做法同重命名页）；
 * - 主题行：滑动标签（亮 / 暗 / 跟随系统）+「开机自启动」开关；
 * - 两个手风琴：腾讯云 OCR、大模型 —— 凭据只从环境变量读，这里只显示「设了没有」；
 * - 预设选择：左列 [+] [图钉]、中间卡片堆叠、右列 [导入] [导出]，两列上下对齐舞台；
 * - 识别内容 / 关键词：当前预设的标签编辑；
 * - 关于区：滚动内容的最后，图标 + 软件名 + 版本 + GitHub 入口（components/settings/AboutSection）；
 * - 左下 ✕ 放弃并关闭，右下 ✓ 保存并关闭。
 *
 * 保存语义：页面里改的都是草稿，点 ✓ 才存盘，点 ✕ 整个丢掉。
 * 主题是例外 —— 一点就三个窗口同时变（即时预览），并且直接写入配置立即生效，
 * 不经过 ✓ 确认；其余修改（预设、分隔符等）仍然只存草稿。
 * 开机自启在 ✓ 时才写注册表；开关的初始状态读的是注册表，不是配置文件。
 *
 * 窗口是 hide / show 复用的，所以「放弃」时要把草稿重置成已保存的配置，
 * 否则下次打开还会看到上次没保存的修改。
 *
 * 预设可以导入 / 导出成 JSON 文件。导入是整套替换草稿里的预设，同样要点 ✓ 才落盘，
 * 点 ✕ 整体放弃。
 *
 * 调试入口：?preview=settings 用示例配置填充页面，不调用任何 Tauri 命令（导入导出按钮置灰）。
 *
 * 拆分：凭据行 / 卡片正面 / 标签节 / 凭据面板状态分别在
 * components/settings/ 下的 CredentialRow、PresetCardFront、TagSection、useOcrPanel。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Download,
  Monitor,
  Moon,
  Pin,
  Plus,
  Settings,
  SunMedium,
  Upload,
  X,
} from "lucide-react";

import { Switch } from "../components/ui/Switch";
import { BubbleToast } from "../components/ui/BubbleToast";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { InfoDialog } from "../components/ui/InfoDialog";
import { AboutSection } from "../components/settings/AboutSection";
import { Accordion } from "../components/settings/Accordion";
import { CircleButton } from "../components/settings/CircleButton";
import { PresetStack, type PresetCard } from "../components/settings/PresetStack";
import { SlidingTabs, type TabItem } from "../components/settings/SlidingTabs";
import { Toast, type ToastType } from "../components/ui/Toast";
import {
  configFromDraft,
  renamePreset,
  useSettingsDraft,
  type DraftPreset,
  type SettingsDraft,
} from "../components/settings/useSettingsDraft";
import { badgeClass, badgeLabel, CredentialRow, type BadgeState } from "../components/settings/CredentialRow";
import { PresetCardFront } from "../components/settings/PresetCardFront";
import { TagSection } from "../components/settings/TagSection";
import { useOcrPanel } from "../components/settings/useOcrPanel";
import {
  MAX_PRESETS,
  PREVIEW_CONFIG,
  nextPresetName,
  type AppConfig,
  type ThemeMode,
} from "../lib/config";
import {
  closeSettingsWindow,
  describeError,
  exportPresetFile,
  exportPresetFileName,
  getAutostart,
  getConfig,
  importPresetFile,
  onAlreadyRunning,
  openEnvSettings,
  saveConfig,
  setAutostart,
} from "../lib/ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { debugParam } from "../lib/debugFlags";
import { previewThemeEverywhere } from "../lib/theme";
import { useTauriListen } from "../lib/useTauriListen";
import { findInvalidChars } from "../lib/renameModel";

const THEME_TABS: TabItem<ThemeMode>[] = [
  { value: "light", label: "亮主题", icon: <SunMedium size={18} strokeWidth={2} aria-hidden /> },
  { value: "dark", label: "暗夜主题", icon: <Moon size={18} strokeWidth={2} aria-hidden /> },
  { value: "system", label: "跟随系统", icon: <Monitor size={18} strokeWidth={2} aria-hidden /> },
];

type AccordionKey = "ocr" | "cache" | "llm";

export function SettingsPage() {
  const preview = useMemo(() => debugParam("preview") === "settings", []);
  const [draft, dispatch] = useSettingsDraft();
  /** 已保存的配置：✕ 时按它还原草稿和主题 */
  const [saved, setSaved] = useState<AppConfig | null>(null);
  /** 读到设置时注册表里的自启状态：保存时只在与它不同的情况下才写注册表 */
  const [autostartLoaded, setAutostartLoaded] = useState(false);
  const [openAccordion, setOpenAccordion] = useState<AccordionKey | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  /** 等待确认的删除目标：非 null 时显示危险确认弹窗 */
  const [deleteTarget, setDeleteTarget] = useState<DraftPreset | null>(null);
  /** 是否显示清空缓存确认弹窗 */
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 非报错的提示（导入/导出结果），Toast 自动消失 */
  const [notice, setNotice] = useState<{ id: number; text: string; type: ToastType } | null>(null);
  const [saving, setSaving] = useState(false);
  /** 打开窗口时的入场动画开关 */
  const [entering, setEntering] = useState(false);
  /** 关闭窗口前的退场动画开关 */
  const [closing, setClosing] = useState(false);
  const newIdSeq = useRef(1);
  const noticeSeq = useRef(0);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const enterTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const wasHiddenRef = useRef(true);

  /** 凭据状态 + OCR/大模型测试连接 + 缓存条数（详见 useOcrPanel） */
  const {
    ocr,
    llm,
    ocrTesting,
    llmTesting,
    cacheCount,
    testConnection,
    testLlmConnection,
    clearCache,
    refresh,
  } = useOcrPanel(preview, (err) => {
    console.error("[SettingsPage] 读取设置失败", err);
    setError(`读取设置失败：${describeError(err)}`);
  });

  /** 测试连接结果弹窗（腾讯云 / 大模型共用一个） */
  const [testDialog, setTestDialog] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const runOcrTest = async () => {
    const message = await testConnection();
    setTestDialog({ title: "腾讯云 OCR 测试", message });
  };
  const runLlmTest = async () => {
    const message = await testLlmConnection();
    setTestDialog({ title: "大模型测试", message });
  };

  /** 手风琴标题徽标：开关关闭显示橙色「已关闭」，优先于凭据状态；跟随草稿，未点 ✓ 也即时变化 */
  const ocrBadge: BadgeState = !draft || draft.ocr.Enabled
    ? ocr?.configured
      ? "ok"
      : "missing"
    : "off";
  const llmBadge: BadgeState = !draft || draft.llm.Enabled
    ? llm?.configured
      ? "ok"
      : "missing"
    : "off";

  /** 统一的报错路径：console 留全量信息，页面横幅给「前缀：原因」一句话 */
  const reportError = useCallback((prefix: string, err: unknown) => {
    console.error(`[SettingsPage] ${prefix}`, err);
    setError(`${prefix}：${describeError(err)}`);
  }, []);

  /** 同一句提示连续触发时也能重新播放动画 */
  const pushNotice = (text: string, type: ToastType = "success") =>
    setNotice({ id: noticeSeq.current++, text, type });

  // 报错优先：出错时把还没消失的结果提示收掉
  useEffect(() => {
    if (error) setNotice(null);
  }, [error]);

  // 又一次启动了软件（单实例）：球被这个面板盖住时，由面板提示
  //（球在桌面上时球自己脉冲 + 提示，见 FloatingBall）
  useTauriListen<boolean>(
    onAlreadyRunning,
    (ballShown) => {
      if (ballShown) return;
      pushNotice("QuickRenameTool 已在运行", "warning");
    },
    { enabled: !preview, label: "SettingsPage" },
  );

  // 窗口被显示时播放入场动画：visibilitychange 从 hidden → visible 时触发。
  useEffect(() => {
    const triggerEnter = () => {
      if (enterTimer.current !== null) window.clearTimeout(enterTimer.current);
      setEntering(true);
      enterTimer.current = window.setTimeout(() => setEntering(false), 260);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        return;
      }
      if (document.visibilityState === "visible" && wasHiddenRef.current) {
        wasHiddenRef.current = false;
        triggerEnter();
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState === "visible" && wasHiddenRef.current) {
      wasHiddenRef.current = false;
      triggerEnter();
    }

    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      try {
        const un = await getCurrentWindow().onFocusChanged(({ payload }) => {
          if (payload && wasHiddenRef.current) {
            wasHiddenRef.current = false;
            triggerEnter();
            void refresh();
          }
        });
        if (disposed) {
          un();
          return;
        }
        unlisten = un;
      } catch (err) {
        console.error("[SettingsPage] 监听窗口焦点失败", err);
      }
    })();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      unlisten?.();
      if (enterTimer.current !== null) window.clearTimeout(enterTimer.current);
    };
  }, []);

  // 改名输入框一出现就全选旧名字：直接打字就是覆盖。
  // 不放在 onFocus 里 —— autoFocus 触发 focus 的时候受控的 value 可能还没写进去，全选会被冲掉。
  useEffect(() => {
    if (editingId) renameInputRef.current?.select();
  }, [editingId]);

  useEffect(() => {
    if (preview) {
      dispatch({ type: "load", config: PREVIEW_CONFIG });
      return;
    }

    let disposed = false;
    (async () => {
      try {
        const [config, autostart] = await Promise.all([getConfig(), getAutostart()]);
        if (disposed) return;
        setSaved(config);
        setAutostartLoaded(autostart);
        dispatch({ type: "load", config: { ...config, AutoStart: autostart } });
      } catch (err) {
        reportError("读取设置失败", err);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [preview, dispatch, reportError]);

  // 卡片堆叠只要 id 和名称
  const cards: PresetCard[] = useMemo(
    () => draft?.presets.map(({ id, Name }) => ({ id, name: Name })) ?? [],
    [draft],
  );
  // 当前预设：选中的那个；没选过或选中的已经被删了，就退回第一个
  const currentIndex = Math.max(
    0,
    draft?.presets.findIndex((p) => p.id === selectedId) ?? 0,
  );
  const selected: DraftPreset | null = draft?.presets[currentIndex] ?? null;
  const isDefault = selected !== null && selected.Name === draft?.defaultPresetName;
  const canAdd = (draft?.presets.length ?? 0) < MAX_PRESETS;
  const canDelete = (draft?.presets.length ?? 0) > 1;

  // 分隔符里的非法字符：和文件名同一套（`<>:"/\|?*` + 控制符）。
  // 这些字符进了分隔符，拼出来的文件名会被重命名时的清洗静默吃掉，段落直接粘在一起。
  const invalidSeparatorChars = draft ? findInvalidChars(draft.separator) : [];
  const separatorError =
    invalidSeparatorChars.length > 0
      ? `分隔符不能包含：${invalidSeparatorChars.join(" ")}`
      : null;

  // ---------- 主题 ----------

  const themeSaveSeq = useRef(0);

  /**
   * 切主题：三个窗口即时预览，并且**直接写入配置立即生效**——
   * 不再经过 ✓ 确认。写入基于「已保存的配置」只改 Theme，
   * 页面上还没点 ✓ 的其它草稿（预设、分隔符等）不会被带上。
   */
  const changeTheme = async (mode: ThemeMode) => {
    dispatch({ type: "theme", value: mode });
    void previewThemeEverywhere(mode);
    if (preview) return;
    const seq = ++themeSaveSeq.current;
    try {
      const base = saved ?? (await getConfig());
      const config = await saveConfig({ ...base, Theme: mode });
      // 连点两次主题：只让最后一次写入覆盖 saved，避免乱序回写
      if (seq === themeSaveSeq.current) setSaved(config);
    } catch (err) {
      reportError("保存主题失败", err);
    }
  };

  // ---------- 预设 ----------

  const startRename = (preset: DraftPreset) => {
    setEditingId(preset.id);
    setRenameValue(preset.Name);
  };

  /** 提交正在进行的改名（空名 / 重名会原样保留） */
  const finishRename = () => {
    if (!draft || !editingId) return;
    dispatch({ type: "rename-preset", id: editingId, name: renameValue });
    setEditingId(null);
  };

  const cancelRename = () => setEditingId(null);

  /** 把还没提交的改名并进草稿：点 ✓ 的那一刻输入框里可能还有字 */
  const draftToSave = (): SettingsDraft | null =>
    draft && editingId ? renamePreset(draft, editingId, renameValue) : draft;

  const addPreset = () => {
    if (!draft || !selected || !canAdd) return;
    const id = `new-${newIdSeq.current++}`;
    dispatch({ type: "add-preset", id, baseId: selected.id });
    setSelectedId(id);
    // 新预设直接进入改名状态，输入框里就是自动起的那个名字（与 reducer 里的同一个算法）
    setEditingId(id);
    setRenameValue(nextPresetName(draft.presets));
  };

  const deletePreset = (id: string) => {
    if (!draft || !canDelete) return;
    const index = draft.presets.findIndex((p) => p.id === id);
    if (index < 0) return;
    dispatch({ type: "delete-preset", id });
    cancelRename();
    // 选中挪到原来位置上的下一个；删的是最后一个就挪到新的最后一个
    setSelectedId(draft.presets[index + 1]?.id ?? draft.presets[index - 1]?.id ?? null);
  };

  /** 点删除：先弹危险确认（弹窗里默认焦点在取消上），确认了才真删 */
  const requestDeletePreset = (preset: DraftPreset) => {
    if (!draft || !canDelete) return;
    // 正在改名的话先收掉，避免改名框悬在一张即将消失的卡片上
    cancelRename();
    setDeleteTarget(preset);
  };

  /** 滚轮：循环切到下一个 / 上一个预设 */
  const cycle = (delta: 1 | -1) => {
    if (!draft || draft.presets.length === 0) return;
    finishRename();
    const total = draft.presets.length;
    setSelectedId(draft.presets[(currentIndex + delta + total) % total].id);
  };

  // ---------- 预设导入 / 导出 ----------

  /** 导入 = 整套替换草稿里的预设（✕ 还能整体放弃）。超过上限的文件取前 MAX_PRESETS 个并提示。 */
  const importPresets = async () => {
    cancelRename();
    setError(null);
    try {
      const fromFile = await importPresetFile();
      if (!fromFile) return; // 用户取消了对话框
      const presets = fromFile.slice(0, MAX_PRESETS).map((preset) => ({
        ...preset,
        id: `imported-${newIdSeq.current++}`,
      }));
      dispatch({ type: "import-presets", presets });
      setSelectedId(presets[0].id);
      pushNotice(
        fromFile.length > MAX_PRESETS
          ? `预设文件里有 ${fromFile.length} 个预设，已导入前 ${MAX_PRESETS} 个`
          : `已导入 ${presets.length} 个预设`,
      );
    } catch (err) {
      reportError("导入预设失败", err);
    }

  };

  /** 导出草稿里的全部预设（并入还没提交的改名），写法与「点 ✓ 保存」一致。 */
  const exportPresets = async () => {
    const toExport = draftToSave();
    if (!toExport) return;
    finishRename();
    setError(null);
    try {
      const saved = await exportPresetFile(
        configFromDraft(toExport).Presets,
        exportPresetFileName(),
      );
      if (saved === null) return; // 用户取消了对话框
      pushNotice(`已导出到 ${saved}`);
    } catch (err) {
      reportError("导出预设失败", err);
    }
  };

  /** 卡片正面（改名框 / 图钉 / 删除）：展示件在 PresetCardFront，改名状态仍归这里 */
  const renderFront = (card: PresetCard) => {
    const preset = draft?.presets.find((p) => p.id === card.id);
    if (!preset) return null;
    return (
      <PresetCardFront
        preset={preset}
        editing={editingId === preset.id}
        isDefault={isDefault}
        canDelete={canDelete}
        renameValue={renameValue}
        renameInputRef={renameInputRef}
        onRenameValueChange={setRenameValue}
        onStartRename={() => startRename(preset)}
        onFinishRename={finishRename}
        onCancelRename={cancelRename}
        onRequestDelete={() => requestDeletePreset(preset)}
      />
    );
  };

  // ---------- 保存 / 放弃 ----------

  /** 播放退场动画后再关闭窗口，与入场动画对称 */
  const closeWithAnimation = (): Promise<void> =>
    new Promise((resolve) => {
      if (closing) {
        resolve();
        return;
      }
      setClosing(true);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      closeTimer.current = window.setTimeout(async () => {
        wasHiddenRef.current = true;
        if (!preview) {
          try {
            await closeSettingsWindow();
          } catch (err) {
            console.error("[SettingsPage] 关闭设置窗口失败", err);
            setError(describeError(err));
          }
        }
        setClosing(false);
        resolve();
      }, 180);
    });

  const save = async () => {
    const toSave = draftToSave();
    if (!toSave || saving || closing) return;
    finishRename();
    setSaving(true);
    setError(null);
    try {
      const config = await saveConfig(configFromDraft(toSave));
      // 开机自启以注册表为准：只在和打开设置页时不一样的情况下才写
      if (config.AutoStart !== autostartLoaded) await setAutostart(config.AutoStart);
      setSaved(config);
      setAutostartLoaded(config.AutoStart);
      setNotice(null);
      if (!preview) await closeWithAnimation();
    } catch (err) {
      console.error("[SettingsPage] 保存设置失败", err);
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const cancel = async () => {
    if (closing) return;
    cancelRename();
    // 主题是即时预览的：还原成保存时的主题，其他窗口一起还原
    if (saved && draft && draft.theme !== saved.Theme) {
      await previewThemeEverywhere(saved.Theme);
    }
    // 草稿丢掉，下次打开按已保存的配置重新开始
    if (saved) dispatch({ type: "load", config: { ...saved, AutoStart: autostartLoaded } });
    setSelectedId(null);
    setError(null);
    setNotice(null);
    if (!preview) await closeWithAnimation();
  };

  /** 同时只展开一个：点的正是展开着的那个就收起，否则换成它 */
  const toggleAccordion = (key: AccordionKey) =>
    setOpenAccordion((current) => (current === key ? null : key));

  // 配置还没读到（或读失败）：窗口此时是隐藏的，留一个空壳
  if (!draft || !selected) {
    return (
      <div className={`settings-root${entering ? " is-entering" : ""}${closing ? " is-closing" : ""}`}>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={`settings-root${entering ? " is-entering" : ""}${closing ? " is-closing" : ""}`}>
      <div className="settings-scroll">
        <div className="settings-content">
          <header className="settings-head" data-tauri-drag-region="deep">
            <h1 className="settings-title">
              <Settings className="settings-title-icon" size={20} aria-hidden />
              设置
            </h1>
          </header>

          <div className="settings-row">
            <SlidingTabs
              tabs={THEME_TABS}
              value={draft.theme}
              onChange={changeTheme}
              ariaLabel="主题"
            />
            <Switch
              label="开机自启动"
              checked={draft.autoStart}
              onChange={(value) => dispatch({ type: "auto-start", value })}
            />
          </div>

          <div className="acc-stack">
            <Accordion
              title={
                <>
                  腾讯云 OCR
                  {ocr && (
                    <span className={badgeClass(ocrBadge)}>
                      {badgeLabel(ocrBadge)}
                    </span>
                  )}
                </>
              }
              open={openAccordion === "ocr"}
              onToggle={() => toggleAccordion("ocr")}
            >
              <div className="acc-body">
                <Switch
                  label="启用腾讯云识别"
                  checked={draft.ocr.Enabled}
                  onChange={(value) =>
                    dispatch({ type: "ocr", patch: { Enabled: value } })
                  }
                />
                <p className="settings-note">
                  密钥只从Windows用户环境变量读取，不会写入配置文件。PDF 只识别第一页。
                </p>
                {ocr ? (
                  <div className="cred-list">
                    {ocr.keys.map((key) => (
                      <CredentialRow
                        key={key.name}
                        env={key.name}
                        configured={key.configured}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="settings-note">读取中…</p>
                )}
                 <button
                  type="button"
                  className="pill-btn"
                  onClick={() => {
                    openEnvSettings().catch((err) => {
                      reportError("打开用户环境变量设置失败", err);
                    });
                  }}
                >
                  打开用户环境变量设置
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  disabled={ocrTesting}
                  onClick={() => void runOcrTest()}
                >
                  {ocrTesting ? "测试中…" : "测试连接"}
                </button>
              </div>
            </Accordion>

            <Accordion
              title={
                <>
                  大模型
                  {llm && (
                    <span className={badgeClass(llmBadge)}>
                      {badgeLabel(llmBadge)}
                    </span>
                  )}
                </>
              }
              open={openAccordion === "llm"}
              onToggle={() => toggleAccordion("llm")}
            >
              <div className="acc-body">
                <Switch
                  label="启用大模型识别"
                  checked={draft.llm.Enabled}
                  onChange={(value) => dispatch({ type: "llm", patch: { Enabled: value } })}
                />
                <div className="field-row">
                  <label className="field-label" htmlFor="llm-base-url">
                    接口地址
                  </label>
                  <input
                    id="llm-base-url"
                    className="text-input"
                    type="text"
                    value={draft.llm.BaseUrl}
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                    onChange={(e) =>
                      dispatch({ type: "llm", patch: { BaseUrl: e.target.value } })
                    }
                  />
                </div>
                <div className="field-row">
                  <label className="field-label" htmlFor="llm-model">
                    模型名称
                  </label>
                  <input
                    id="llm-model"
                    className="text-input"
                    type="text"
                    value={draft.llm.ModelName}
                    placeholder="例如 deepseek-flash"
                    spellCheck={false}
                    onChange={(e) =>
                      dispatch({ type: "llm", patch: { ModelName: e.target.value } })
                    }
                  />
                </div>
                {llm && <CredentialRow env="LLM_API_KEY" configured={llm.configured} />}
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => {
                    openEnvSettings().catch((err) => {
                      reportError("打开用户环境变量设置失败", err);
                    });
                  }}
                >
                  打开用户环境变量设置
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  disabled={llmTesting}
                  onClick={() => void runLlmTest()}
                >
                  {llmTesting ? "测试中…" : "测试连接"}
                </button>
                <p className="settings-note">
                  PDF 只识别第 1 页，速度慢。
                </p>
                <p className="settings-note">
                  都开启时腾讯云优先，接口需为 OpenAI 兼容协议，模型需支持视觉识别。
                </p>
                <p className="settings-note">
                  密钥优先从Windows用户环境变量读取，不会写入配置文件。
                </p>
              </div>
            </Accordion>

            <Accordion
              title={
                <>
                  OCR缓存
                  <span className="cred-badge is-count">
                    {cacheCount === null ? "…" : `${cacheCount} 条`}
                  </span>
                </>
              }
              open={openAccordion === "cache"}
              onToggle={() => toggleAccordion("cache")}
            >
              <div className="acc-body">
                <p className="settings-note">
                  同一批文件的识别结果按文件与预设缓存在本地，命中后不再调用腾讯云；清空后所有文件都会重新识别。
                </p>
                <button
                  type="button"
                  className="pill-btn"
                  disabled={cacheCount === 0}
                  onClick={() => setConfirmClearCache(true)}
                >
                  清空缓存
                </button>
              </div>
            </Accordion>
          </div>

          <section className="settings-section">
            <h2 className="settings-label">预设选择</h2>
            <div className="settings-row preset-row">
              {/* 左列：新增 / 设默认，上下对齐卡片堆叠舞台的顶边和底边 */}
              <div className="preset-side">
                <CircleButton
                  aria-label="新增预设"
                  title={canAdd ? "新增预设" : `预设最多 ${MAX_PRESETS} 个`}
                  disabled={!canAdd}
                  onClick={addPreset}
                >
                  <Plus size={20} strokeWidth={2.25} aria-hidden />
                </CircleButton>

                <CircleButton
                  className={isDefault ? "is-on" : undefined}
                  aria-label="设为默认预设"
                  aria-pressed={isDefault}
                  title={isDefault ? "当前预设就是默认预设" : "设为默认预设"}
                  onClick={() => dispatch({ type: "set-default", id: selected.id })}
                >
                  <Pin size={17} strokeWidth={2.25} aria-hidden />
                </CircleButton>
              </div>

              <PresetStack
                presets={cards}
                selectedId={selected.id}
                defaultName={draft?.defaultPresetName}
                onSelect={(id) => {
                  finishRename();
                  setSelectedId(id);
                }}
                onCycle={cycle}
                renderFront={renderFront}
                wheelCycle={false} // 滚轮切换预设在这里不启用，避免和滚动条冲突
              />

              {/* 右列：导入 / 导出，与左列一样上下对齐舞台 */}
              <div className="preset-side">
                <CircleButton
                  aria-label="导入预设"
                  title={preview ? "预览模式不支持文件读写" : "导入预设"}
                  disabled={preview}
                  onClick={() => void importPresets()}
                >
                  <Download size={20} strokeWidth={2.25} aria-hidden />
                </CircleButton>

                <CircleButton
                  aria-label="导出预设"
                  title={preview ? "预览模式不支持文件读写" : "导出预设"}
                  disabled={preview}
                  onClick={() => void exportPresets()}
                >
                  <Upload size={20} strokeWidth={2.25} aria-hidden />
                </CircleButton>
              </div>
            </div>
          </section>

          <TagSection
            title="识别内容"
            chipsLabel="识别内容标签"
            placeholder="输入识别内容标签，回车添加"
            addLabel="添加识别内容标签"
            items={selected.ItemNames}
            onAdd={(text) =>
              dispatch({
                type: "preset-list",
                id: selected.id,
                list: "items",
                values: [...selected.ItemNames, text],
              })
            }
            onChange={(values) =>
              dispatch({ type: "preset-list", id: selected.id, list: "items", values })
            }
          />

          <TagSection
            title="关键词"
            placeholder="输入关键词，回车添加"
            addLabel="添加关键词"
            items={selected.Keywords}
            headerExtra={
              <>
                <Switch
                  label="放在前面"
                  checked={selected.KeywordsFirst}
                  onChange={(value) =>
                    dispatch({ type: "preset-flag", id: selected.id, flag: "first", value })
                  }
                />
                <Switch
                  label="所有文件共用"
                  checked={selected.KeywordsShared}
                  onChange={(value) =>
                    dispatch({ type: "preset-flag", id: selected.id, flag: "shared", value })
                  }
                />
              </>
            }
            onAdd={(text) =>
              dispatch({
                type: "preset-list",
                id: selected.id,
                list: "keywords",
                values: [...selected.Keywords, text],
              })
            }
            // 同一个关键词加两遍没有意义
            canAdd={(text) => !selected.Keywords.includes(text)}
            onChange={(values) =>
              dispatch({ type: "preset-list", id: selected.id, list: "keywords", values })
            }
          />

          <section className="settings-section">
            <h2 className="settings-label">分隔符</h2>
            <div className="settings-separator-wrap">
              <input
                className="text-input settings-separator"
                type="text"
                value={draft?.separator ?? ""}
                placeholder="-（默认）"
                aria-label="字段分隔符"
                aria-invalid={separatorError ? true : undefined}
                spellCheck={false}
                maxLength={8}
                disabled={!draft}
                onChange={(e) => dispatch({ type: "separator", value: e.target.value })}
              />
              {separatorError && <BubbleToast>{separatorError}</BubbleToast>}
            </div>
            <p className="settings-note">拼接文件名时各字段之间的连接符，留空用「-」。</p>
          </section>

          <AboutSection />
        </div>
      </div>

      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {!error && notice && (
        <Toast
          key={notice.id}
          type={notice.type}
          message={notice.text}
          onDone={() => setNotice(null)}
        />
      )}

      {testDialog && (
        <InfoDialog title={testDialog.title} onClose={() => setTestDialog(null)}>
          {testDialog.message}
        </InfoDialog>
      )}

      {confirmClearCache && (
        <ConfirmDialog
          title="清空缓存"
          variant="danger"
          confirmLabel="清空"
          onCancel={() => setConfirmClearCache(false)}
          onConfirm={() => {
            setConfirmClearCache(false);
            void (async () => {
              try {
                const n = await clearCache();
                pushNotice(`已清空 ${n} 条缓存`);
              } catch (err) {
                reportError("清空缓存失败", err);
              }
            })();
          }}
        >
          确定要清空全部缓存吗？
          <br />
          清空后所有文件都会重新识别。
        </ConfirmDialog>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="删除预设"
          variant="danger"
          confirmLabel="删除"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            const id = deleteTarget.id;
            setDeleteTarget(null);
            deletePreset(id);
          }}
        >
          确定要删除预设「{deleteTarget.Name}」吗？
          <br />
          它的识别内容与关键词会一并移除。
        </ConfirmDialog>
      )}

      <div className="settings-foot">
        <CircleButton
          variant="danger"
          aria-label="放弃修改"
          title="放弃修改"
          disabled={saving}
          onClick={() => void cancel()}
        >
          <X size={20} strokeWidth={2.25} aria-hidden />
        </CircleButton>
        <CircleButton
          variant="confirm"
          aria-label="保存"
          title={
            separatorError
              ? "分隔符含非法字符，修正后才能保存"
              : "保存"
          }
          disabled={saving || separatorError !== null}
          onClick={() => void save()}
        >
          <Check size={20} strokeWidth={2.5} aria-hidden />
        </CircleButton>
      </div>
    </div>
  );
}
