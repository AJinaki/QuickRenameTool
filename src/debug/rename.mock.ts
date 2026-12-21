/**
 * 重命名页在 OCR 接进来之前用的假识别结果。
 * 预设、关键词、分隔符都来自真实配置（`lib/config.ts`），这里只剩字段值的占位。
 */

import { baseName } from "../lib/dropGeometry";
import type { RenameOutcome } from "../lib/ipc";
import type { RenameFile } from "../lib/renameModel";

/**
 * 按识别内容标签造一条示例值：叫得上名字的给像样的值，其余一律 xxx。
 * 每个文件的值不一样，翻页时看得出内容在变。
 */
function mockValueFor(name: string, path: string, index: number): string {
  // 标题先用文件名（去掉扩展名）充当
  if (name.includes("标题")) {
    return baseName(path).replace(/\.[^.]*$/, "") || "xxx";
  }
  if (name.includes("日期")) {
    const d = new Date();
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }
  if (name.includes("金额") || name.includes("价格")) {
    return `¥${(120 + index * 60).toFixed(2)}`;
  }
  return "xxx";
}

/** 按预设里的识别内容标签造字段，顺序即标签顺序。 */
export function mockFilesFor(paths: string[], itemNames: string[]): RenameFile[] {
  return paths.map((path, index) => ({
    path,
    fields: itemNames.map((name) => ({
      name,
      value: mockValueFor(name, path, index),
    })),
  }));
}

/** 调试入口 ?preview=rename 用的示例文件：不用真的拖文件进来就能看页面。数据全是虚构的。 */
export const MOCK_PREVIEW_PATHS = [
  "C:\\Users\\Demo\\Documents\\dzfp_99000000000000000001_示例医疗科技有限公司_20000101083844.pdf",
  "C:\\Users\\Demo\\Documents\\dzfp_99000000000000000002_演示网络科技股份有限公司_20000101101726.pdf",
  "C:\\Users\\Demo\\Documents\\出库单_示例商贸_20000102.png",
];

/**
 * 调试入口 ?preview=rename 里点「确认」后的示例结果：
 * 成功但移除了非法字符 / 干净成功 / 硬失败 / 保持原名的软失败各给一条，
 * 方便手调结果页样式（红色与橘色两种失败行）。预览模式不会真的改文件名。
 */
export const MOCK_RENAME_RESULTS: RenameOutcome[] = [
  {
    oldPath: MOCK_PREVIEW_PATHS[0],
    newName: "示例医疗科技有限公司 20000101083844 发票.pdf",
    ok: true,
    error: null,
    severity: null,
    removedChars: [":"],
  },
  {
    oldPath: MOCK_PREVIEW_PATHS[1],
    newName: "演示网络科技股份有限公司 20000101101726 发票.pdf",
    ok: true,
    error: null,
    severity: null,
    removedChars: [],
  },
  {
    oldPath: MOCK_PREVIEW_PATHS[2],
    newName: null,
    ok: false,
    error: "文件正被另一个程序占用，无法重命名",
    severity: "error",
    removedChars: [],
  },
  {
    oldPath: MOCK_PREVIEW_PATHS[0],
    newName: null,
    ok: false,
    error: "未定义新文件名，保持原名",
    severity: "warning",
    removedChars: [],
  },
];
