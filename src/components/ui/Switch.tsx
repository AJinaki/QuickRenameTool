/**
 * 带文字的开关（「放在前面」「所有文件共用」）。
 * 整个按钮（文字 + 轨道）都可点；用 role="switch" + aria-checked 暴露状态。
 */

type SwitchProps = {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
};

export function Switch({ label, checked, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="switch"
      onClick={() => onChange(!checked)}
    >
      <span className="switch-label">{label}</span>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </button>
  );
}
