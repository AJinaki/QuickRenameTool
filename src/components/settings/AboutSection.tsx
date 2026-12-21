/**
 * 设置页底部的「关于」区：图标、软件名、版本、版权、GitHub 入口。
 *
 * 纯展示，不读写配置；三个链接一律经 openExternalUrl 打开
 * （Rust 侧见 commands/config.rs 的 open_external_url）。样式见 settings.css 的 .about*。
 */

import { Fragment, useState } from "react";
import { ArrowUpRight } from "lucide-react";

import iconUrl from "../../assets/app-icon.png";
import { describeError, openExternalUrl } from "../../lib/ipc";

const REPO_URL = "https://github.com/AJinaki/QuickRenameTool";

const LINKS = [
  { label: "问题反馈", url: `${REPO_URL}/issues` },
  { label: "更新日志", url: `${REPO_URL}/releases` },
];

/**
 * GitHub 的 Octocat 标志。图标库（lucide）不含品牌图标，所以内联官方图形：
 * Primer Octicons 的 mark-github（v19.44.0，MIT）。
 */
function GitHubMark() {
  return (
    <svg
      className="about-github-mark"
      viewBox="0 0 16 16"
      width={16}
      height={16}
      fill="currentColor"
      aria-hidden
    >
      <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
    </svg>
  );
}

export function AboutSection() {
  const [error, setError] = useState<string | null>(null);

  const open = async (url: string) => {
    setError(null);
    try {
      await openExternalUrl(url);
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <section className="about" aria-label="关于">
      <img
        className="about-icon"
        src={iconUrl}
        alt=""
        width={64}
        height={64}
        draggable={false}
      />
      <p className="about-name">QuickRenameTool</p>
      <p className="about-version">v{__APP_VERSION__}</p>
      <p className="about-copy">© 2026 AJinaki · MIT License</p>

      <button
        type="button"
        className="pill-btn about-repo"
        onClick={() => void open(REPO_URL)}
      >
        <GitHubMark />
        GitHub 仓库
        <ArrowUpRight size={14} strokeWidth={2.25} aria-hidden />
      </button>

      <div className="about-links">
        {LINKS.map((link, index) => (
          <Fragment key={link.url}>
            {index > 0 && (
              <span className="about-link-dot" aria-hidden>
                ·
              </span>
            )}
            <button
              type="button"
              className="about-link"
              onClick={() => void open(link.url)}
            >
              {link.label}
            </button>
          </Fragment>
        ))}
      </div>

      {error && (
        <p className="about-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
