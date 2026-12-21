//! 应用数据落点。
//!
//! 两个文件，都放在 `app_data_dir()` 下，不硬编码 `%APPDATA%`，
//! macOS / Linux 自动落到各自目录：
//!
//! - `ball_state.json`：球心逻辑坐标（DIP）。拖动时高频写，单独放。
//! - `config.json`：预设、默认预设、分隔符、主题、开机自启、大模型设置。
//!
//! `config.json` 的键名是 PascalCase，与旧版 WPF 的 `config.json` / 预设导出文件一致，
//! 旧版数据可以直接读进来（首次启动的导入见 [`load_or_init`]）。
//!
//! 密钥不在这里：OCR / 大模型的密钥只从环境变量读（见 `commands/config.rs`），
//! 配置文件里只有接口地址和模型名。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

// ===== 球位置 =====

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BallState {
    pub center_x: f64,
    pub center_y: f64,
}

/// app data 目录。解析不出来（几乎不会发生）时统一报这句错。
fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|_| "无法解析 app data 目录".to_string())
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    data_dir(app).ok().map(|dir| dir.join("ball_state.json"))
}

pub fn load(app: &AppHandle) -> Option<BallState> {
    let path = state_path(app)?;
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn save(app: &AppHandle, state: &BallState) -> Result<(), String> {
    let path = data_dir(app)?.join("ball_state.json");
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

// ===== 应用配置 =====

pub const CONFIG_VERSION: u32 = 1;

/// 预设上限：悬浮球环形菜单一圈最多放 6 个节点（前端 `dropGeometry.MAX_NODES`）
pub const MAX_PRESETS: usize = 6;

/// 没有任何可用配置时的预设名，与旧版的默认预设同名
pub const DEFAULT_PRESET_NAME: &str = "默认";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct Preset {
    pub name: String,
    /// 识别内容标签（文件名由这些字段按顺序拼成）
    #[serde(default)]
    pub item_names: Vec<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    /// 关键词放在文件名最前面
    #[serde(default)]
    pub keywords_first: bool,
    /// 关键词对所有文件共用（否则每个文件单独配）
    #[serde(default = "default_true")]
    pub keywords_shared: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    Light,
    Dark,
    #[default]
    System,
}

/// 腾讯云 OCR 的开关。与 `LlmConfig` 对等：两个通道独立开关，都开时腾讯云优先。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct OcrConfig {
    /// 是否使用腾讯云识别。旧配置文件没有该字段时按开启算（serde default）
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct LlmConfig {
    pub base_url: String,
    pub model_name: String,
    /// 是否使用大模型识别（与腾讯云开关相互独立）。旧配置文件没有该字段时按开启算
    /// （serde default），所以出厂默认这里要显式给 true，与 Default::default() 区分。
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct AppConfig {
    #[serde(default = "default_version")]
    pub version: u32,
    pub presets: Vec<Preset>,
    #[serde(default)]
    pub default_preset_name: String,
    #[serde(default = "default_separator")]
    pub separator: String,
    #[serde(default)]
    pub theme: ThemeMode,
    #[serde(default)]
    pub auto_start: bool,
    /// 腾讯云 OCR 开关；旧配置没有该字段时按开启算
    #[serde(default = "default_ocr")]
    pub ocr: OcrConfig,
    #[serde(default)]
    pub llm: LlmConfig,
}

fn default_ocr() -> OcrConfig {
    OcrConfig { enabled: true }
}

fn default_true() -> bool {
    true
}

fn default_version() -> u32 {
    CONFIG_VERSION
}

fn default_separator() -> String {
    "-".to_string()
}

/// 没有任何可用配置时的默认值，内容与旧版出厂默认一致。
pub fn default_config() -> AppConfig {
    AppConfig {
        version: CONFIG_VERSION,
        presets: vec![Preset {
            name: DEFAULT_PRESET_NAME.to_string(),
            item_names: ["合同编号", "日期", "甲方", "乙方", "金额", "标题"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            keywords: ["合同", "发票", "申请", "报告", "截图"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            keywords_first: false,
            keywords_shared: true,
        }],
        default_preset_name: DEFAULT_PRESET_NAME.to_string(),
        separator: default_separator(),
        theme: ThemeMode::System,
        auto_start: false,
        ocr: OcrConfig { enabled: true },
        llm: LlmConfig {
            enabled: true,
            ..LlmConfig::default()
        },
    }
}

impl AppConfig {
    /// 整理：去掉首尾空白、丢掉空标签、修正失效的默认预设名。不改用户填的内容本身。
    pub fn normalize(&mut self) {
        for preset in &mut self.presets {
            preset.name = preset.name.trim().to_string();
            preset.item_names = clean_list(&preset.item_names);
            preset.keywords = clean_list(&preset.keywords);
        }

        self.default_preset_name = self.default_preset_name.trim().to_string();
        self.separator = self.separator.trim().to_string();
        if self.separator.is_empty() {
            self.separator = default_separator();
        }

        // 默认预设被删了 / 改了名：退回第一个
        if !self.presets.iter().any(|p| p.name == self.default_preset_name)
            && let Some(first) = self.presets.first()
        {
            self.default_preset_name = first.name.clone();
        }
    }

    /// 保存前的校验，错误信息是直接给用户看的。
    pub fn validate(&self) -> Result<(), String> {
        if self.presets.is_empty() {
            return Err("至少保留一个预设".to_string());
        }
        if self.presets.len() > MAX_PRESETS {
            return Err(format!("预设最多 {} 个", MAX_PRESETS));
        }

        validate_preset_names(&self.presets)?;

        if !self.presets.iter().any(|p| p.name == self.default_preset_name) {
            return Err("默认预设不存在".to_string());
        }
        Ok(())
    }
}

fn clean_list(items: &[String]) -> Vec<String> {
    items
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// 预设名称校验：非空、不重复。保存配置和预设文件解析共用。
fn validate_preset_names(presets: &[Preset]) -> Result<(), String> {
    let mut seen: HashSet<&str> = HashSet::new();
    for preset in presets {
        if preset.name.is_empty() {
            return Err("预设名称不能为空".to_string());
        }
        if !seen.insert(preset.name.as_str()) {
            return Err(format!("预设名称重复：{}", preset.name));
        }
    }
    Ok(())
}

/// 进程内串行化配置文件的读写。三个窗口启动时会同时来读；
/// 首次运行时「没有文件 → 生成 → 落盘」只允许跑一次，否则会一起写同一个临时文件。
static CONFIG_IO: Mutex<()> = Mutex::new(());

fn lock_io() -> MutexGuard<'static, ()> {
    CONFIG_IO
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 读配置。
///
/// - 文件在且解析得动：直接用。
/// - 文件不在，或者解析不动（被手改坏、或是别的版本留下的另一种格式）：
///   按「首次运行」处理 —— 优先从旧版配置导入，没有旧版配置就用默认配置，然后落盘。
///   解析不动的文件会被挪到一边留底，不删。
pub fn load_or_init(app: &AppHandle) -> Result<AppConfig, String> {
    let path = data_dir(app)?.join("config.json");
    let _guard = lock_io();
    load_or_init_at(&path, import_legacy_file)
}

/// [`load_or_init`] 的主体：按路径工作，旧版配置由调用方给，方便单测。
/// 三个窗口启动时会同时来读，调用方负责加锁串行化。
fn load_or_init_at(
    path: &Path,
    legacy: impl FnOnce() -> Option<AppConfig>,
) -> Result<AppConfig, String> {
    match std::fs::read(path) {
        Ok(bytes) => match serde_json::from_slice::<AppConfig>(&bytes) {
            Ok(mut config) => {
                config.normalize();
                return Ok(config);
            }
            Err(e) => set_aside_unparseable(path, &e),
        },
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(format!("读取 {} 失败：{e}", path.display()));
        }
        Err(_) => {
            // 文件不存在：正常的首次运行
        }
    }

    // 走到这里说明现在没有可用的配置文件。落盘失败不致命：内存里这份照常可用，下次保存会再试
    let config = legacy().unwrap_or_else(default_config);
    if let Err(e) = write_atomic(path, &to_bytes(&config)?) {
        eprintln!("[config] 首次生成配置失败：{e}");
    }
    Ok(config)
}

/// 校验 + 落盘。返回整理过的配置，调用方应当用返回值覆盖自己手里的副本。
pub fn save_config(app: &AppHandle, mut config: AppConfig) -> Result<AppConfig, String> {
    config.version = CONFIG_VERSION;
    config.normalize();
    config.validate()?;

    let path = data_dir(app)?.join("config.json");
    let bytes = to_bytes(&config)?;

    let _guard = lock_io();
    write_atomic(&path, &bytes)?;
    Ok(config)
}

/// 把解析不动的配置文件改名挪到一边（不删：里面可能是手改过的数据，或者是不认识这个格式的另一版程序留下的）。
///
/// 挪不动也不拦着 —— 下面的首次落盘会直接覆盖它，这种情况下至少把原因打出来。
fn set_aside_unparseable(path: &Path, reason: &serde_json::Error) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = path.with_file_name(format!("config.json.corrupt-{stamp}"));
    match std::fs::rename(path, &backup) {
        Ok(()) => eprintln!(
            "[config] {} 不是本程序能识别的配置（{reason}），已挪到 {}",
            path.display(),
            backup.display()
        ),
        Err(rename_err) => eprintln!(
            "[config] {} 不是本程序能识别的配置（{reason}），想挪到 {} 没成功（{rename_err}），保存时会被覆盖",
            path.display(),
            backup.display()
        ),
    }
}

fn to_bytes(config: &AppConfig) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(config).map_err(|e| format!("序列化配置失败：{e}"))
}

/// 先写临时文件再改名：不会留下写了一半的 `config.json`。
/// 目录不存在时顺带创建 —— 首次运行的 app data 目录可能还没建过。
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建 {} 失败：{e}", dir.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入 {} 失败：{e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("替换 {} 失败：{e}", path.display())
    })
}

