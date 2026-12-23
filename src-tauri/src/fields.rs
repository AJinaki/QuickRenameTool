//! OCR 字段匹配与展示整理。
//!
//! 腾讯云 / 大模型返回的是文档里的原始字段名（如 `商品名称`、`出库日期`、
//! `生产企业`），预设里维护的字段通常只是一组稳定叫法（如 `产品名称`、`日期`、
//! `注册人名称`）。这里把原始字段匹配回预设字段：
//! - 精确匹配 > 别名精确匹配 > 受控包含匹配；
//! - `名称` / `日期` / `编号` / `金额` 等通用短词不参与包含匹配，避免误吞；
//! - 一个预设字段匹配到多条同分结果时全部保留（支持多行、多值）；
//! - 预设里没有的原始字段保留在末尾，空值和占位值统一隐藏；
//! - 输出始终按预设字段顺序排列（分组顺序，不代表拼名顺序）。

use std::collections::HashSet;

use crate::ocr::OcrField;

/// 预设字段名 → 常见同义写法（按优先级从高到低排列）。
/// 用户自定义的新字段没有内置别名，仍会走精确匹配与受控包含匹配。
const ALIASES: &[(&str, &[&str])] = &[
    ("标题", &["单据标题", "文件标题", "报告标题", "表单标题"]),
    (
        "合同编号",
        &["合同号", "协议编号", "协议号", "合同编码"],
    ),
    (
        "日期",
        &[
            "出库日期",
            "开票日期",
            "单据日期",
            "报告日期",
            "制单日期",
            "发货日期",
            "签订日期",
            "出库时间",
            "开票时间",
            "业务日期",
        ],
    ),
    (
        "金额",
        &[
            "合计金额",
            "总金额",
            "总计金额",
            "价税合计",
            "金额合计",
            "总价",
            "总额",
            "小写金额",
            "大写金额",
        ],
    ),
    (
        "产品名称",
        &[
            "商品名称",
            "品名",
            "货物名称",
            "器械名称",
            "材料名称",
            "药品名称",
            "物品名称",
        ],
    ),
    ("生产批号", &["批号", "生产批次", "批次号", "产品批号"]),
    (
        "注册证编号",
        &["注册证号", "医疗器械注册证编号", "注册证编号/注册号", "注册证"],
    ),
    ("生产日期", &["制造日期", "生产时间"]),
    ("规格", &["产品规格", "规格型号", "型号规格", "包装规格"]),
    ("型号", &["产品型号", "器械型号", "设备型号"]),
    (
        "注册人名称",
        &[
            "注册人",
            "生产企业/注册人",
            "生产企业名称",
            "生产企业",
            "生产厂家",
            "制造商",
            "制造商名称",
            "注册人/备案人名称",
            "注册人/备案人",
        ],
    ),
    ("有效期至", &["有效期", "有效期限", "失效日期", "到期日期"]),
    ("灭菌批号", &["灭菌批次"]),
    ("出库单号", &["出库单编号", "出库编号"]),
    ("数量", &["数量合计", "总数量"]),
    ("单价", &["单价（元）", "单价(元)"]),
    ("电话", &["联系电话", "手机号", "手机号码", "联系方式"]),
    ("地址", &["联系地址", "收货地址", "注册地址", "生产地址"]),
    ("备注", &["备注信息"]),
    ("制单人", &["制单", "开单人", "经办人"]),
    ("发货人", &["送货人", "配送人"]),
    ("储存条件", &["存储条件", "贮藏条件"]),
];

/// 结构化接口的占位字段名（不是文档里的真实业务字段）。
/// 腾讯云偶发把结构化抽取结果返回成 `key=制造日期`、`value=不存在`，
/// 这类字段既不能展示，也不能当作有效结果写入缓存。
const STRUCTURAL_PLACEHOLDER_NAMES: &[&str] = &["key", "value"];

