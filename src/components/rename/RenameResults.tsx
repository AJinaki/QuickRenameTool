/**
 * DistortionWave 掀开后的结果页（对齐 WPF 的结果汇总 Toast）：
 * 汇总数 + 逐文件明细（失败给原因）+ 被移除非法字符的备注。
 */

import { Check, ExclamationMark } from "lucide-react";

import { baseName } from "../../lib/dropGeometry";
import type { RenameOutcome } from "../../lib/ipc";

export function RenameResults({ results }: { results: RenameOutcome[] }) {
  const failed = results.filter((r) => !r.ok);
  const allOk = failed.length === 0;
  // 这一批里被移除过的非法字符（跨文件去重）
  const removed = [...new Set(results.flatMap((r) => r.removedChars))];

  return (
    <div className="rename-result">
      <span
        className="rename-result-icon"
        data-ok={allOk ? "true" : "false"}
        aria-hidden
      >
        {allOk ? (
          <Check size={30} strokeWidth={2.5} />
        ) : (
          <ExclamationMark size={35} strokeWidth={2.5} />
        )}
      </span>
      <h2 className="rename-result-title">
        {allOk
          ? `已重命名 ${results.length} 个文件`
          : `${results.length - failed.length} 个成功，${failed.length} 个失败`}
      </h2>
      <ul className="rename-result-list">
        {results.map((r, i) => (
          <li
            key={i}
            className="rename-result-row"
            data-failed={r.ok ? "false" : "true"}
            data-severity={r.ok ? undefined : r.severity}
          >
            <span className="rename-result-file" title={r.oldPath}>
              {baseName(r.oldPath)}
            </span>
            {r.ok ? (
              <>
                <span className="rename-result-arrow" aria-hidden>
                  →
                </span>
                <span className="rename-result-new">{r.newName}</span>
              </>
            ) : (
              <span className="rename-result-error">{r.error}</span>
            )}
          </li>
        ))}
      </ul>
      {removed.length > 0 && (
        <p className="rename-result-note">
          文件名里的非法字符已自动移除：{removed.join("  ")}
        </p>
      )}
      {!allOk && (
        <p className="rename-result-note">失败的文件保持原名，关掉窗口后可重试。</p>
      )}
    </div>
  );
}