// ===== 预设文件（预设导入 / 导出） =====

/// 预设文件格式与旧版 WPF 的导出文件一致：只有 Version + Presets，PascalCase。
/// 单独立结构体：导出不带默认预设名 / 主题等配置字段，导入时多余的字段由 serde 忽略。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct PresetFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub presets: Vec<Preset>,
}

/// 解析预设文件，错误信息直接给用户看。
///
/// 修剪、名称校验与配置保存共用同一套逻辑（`normalize` / `validate_preset_names`）。
/// 不校验数量：旧版导出的文件可能超过 [`MAX_PRESETS`]，解析放行，
/// 由前端取前 [`MAX_PRESETS`] 个并提示。
pub fn parse_preset_file(bytes: &[u8]) -> Result<Vec<Preset>, String> {
    let file: PresetFile =
        serde_json::from_slice(bytes).map_err(|e| format!("预设文件格式不正确：{e}"))?;
    if file.version != CONFIG_VERSION {
        return Err(format!(
            "预设文件版本不受支持（版本 {}，本程序支持版本 {CONFIG_VERSION}）",
            file.version
        ));
    }
    if file.presets.is_empty() {
        return Err("预设文件里没有预设".to_string());
    }

    // 用 normalize 修剪名称、丢掉空白标签；默认预设名对齐到第一个（只是让结构完整，不返回它）
    let mut config = AppConfig {
        presets: file.presets,
        ..default_config()
    };
    config.normalize();
    validate_preset_names(&config.presets)?;
    Ok(config.presets)
}