/// 这些短词太泛，不能参与“包含匹配”，只接受精确匹配或别名匹配。
/// 否则预设 `日期` 会吞掉 `生产日期`，预设 `名称` 会吞掉所有 `xx名称`。
const WEAK_CONTAINS: &[&str] = &[
    "名称",
    "日期",
    "编号",
    "金额",
    "单位",
    "类型",
    "备注",
    "地址",
    "电话",
    "代码",
    "号码",
    "标题",
    "时间",
    "数量",
    "单价",
    "规格",
    "型号",
    "批号",
    "说明",
    "文本",
];

/// 归一化字段名：去空白、去括号补充、去标点、英文转小写。
///
/// 例：`单价（元）` → `单价`；`生产企业/注册人` → `生产企业注册人`。
pub(crate) fn normalize_field_name(name: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for ch in name.chars() {
        match ch {
            '(' | '（' | '[' | '【' | '{' => {
                depth += 1;
                continue;
            }
            ')' | '）' | ']' | '】' | '}' => {
                depth = depth.saturating_sub(1);
                continue;
            }
            _ => {}
        }
        if depth > 0 || ch.is_whitespace() {
            continue;
        }
        if ch.is_ascii_alphanumeric() {
            out.extend(ch.to_lowercase());
        } else if ch.is_alphanumeric() {
            out.push(ch);
        }
        // 其余标点/符号直接丢弃
    }
    out
}

/// 查预设字段的内置别名（按去除首尾空白后的预设名查）。
pub(crate) fn aliases_for(item_name: &str) -> &'static [&'static str] {
    let trimmed = item_name.trim();
    ALIASES
        .iter()
        .find(|(name, _)| *name == trimmed)
        .map(|(_, aliases)| *aliases)
        .unwrap_or(&[])
}

/// 判断字段值是不是空值/占位值（这类值不应显示为识别内容标签）。
pub(crate) fn is_placeholder_value(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return true;
    }
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    let lower = compact.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "-" | "--"
            | "—"
            | "——"
            | "/"
            | "无"
            | "暂无"
            | "不存在"
            | "未找到"
            | "未识别"
            | "未提及"
            | "未标注"
            | "未知"
            | "空"
            | "null"
            | "none"
            | "n/a"
            | "na"
    ) || lower
        .chars()
        .all(|c| matches!(c, '-' | '—' | '_' | '.' | '·' | '/' | '\\'))
}

fn can_contains(normalized: &str) -> bool {
    normalized.chars().count() >= 2 && !WEAK_CONTAINS.contains(&normalized)
}

/// 计算一个预设字段和一条原始字段名的匹配分。返回 `None` 表示不匹配。
fn score_field(preset: &str, raw_norm: &str) -> Option<i32> {
    let preset_norm = normalize_field_name(preset);
    if preset_norm.is_empty() || raw_norm.is_empty() {
        return None;
    }
    if preset_norm == raw_norm {
        return Some(1000);
    }

    let mut best: Option<i32> = None;
    let mut consider = |score: i32| {
        best = Some(best.map_or(score, |current: i32| current.max(score)));
    };

    // 别名：精确命中按列表顺序递减；包含命中再加长度奖励。
    for (i, alias) in aliases_for(preset).iter().enumerate() {
        let alias_norm = normalize_field_name(alias);
        if alias_norm.is_empty() {
            continue;
        }
        let order_penalty = i.min(80) as i32;
        if alias_norm == raw_norm {
            consider(900 - order_penalty);
            continue;
        }
        if can_contains(&alias_norm)
            && (raw_norm.contains(&alias_norm) || alias_norm.contains(raw_norm))
        {
            let len_bonus = alias_norm.chars().count().min(20) as i32;
            consider(720 + len_bonus - i.min(20) as i32);
        }
    }

    // 预设名本身的包含匹配：通用短词（日期/名称/编号/金额...）不参与。
    if can_contains(&preset_norm)
        && (raw_norm.contains(&preset_norm) || preset_norm.contains(raw_norm))
    {
        let len_bonus = preset_norm.chars().count().min(20) as i32;
        consider(680 + len_bonus);
    }

    best
}

