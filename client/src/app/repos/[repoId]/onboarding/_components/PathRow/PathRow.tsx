"use client";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { copyText, githubBlobUrl } from "../../helpers";

interface PathRowProps {
  path: string;
  owner: string;
  name: string;
  /** Index snapshot sha; null → no link can be built, "Copy path" is offered instead. */
  indexSha: string | null;
}

const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, minWidth: 0 };
const pathText: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontFamily: "var(--font-mono)",
  fontSize: 12.5,
};
const link: React.CSSProperties = { color: "var(--accent)", fontSize: 13, flexShrink: 0 };
const status: React.CSSProperties = { fontSize: 12, color: "var(--text-muted)", flexShrink: 0 };

/** A repo path with "Open" (GitHub, pinned to index_sha) or, without a sha, "Copy path". */
export function PathRow({ path, owner, name, indexSha }: PathRowProps) {
  const t = useTranslations("onboarding");
  const [feedback, setFeedback] = useState<"copied" | "copyFailed" | null>(null);
  const href = githubBlobUrl(owner, name, indexSha, path);

  const handleCopy = async () => {
    setFeedback((await copyText(path)) ? "copied" : "copyFailed");
  };

  return (
    <div style={row}>
      <span style={pathText} title={path}>
        {path}
      </span>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" style={link}>
          {t("open")}
        </a>
      ) : (
        <Button size="sm" kind="ghost" icon="Copy" onClick={handleCopy}>
          {t("copyPath")}
        </Button>
      )}
      <span role="status" style={status}>
        {feedback ? t(feedback) : null}
      </span>
    </div>
  );
}