/// 把预设写成预设文件（与旧版导出文件同格式）。导出同样过一遍 normalize，
/// 写出来的内容与「现在点 ✓ 保存」会落盘的一致。
pub fn write_preset_file(path: &Path, presets: &[Preset]) -> Result<(), String> {
    let mut config = AppConfig {
        presets: presets.to_vec(),
        ..default_config()
    };
    config.normalize();
    let file = PresetFile {
        version: CONFIG_VERSION,
        presets: config.presets,
    };
    let json = serde_json::to_vec_pretty(&file).map_err(|e| format!("序列化预设失败：{e}"))?;
    std::fs::write(path, &json).map_err(|e| format!("写入 {} 失败：{e}", path.display()))
}

// ===== 旧版（WPF）配置导入 =====

/// 旧版配置的落点：`%APPDATA%\QuickRenameTool\config.json`。只读，不改。
fn legacy_config_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        PathBuf::from(appdata)
            .join("QuickRenameTool")
            .join("config.json"),
    )
}

/// 旧版配置里这一轮用得上的字段。球位置等其余字段不声明，serde 会直接忽略。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct LegacyConfig {
    #[serde(default)]
    presets: Vec<Preset>,
    #[serde(default)]
    default_preset_name: String,
    #[serde(default)]
    separator: String,
}