/// 判断字段名是不是结构化接口的占位名（如 `key`、`value`，忽略大小写/空白/标点）。
pub(crate) fn is_structural_placeholder_name(name: &str) -> bool {
    let normalized = normalize_field_name(name);
    !normalized.is_empty() && STRUCTURAL_PLACEHOLDER_NAMES.contains(&normalized.as_str())
}

/// 判断一次识别返回的字段是否退化成只有结构占位字段的异常结果。
///
/// 例：`[{key: "制造日期"}, {value: "不存在"}]` 属于异常；
/// 空结果、正常字段，以及“正常字段 + 少量占位字段”都不算异常。
pub(crate) fn is_degenerate_field_result(fields: &[OcrField]) -> bool {
    let mut saw_structural = false;
    let mut saw_valid_other = false;
    for field in fields {
        if is_structural_placeholder_name(&field.name) {
            saw_structural = true;
            continue;
        }
        if !field.name.trim().is_empty() && !is_placeholder_value(&field.value) {
            saw_valid_other = true;
        }
    }
    saw_structural && !saw_valid_other
}

/// 去掉结构化占位字段，保留其他原始字段（写缓存前清洗用）。
pub(crate) fn strip_structural_placeholder_fields(fields: &[OcrField]) -> Vec<OcrField> {
    fields
        .iter()
        .filter(|field| !is_structural_placeholder_name(&field.name))
        .cloned()
        .collect()
}

fn clean_fields(fields: &[OcrField]) -> Vec<OcrField> {
    fields
        .iter()
        .filter_map(|field| {
            let name = field.name.trim();
            let value = field.value.trim();
            if name.is_empty()
                || is_placeholder_value(value)
                || is_structural_placeholder_name(name)
            {
                return None;
            }
            Some(OcrField {
                name: name.to_string(),
                value: value.to_string(),
            })
        })
        .collect()
}

/// 把引擎返回的原始字段匹配到预设字段，按预设顺序输出；未匹配字段保留在末尾。
///
/// 匹配是全局贪心的：先按得分从高到低分配，同一条原始字段只归属一个预设字段
/// （得分最高的那个），同一个预设字段匹配到多条同分原始字段时全部保留。
pub(crate) fn match_fields(item_names: &[String], raw_fields: &[OcrField]) -> Vec<OcrField> {
    let presets: Vec<&str> = item_names
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    let raw = clean_fields(raw_fields);
    if raw.is_empty() {
        return Vec::new();
    }
    if presets.is_empty() {
        return raw;
    }

    let raw_norms: Vec<String> = raw
        .iter()
        .map(|field| normalize_field_name(&field.name))
        .collect();

    // (得分, 预设下标, 原始字段下标)
    let mut candidates: Vec<(i32, usize, usize)> = Vec::new();
    for (pi, preset) in presets.iter().enumerate() {
        for (ri, raw_norm) in raw_norms.iter().enumerate() {
            if let Some(score) = score_field(preset, raw_norm) {
                candidates.push((score, pi, ri));
            }
        }
    }
    // 高分优先；同分时按预设顺序、原始字段顺序，保证输出稳定。
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));

    let mut used = vec![false; raw.len()];
    let mut best_score: Vec<Option<i32>> = vec![None; presets.len()];
    let mut assigned: Vec<Vec<usize>> = vec![Vec::new(); presets.len()];

    for (score, pi, ri) in candidates {
        if used[ri] {
            continue;
        }
        match best_score[pi] {
            None => {
                best_score[pi] = Some(score);
                used[ri] = true;
                assigned[pi].push(ri);
            }
            Some(best) if score == best => {
                used[ri] = true;
                assigned[pi].push(ri);
            }
            // 低于该预设字段的最佳匹配：不抢过来，留给其他预设或末尾的“其他字段”。
            Some(_) => {}
        }
    }

    let mut out: Vec<OcrField> = Vec::new();
    for (pi, preset) in presets.iter().enumerate() {
        let mut indices = assigned[pi].clone();
        indices.sort_unstable();
        let mut values: Vec<String> = Vec::new();
        for ri in indices {
            let value = raw[ri].value.clone();
            if !values.iter().any(|existing| existing == &value) {
                values.push(value);
            }
        }
        for value in values {
            out.push(OcrField {
                name: (*preset).to_string(),
                value,
            });
        }
    }

    // 未匹配的原始字段保留原名，按原始顺序追加在末尾。
    for (ri, field) in raw.iter().enumerate() {
        if used[ri] {
            continue;
        }
        if out
            .iter()
            .any(|existing| existing.name == field.name && existing.value == field.value)
        {
            continue;
        }
        out.push(field.clone());
    }

    out
}

