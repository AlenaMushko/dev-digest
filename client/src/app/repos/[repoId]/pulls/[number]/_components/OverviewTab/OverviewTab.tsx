"use client";

import React from "react";
import { Markdown, SectionLabel } from "@devdigest/ui";
import { BlastRadiusCard } from "./_components/BlastRadiusCard";
import { IntentCard } from "./_components/IntentCard";
import { descriptionToMarkdown } from "./helpers";
import { s } from "./styles";

interface OverviewTabProps {
  prId: string;
  prBody: string | null | undefined;
  repoId: string;
  number: number;
  /** "owner/repo" (null until the repo is loaded) — for GitHub deep-links. */
  repoFullName: string | null;
}

export function OverviewTab({ prId, prBody, repoId, number, repoFullName }: OverviewTabProps) {
  return (
    <>
      <div style={s.topRow}>
        <IntentCard prId={prId} />
        <BlastRadiusCard repoId={repoId} number={number} repoFullName={repoFullName} />
      </div>
      {prBody && (
        <section>
          <SectionLabel icon="MessageSquare">Description</SectionLabel>
          <div style={s.descriptionBox}>
            <Markdown>{descriptionToMarkdown(prBody)}</Markdown>
          </div>
        </section>
      )}
    </>
  );
}