fn import_legacy_file() -> Option<AppConfig> {
    let path = legacy_config_path()?;
    let bytes = std::fs::read(path).ok()?;
    let legacy = serde_json::from_slice::<LegacyConfig>(&bytes).ok()?;
    import_legacy(legacy)
}

/// 把旧版配置转成新配置：预设只取前 [`MAX_PRESETS`] 个。
///
/// 默认预设不在取出来的这几个里时退回第一个；一个预设都没有返回 `None`（调用方用默认配置）。
/// 开机自启不导入：旧版写的是另一个 Run 值（`QuickRenameTool`），这边并没有对应项。
fn import_legacy(legacy: LegacyConfig) -> Option<AppConfig> {
    if legacy.presets.is_empty() {
        return None;
    }

    let presets: Vec<Preset> = legacy.presets.into_iter().take(MAX_PRESETS).collect();
    let default_preset_name = if presets.iter().any(|p| p.name == legacy.default_preset_name) {
        legacy.default_preset_name
    } else {
        presets[0].name.clone()
    };

    let mut config = AppConfig {
        version: CONFIG_VERSION,
        presets,
        default_preset_name,
        separator: legacy.separator,
        ..default_config()
    };
    config.normalize();
    Some(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preset(name: &str) -> Preset {
        Preset {
            name: name.to_string(),
            item_names: Vec::new(),
            keywords: Vec::new(),
            keywords_first: false,
            keywords_shared: true,
        }
    }

    #[test]
    fn default_config_is_valid() {
        let config = default_config();
        assert_eq!(config.validate(), Ok(()));
        assert_eq!(config.default_preset_name, "默认");
        let first = &config.presets[0];
        assert_eq!(first.name, "默认");
        assert_eq!(first.item_names, ["合同编号", "日期", "甲方", "乙方", "金额", "标题"]);
        assert_eq!(first.keywords, ["合同", "发票", "申请", "报告", "截图"]);
        assert!(!first.keywords_first);
        assert!(first.keywords_shared);
        assert_eq!(config.separator, "-");
        assert_eq!(config.theme, ThemeMode::System);
    }

    #[test]
    fn json_keys_match_the_legacy_pascal_case() {
        let json = serde_json::to_value(default_config()).unwrap();
        let root = json.as_object().unwrap();
        for key in [
            "Version",
            "Presets",
            "DefaultPresetName",
            "Separator",
            "Theme",
            "AutoStart",
            "Ocr",
            "Llm",
        ] {
            assert!(root.contains_key(key), "缺少键 {key}");
        }

        let preset = json["Presets"][0].as_object().unwrap();
        for key in [
            "Name",
            "ItemNames",
            "Keywords",
            "KeywordsFirst",
            "KeywordsShared",
        ] {
            assert!(preset.contains_key(key), "预设缺少键 {key}");
        }

        let llm = json["Llm"].as_object().unwrap();
        assert!(llm.contains_key("BaseUrl"));
        assert!(llm.contains_key("ModelName"));
        assert!(llm.contains_key("Enabled"));
        let ocr = json["Ocr"].as_object().unwrap();
        assert!(ocr.contains_key("Enabled"));
    }

    #[test]
    fn engine_switches_default_to_on_for_old_configs() {
        // 旧版 / 旧程序写的配置没有 Ocr / Enabled 字段：读进来按开启算，识别行为不变
        let old_json = r#"{
            "Version": 1,
            "Presets": [],
            "DefaultPresetName": "",
            "Separator": "-",
            "Theme": "system",
            "AutoStart": false,
            "Llm": { "BaseUrl": "https://example.com/v1", "ModelName": "m" }
        }"#;
        let config: AppConfig = serde_json::from_str(old_json).unwrap();
        assert!(config.ocr.enabled);
        assert!(config.llm.enabled);
    }

    #[test]
    fn theme_serializes_as_lowercase_words() {
        for (mode, word) in [
            (ThemeMode::Light, "\"light\""),
            (ThemeMode::Dark, "\"dark\""),
            (ThemeMode::System, "\"system\""),
        ] {
            assert_eq!(serde_json::to_string(&mode).unwrap(), word);
            let back: ThemeMode = serde_json::from_str(word).unwrap();
            assert_eq!(back, mode);
        }
    }

    #[test]
    fn config_round_trips_through_json() {
        let mut config = default_config();
        config.presets.push(preset("发票"));
        config.default_preset_name = "发票".to_string();
        config.separator = "_".to_string();
        config.theme = ThemeMode::Dark;
        config.auto_start = true;
        config.llm = LlmConfig {
            base_url: "https://example.com/v1".to_string(),
            model_name: "model-x".to_string(),
            enabled: true,
        };

        let json = serde_json::to_string(&config).unwrap();
        let back: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back, config);
    }

    #[test]
    fn unknown_fields_are_ignored() {
        // 以后加了新键，旧程序读到不能崩；旧版文件里的球位置等字段也是这样被略过的
        let json = r#"{
            "Version": 1,
            "Presets": [{ "Name": "默认", "ItemNames": ["标题"], "Keywords": [],
                          "KeywordsFirst": false, "KeywordsShared": true, "SomethingNew": 1 }],
            "DefaultPresetName": "默认",
            "BallLeft": 100,
            "BallTop": 200
        }"#;
        let config: AppConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.presets.len(), 1);
        assert_eq!(config.separator, "-");
        assert_eq!(config.theme, ThemeMode::System);
        assert!(!config.auto_start);
    }

    #[test]
    fn legacy_import_takes_the_first_six_presets() {
        let mut legacy = LegacyConfig::default();
        for i in 0..11 {
            legacy.presets.push(preset(&format!("预设{}", i + 1)));
        }
        // 默认是第 8 个，不在取出来的 6 个里 → 退回第一个
        legacy.default_preset_name = "预设8".to_string();
        legacy.separator = "+".to_string();

        let config = import_legacy(legacy).unwrap();
        let names: Vec<&str> = config.presets.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["预设1", "预设2", "预设3", "预设4", "预设5", "预设6"]);
        assert_eq!(config.default_preset_name, "预设1");
        assert_eq!(config.separator, "+");
        assert_eq!(config.theme, ThemeMode::System);
        assert!(!config.auto_start);
        assert_eq!(config.validate(), Ok(()));
    }

    #[test]
    fn legacy_import_keeps_default_when_it_is_in_range() {
        let mut legacy = LegacyConfig::default();
        for i in 0..8 {
            legacy.presets.push(preset(&format!("预设{}", i + 1)));
        }
        legacy.default_preset_name = "预设3".to_string();

        let config = import_legacy(legacy).unwrap();
        assert_eq!(config.presets.len(), 6);
        assert_eq!(config.default_preset_name, "预设3");
    }

    #[test]
    fn legacy_import_reads_the_real_legacy_shape() {
        // 旧版文件的样子：PascalCase + 球位置等无关字段；预设里缺的键取旧版默认值
        let json = r#"{
            "Presets": [
                { "Name": "合同", "ItemNames": ["合同编号", "日期"], "Keywords": ["合同"],
                  "KeywordsFirst": true, "KeywordsShared": false },
                { "Name": "发票", "ItemNames": ["发票号"], "Keywords": [] }
            ],
            "DefaultPresetName": "合同",
            "Separator": "-",
            "BallLeft": 100.0,
            "BallTop": 200.0,
            "BallPositionSet": true,
            "AutoStart": true,
            "AutoStartDelaySeconds": 0
        }"#;
        let legacy: LegacyConfig = serde_json::from_str(json).unwrap();
        let config = import_legacy(legacy).unwrap();

        assert_eq!(config.default_preset_name, "合同");
        assert_eq!(config.separator, "-");
        assert!(config.presets[0].keywords_first);
        assert!(!config.presets[0].keywords_shared);
        // 缺的键：KeywordsFirst 默认 false，KeywordsShared 默认 true（旧版出厂值）
        assert!(!config.presets[1].keywords_first);
        assert!(config.presets[1].keywords_shared);
        // 开机自启不导入
        assert!(!config.auto_start);
    }

    #[test]
    fn legacy_import_without_presets_is_none() {
        assert!(import_legacy(LegacyConfig::default()).is_none());
    }

    #[test]
    fn normalize_trims_and_repairs_the_default_preset() {
        let mut config = default_config();
        config.presets[0].name = "  合同  ".to_string();
        config.presets[0].item_names = vec!["  标题 ".to_string(), "   ".to_string(), String::new()];
        config.presets[0].keywords = vec![" 合同".to_string(), " ".to_string()];
        config.default_preset_name = "不存在的预设".to_string();
        config.separator = "  ".to_string();

        config.normalize();

        assert_eq!(config.presets[0].name, "合同");
        assert_eq!(config.presets[0].item_names, ["标题"]);
        assert_eq!(config.presets[0].keywords, ["合同"]);
        assert_eq!(config.default_preset_name, "合同");
        assert_eq!(config.separator, "-");
        assert_eq!(config.validate(), Ok(()));
    }

    #[test]
    fn normalize_follows_the_default_preset_through_a_rename() {
        // 默认预设名先去掉空白再找；找不到（那个预设已经改名）就退回第一个
        let mut config = default_config();
        config.presets[0].name = "合同".to_string();
        config.default_preset_name = " 默认 ".to_string();
        config.normalize();
        assert_eq!(config.default_preset_name, "合同");
    }

    #[test]
    fn validate_rejects_bad_configs() {
        let mut config = default_config();

        config.presets.clear();
        assert_eq!(config.validate(), Err("至少保留一个预设".to_string()));

        config.presets = (0..=MAX_PRESETS).map(|i| preset(&format!("p{i}"))).collect();
        assert_eq!(
            config.validate(),
            Err(format!("预设最多 {MAX_PRESETS} 个").to_string())
        );

        // validate 跑在 normalize 之后，所以这里用真正的空名（带空白的名字已经被整理掉）
        config.presets = vec![preset("a"), preset("")];
        assert_eq!(config.validate(), Err("预设名称不能为空".to_string()));

        config.presets = vec![preset("a"), preset("a"), preset("b")];
        assert_eq!(config.validate(), Err("预设名称重复：a".to_string()));

        config.presets = vec![preset("a"), preset("b")];
        config.default_preset_name = "c".to_string();
        assert_eq!(config.validate(), Err("默认预设不存在".to_string()));

        config.default_preset_name = "b".to_string();
        assert_eq!(config.validate(), Ok(()));
    }

    #[test]
    fn temp_file_sits_next_to_the_config_file() {
        let tmp = Path::new("C:/data/config.json").with_extension("json.tmp");
        assert_eq!(tmp, Path::new("C:/data/config.json.tmp"));
    }

    // ---- 首次运行：没有文件 / 文件不是本程序的格式 ----

    /// 每个用例一个独立的临时目录，用完删掉
    fn temp_config(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("qrt-config-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("config.json")
    }

    fn cleanup(path: &Path) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    fn read_config(path: &Path) -> AppConfig {
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    /// 假装有一份旧版配置：两个预设，默认是第二个
    fn legacy_with_two_presets() -> AppConfig {
        let mut config = default_config();
        config.presets = vec![preset("旧版一"), preset("旧版二")];
        config.default_preset_name = "旧版二".to_string();
        config
    }

    #[test]
    fn first_run_without_legacy_writes_the_default_config() {
        let path = temp_config("first-run");
        assert_eq!(load_or_init_at(&path, || None).unwrap(), default_config());
        // 已经落盘，而且没有把临时文件留在旁边
        assert_eq!(read_config(&path), default_config());
        assert!(!path.with_extension("json.tmp").exists());
        cleanup(&path);
    }

    #[test]
    fn first_run_imports_the_legacy_config_and_never_asks_again() {
        let path = temp_config("legacy");
        let legacy = legacy_with_two_presets();
        assert_eq!(
            load_or_init_at(&path, || Some(legacy.clone())).unwrap(),
            legacy
        );
        // 第二次读直接读文件，不再碰旧版配置
        let second = load_or_init_at(&path, || {
            panic!("配置已经落盘，不该再来要旧版配置")
        })
        .unwrap();
        assert_eq!(second, legacy);
        cleanup(&path);
    }

    #[test]
    fn a_config_in_another_format_is_set_aside_and_replaced() {
        // 这台机器上真实出现过：同一个目录里留着早期原型写的 camelCase 配置
        let path = temp_config("foreign");
        let foreign = r#"{"version":1,"presets":[{"id":"a1","name":"合同"}],"defaultPresetId":"a1"}"#;
        std::fs::write(&path, foreign).unwrap();

        let legacy = legacy_with_two_presets();
        assert_eq!(
            load_or_init_at(&path, || Some(legacy.clone())).unwrap(),
            legacy
        );

        // 旧文件原样挪到一边，新文件是导入的结果；之后每次读到的都是它
        let dir = path.parent().unwrap();
        let backups: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("config.json.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read_to_string(dir.join(&backups[0])).unwrap(), foreign);
        assert_eq!(read_config(&path), legacy);
        cleanup(&path);
    }

    #[test]
    fn a_broken_config_without_legacy_falls_back_to_default() {
        let path = temp_config("broken");
        std::fs::write(&path, "{ not json").unwrap();
        assert_eq!(load_or_init_at(&path, || None).unwrap(), default_config());
        assert_eq!(read_config(&path), default_config());
        cleanup(&path);
    }

    /// 手动诊断用（`cargo test --lib -- --ignored`）：拿本机真实存在的旧版配置跑一遍导入。
    /// 只读旧文件，不落盘。旧版没装过的机器上直接通过。
    #[test]
    #[ignore]
    fn import_the_real_legacy_file_if_present() {
        let Some(config) = import_legacy_file() else {
            println!("本机没有可用的旧版配置，跳过");
            return;
        };
        let json = serde_json::to_string_pretty(&config).unwrap();
        println!("{json}");
        assert_eq!(config.validate(), Ok(()));
        assert!(config.presets.len() <= MAX_PRESETS);
    }

    // ---- 预设文件导入 / 导出 ----

    #[test]
    fn preset_file_round_trips_like_the_attachment() {
        // 导出文件的样子：Version + Presets，PascalCase
        let json = r#"{
            "Version": 1,
            "Presets": [
                { "Name": "合同", "ItemNames": [], "Keywords": [], "KeywordsFirst": false, "KeywordsShared": true },
                { "Name": "默认", "ItemNames": ["标题"], "Keywords": ["质检报告"], "KeywordsFirst": false, "KeywordsShared": true }
            ]
        }"#;
        let presets = parse_preset_file(json.as_bytes()).unwrap();
        assert_eq!(presets.len(), 2);
        assert_eq!(presets[0].name, "合同");
        assert!(presets[0].keywords_shared);
        assert_eq!(presets[1].item_names, ["标题"]);

        // 写出再读回，内容一致
        let path = temp_config("preset-file");
        let file = path.with_file_name("presets.json");
        write_preset_file(&file, &presets).unwrap();
        let back = parse_preset_file(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(back, presets);
        cleanup(&path);
    }

    #[test]
    fn preset_file_checks_the_version() {
        let json = r#"{ "Version": 2, "Presets": [{ "Name": "合同" }] }"#;
        let err = parse_preset_file(json.as_bytes()).unwrap_err();
        assert!(err.contains("版本不受支持"), "{err}");

        // 没有 Version 字段：按当前版本算（与配置文件的读取一致）
        let json = r#"{ "Presets": [{ "Name": "合同" }] }"#;
        assert_eq!(parse_preset_file(json.as_bytes()).unwrap().len(), 1);
    }

    #[test]
    fn preset_file_rejects_no_presets_and_bad_names() {
        assert_eq!(
            parse_preset_file(br#"{"Version":1,"Presets":[]}"#).unwrap_err(),
            "预设文件里没有预设"
        );

        let dup = r#"{ "Version": 1, "Presets": [{ "Name": "合同" }, { "Name": "合同" }] }"#;
        assert_eq!(
            parse_preset_file(dup.as_bytes()).unwrap_err(),
            "预设名称重复：合同"
        );

        // 名字全是空白：normalize 修剪后按空名拦下
        let blank = r#"{ "Version": 1, "Presets": [{ "Name": "   " }] }"#;
        assert_eq!(
            parse_preset_file(blank.as_bytes()).unwrap_err(),
            "预设名称不能为空"
        );
    }

    #[test]
    fn preset_file_allows_more_than_max_presets() {
        // 旧版导出的文件可能有 11 个预设：解析放行，前端取前 MAX_PRESETS 个
        let mut json = String::from(r#"{ "Version": 1, "Presets": ["#);
        for i in 0..11 {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&format!(r#"{{ "Name": "预设{}" }}"#, i + 1));
        }
        json.push_str("] }");
        assert_eq!(parse_preset_file(json.as_bytes()).unwrap().len(), 11);
    }

    #[test]
    fn preset_file_normalizes_names_and_lists() {
        let json = r#"{ "Version": 1, "Presets": [
            { "Name": "  合同  ", "ItemNames": ["  标题 ", "  ", ""], "Keywords": [" 合同"],
              "KeywordsFirst": false, "KeywordsShared": false },
            { "Name": "发票", "ItemNames": [], "Keywords": [] }
        ]}"#;
        let presets = parse_preset_file(json.as_bytes()).unwrap();
        assert_eq!(presets[0].name, "合同");
        assert_eq!(presets[0].item_names, ["标题"]);
        assert_eq!(presets[0].keywords, ["合同"]);
        // 缺的键取出厂默认值：KeywordsFirst 默认 false，KeywordsShared 默认 true
        assert!(!presets[1].keywords_first);
        assert!(presets[1].keywords_shared);
    }

    #[test]
    fn preset_file_write_has_the_expected_shape() {
        let path = temp_config("preset-file-write");
        let file = path.with_file_name("out.json");
        write_preset_file(&file, &[preset("合同"), preset("发票")]).unwrap();

        let value: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let root = value.as_object().unwrap();
        assert!(root.contains_key("Version"));
        assert!(root.contains_key("Presets"));
        let first = root["Presets"][0].as_object().unwrap();
        for key in [
            "Name",
            "ItemNames",
            "Keywords",
            "KeywordsFirst",
            "KeywordsShared",
        ] {
            assert!(first.contains_key(key), "预设缺少键 {key}");
        }
        cleanup(&path);
    }
}