/// 把已有的字段列表按预设顺序整理并过滤空值（缓存命中且没有 RawFields 时兜底用）。
pub(crate) fn sort_fields_for_display(item_names: &[String], fields: &[OcrField]) -> Vec<OcrField> {
    let mut order: Vec<(String, usize)> = Vec::new();
    for (i, name) in item_names.iter().enumerate() {
        let key = normalize_field_name(name);
        if !key.is_empty() && !order.iter().any(|(existing, _)| existing == &key) {
            order.push((key, i));
        }
    }
    let cleaned = clean_fields(fields);
    let mut indexed: Vec<(usize, usize, OcrField)> = cleaned
        .into_iter()
        .enumerate()
        .map(|(i, field)| {
            let key = normalize_field_name(&field.name);
            let rank = order
                .iter()
                .find(|(existing, _)| existing == &key)
                .map(|(_, idx)| *idx)
                .unwrap_or(usize::MAX);
            (rank, i, field)
        })
        .collect();
    indexed.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    indexed.into_iter().map(|(_, _, field)| field).collect()
}

/// 腾讯云请求用的字段名列表：预设字段名 + 内置别名，去重保序。
///
/// 配合 `ItemNamesShowMode=false`，腾讯云会同时返回默认字段和这些自定义字段；
/// 别名能引导引擎把文档里的同义字段（如 `商品名称`）也抽出来，本地再归并到预设字段。
pub(crate) fn tencent_item_names(item_names: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for name in item_names {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            continue;
        }
        let candidates = std::iter::once(trimmed.to_string())
            .chain(aliases_for(trimmed).iter().map(|s| (*s).to_string()));
        for candidate in candidates {
            let norm = normalize_field_name(&candidate);
            if norm.is_empty() || !seen.insert(norm) {
                continue;
            }
            out.push(candidate);
        }
    }
    out
}

/// 给大模型提示词用的字段说明：预设字段 + 别名提示。
pub(crate) fn prompt_field_hints(item_names: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for name in item_names {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut aliases: Vec<&str> = Vec::new();
        let canonical_norm = normalize_field_name(trimmed);
        for alias in aliases_for(trimmed) {
            let alias_norm = normalize_field_name(alias);
            if alias_norm.is_empty()
                || alias_norm == canonical_norm
                || aliases
                    .iter()
                    .any(|existing| normalize_field_name(existing) == alias_norm)
            {
                continue;
            }
            aliases.push(alias);
            if aliases.len() >= 5 {
                break;
            }
        }
        if aliases.is_empty() {
            parts.push(trimmed.to_string());
        } else {
            parts.push(format!("{trimmed}（文档中也可能是：{}）", aliases.join("、")));
        }
    }
    if parts.is_empty() {
        "（本次没有指定预设字段）".to_string()
    } else {
        parts.join("；")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(name: &str, value: &str) -> OcrField {
        OcrField {
            name: name.to_string(),
            value: value.to_string(),
        }
    }

    fn names(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn normalize_removes_brackets_punctuation_and_case() {
        assert_eq!(normalize_field_name("单价（元）"), "单价");
        assert_eq!(normalize_field_name(" 生产企业 / 注册人 "), "生产企业注册人");
        assert_eq!(normalize_field_name("Invoice NO."), "invoiceno");
        assert_eq!(normalize_field_name("金额（大写）"), "金额");
    }

    #[test]
    fn placeholder_values_are_detected() {
        for value in ["", " ", "不存在", "无", "暂无", "—", "--", "N/A", "null", "未找到"] {
            assert!(is_placeholder_value(value), "应视为占位值: {value:?}");
        }
        for value in ["2026-12-20", "3060.00元", "一次性使用无菌注射器带针", "常温"] {
            assert!(!is_placeholder_value(value), "不应视为占位值: {value:?}");
        }
    }

    #[test]
    fn alias_matching_and_preset_order() {
        let item_names = names(&[
            "标题",
            "日期",
            "金额",
            "产品名称",
            "规格",
            "注册人名称",
        ]);
        let raw = vec![
            field("商品名称", "一次性使用无菌注射器带针"),
            field("产品规格", "5ml 0.6×25TWLB"),
            field("出库日期", "2026-12-20"),
            field("生产日期", "2026-11-11"),
            field("总计金额", "3060.00元"),
            field("单价", "0.1700"),
            field("标题", "随货同行单"),
            field("注册人名称", "江西宝舜医疗科技有限公司"),
            field("生产企业", "上海宝舜医疗器械有限公司"),
        ];
        let out = match_fields(&item_names, &raw);
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("标题", "随货同行单"),
                ("日期", "2026-12-20"),
                ("金额", "3060.00元"),
                ("产品名称", "一次性使用无菌注射器带针"),
                ("规格", "5ml 0.6×25TWLB"),
                ("注册人名称", "江西宝舜医疗科技有限公司"),
                // 其他字段按原始顺序放末尾；低优先级的同类别名也保留为其他字段
                ("生产日期", "2026-11-11"),
                ("单价", "0.1700"),
                ("生产企业", "上海宝舜医疗器械有限公司"),
            ]
        );
    }

    #[test]
    fn weak_short_names_do_not_contain_match() {
        let out = match_fields(
            &names(&["日期", "名称", "编号"]),
            &[
                field("生产日期", "2026-11-11"),
                field("购买单位名称", "菏译弘启医疗科技有限公司"),
                field("注册证编号", "国械注准20153140896"),
            ],
        );
        // 日期/名称/编号都是通用短词，不能靠包含关系乱吞字段
        assert!(out.iter().all(|f| f.name != "日期"));
        assert!(out.iter().all(|f| f.name != "名称"));
        assert!(out.iter().all(|f| f.name != "编号"));
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn specific_preset_wins_over_generic_date() {
        let out = match_fields(
            &names(&["日期", "生产日期"]),
            &[
                field("生产日期", "2026-11-11"),
                field("出库日期", "2026-12-20"),
            ],
        );
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![("日期", "2026-12-20"), ("生产日期", "2026-11-11")]
        );
    }

    #[test]
    fn multiple_values_for_one_preset_are_kept_and_deduped() {
        let out = match_fields(
            &names(&["注册人名称", "产品名称"]),
            &[
                field("注册人名称", "A公司"),
                field("生产企业", "B公司"),
                field("注册人名称", "A公司"),
                field("商品名称", "一次性使用无菌注射器带针"),
            ],
        );
        // 只有精确匹配（1000）的 A 被归入注册人名称；B 走更低的别名分、留作其他字段；
        // 重复的 A 被去重；商品名称通过别名归入产品名称。
        let regs: Vec<&str> = out
            .iter()
            .filter(|f| f.name == "注册人名称")
            .map(|f| f.value.as_str())
            .collect();
        assert_eq!(regs, vec!["A公司"]);
        let products: Vec<&str> = out
            .iter()
            .filter(|f| f.name == "产品名称")
            .map(|f| f.value.as_str())
            .collect();
        assert_eq!(products, vec!["一次性使用无菌注射器带针"]);
        assert!(out.iter().any(|f| f.name == "生产企业" && f.value == "B公司"));
    }

    #[test]
    fn placeholders_are_hidden_and_extras_keep_original_order() {
        let out = match_fields(
            &names(&["标题"]),
            &[
                field("商品编号", "20000258"),
                field("合同编号", "不存在"),
                field("标题", "随货同行单"),
                field("备注", "已售出货物若无质量问题，概不退换"),
                field("型号", "—"),
                field("名称", "无"),
            ],
        );
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("标题", "随货同行单"),
                ("商品编号", "20000258"),
                ("备注", "已售出货物若无质量问题，概不退换"),
            ]
        );
    }

    #[test]
    fn user_defined_field_supports_exact_and_contains() {
        let out = match_fields(
            &names(&["统一社会信用代码"]),
            &[
                field("统一社会信用代码", "91370000MA3XXXXXX"),
                field("购买方统一社会信用代码", "91370000MA3YYYYYY"),
            ],
        );
        // 精确匹配优先，包含关系更低分，保留为其他字段
        assert_eq!(out[0].name, "统一社会信用代码");
        assert_eq!(out[0].value, "91370000MA3XXXXXX");
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn tencent_item_names_expands_aliases_without_duplicates() {
        let expanded = tencent_item_names(&names(&["产品名称", "日期", "自定义字段"]));
        assert_eq!(expanded[0], "产品名称");
        assert!(expanded.contains(&"商品名称".to_string()));
        assert!(expanded.contains(&"品名".to_string()));
        assert!(expanded.contains(&"出库日期".to_string()));
        assert!(expanded.contains(&"自定义字段".to_string()));
        assert!(expanded.contains(&"日期".to_string()));
        // 归一化后不能重复
        let mut norms: Vec<String> = expanded.iter().map(|s| normalize_field_name(s)).collect();
        let total = norms.len();
        norms.sort();
        norms.dedup();
        assert_eq!(norms.len(), total);
    }

    #[test]
    fn sort_fields_for_display_orders_and_filters_cache_fields() {
        let out = sort_fields_for_display(
            &names(&["标题", "日期", "金额"]),
            &[
                field("金额", "3060.00元"),
                field("产品名称", "不存在"),
                field("其他字段", "保留"),
                field("标题", "随货同行单"),
                field("日期", "2026-12-20"),
            ],
        );
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("标题", "随货同行单"),
                ("日期", "2026-12-20"),
                ("金额", "3060.00元"),
                ("其他字段", "保留"),
            ]
        );
    }

    #[test]
    fn sample_delivery_note_keeps_all_values_and_picks_right_date() {
        // 对应真实「随货同行单」识别结果：出库日期、商品名称、产品规格、多家注册人等
        let item_names = names(&[
            "标题",
            "合同编号",
            "日期",
            "金额",
            "产品名称",
            "商品名称",
            "名称",
            "生产批号",
            "注册证编号",
            "生产日期",
            "规格",
            "型号",
            "注册人名称",
        ]);
        let raw = vec![
            field("标题", "河南宝舜商贸有限公司随货同行单"),
            field("出库日期", "2026-12-20"),
            field("单据号", "XS26122010001"),
            field("总计金额", "3060.00元"),
            field("大写金额", "叁仟零陆拾元整"),
            field("商品名称", "一次性使用无菌注射器带针"),
            field("产品规格", "5ml 0.6x25TWLB"),
            field("医疗器械注册证编号", "国械注准20153140896"),
            field("生产批号", "20261111"),
            field("生产日期", "2026-11-11"),
            field("生产日期", "2029-11-11"),
            field("生产企业/注册人", "江西宝舜医疗科技有限公司"),
            field("总价", "3060.00"),
            field("生产企业/注册人", "上海宝舜医疗器械有限公司"),
        ];
        let out = match_fields(&item_names, &raw);
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("标题", "河南宝舜商贸有限公司随货同行单"),
                ("日期", "2026-12-20"),
                ("金额", "3060.00元"),
                ("商品名称", "一次性使用无菌注射器带针"),
                ("生产批号", "20261111"),
                ("注册证编号", "国械注准20153140896"),
                ("生产日期", "2026-11-11"),
                ("生产日期", "2029-11-11"),
                ("规格", "5ml 0.6x25TWLB"),
                ("注册人名称", "江西宝舜医疗科技有限公司"),
                ("注册人名称", "上海宝舜医疗器械有限公司"),
                // 未匹配的原始字段按原顺序保留，不丢值；单据号不会被错当成合同编号
                ("单据号", "XS26122010001"),
                ("大写金额", "叁仟零陆拾元整"),
                ("总价", "3060.00"),
            ]
        );
    }

    #[test]
    fn prompt_field_hints_include_aliases() {
        let hints = prompt_field_hints(&names(&["产品名称", "自定义字段"]));
        assert!(hints.contains("产品名称（文档中也可能是：商品名称"));
        assert!(hints.contains("自定义字段"));
        assert_eq!(prompt_field_hints(&[]), "（本次没有指定预设字段）");
    }

    #[test]
    fn structural_placeholder_fields_are_filtered() {
        for name in ["key", "Key", " value ", "KEY"] {
            assert!(
                is_structural_placeholder_name(name),
                "{name:?} 应视为占位字段名"
            );
        }
        for name in ["单据号", "总价", "value日期", "keynote"] {
            assert!(
                !is_structural_placeholder_name(name),
                "{name:?} 不应视为占位字段名"
            );
        }

        let out = match_fields(
            &names(&["标题", "生产日期"]),
            &[
                field("key", "制造日期"),
                field("value", "不存在"),
                field("标题", "成品检验报告"),
                field("单据号", "XS26122010001"),
                field("生产日期", "20260920"),
            ],
        );
        let pairs: Vec<(&str, &str)> = out
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("标题", "成品检验报告"),
                ("生产日期", "20260920"),
                ("单据号", "XS26122010001"),
            ]
        );

        let sorted = sort_fields_for_display(
            &names(&["标题"]),
            &[
                field("value", "制造日期"),
                field("标题", "成品检验报告"),
                field("总价", "3060.00"),
            ],
        );
        let pairs: Vec<(&str, &str)> = sorted
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(pairs, vec![("标题", "成品检验报告"), ("总价", "3060.00")]);
    }

    #[test]
    fn degenerate_structural_field_results_are_detected() {
        assert!(is_degenerate_field_result(&[
            field("key", "制造日期"),
            field("value", "不存在"),
        ]));
        assert!(is_degenerate_field_result(&[field("key", "不存在")]));
        assert!(is_degenerate_field_result(&[field("Value", "制造日期")]));
        assert!(!is_degenerate_field_result(&[]));
        assert!(!is_degenerate_field_result(&[field("标题", "成品检验报告")]));
        assert!(!is_degenerate_field_result(&[
            field("key", "制造日期"),
            field("标题", "成品检验报告"),
        ]));
        assert!(!is_degenerate_field_result(&[field("合同编号", "不存在")]));
    }

    #[test]
    fn stripping_structural_placeholders_keeps_real_extras() {
        let raw = vec![
            field("key", "制造日期"),
            field("标题", "成品检验报告"),
            field("总价", "3060.00"),
            field("value", "不存在"),
        ];
        let stripped = strip_structural_placeholder_fields(&raw);
        let pairs: Vec<(&str, &str)> = stripped
            .iter()
            .map(|f| (f.name.as_str(), f.value.as_str()))
            .collect();
        assert_eq!(pairs, vec![("标题", "成品检验报告"), ("总价", "3060.00")]);
    }
}
