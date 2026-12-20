/* PrSearch — jump to a PR's multi-agent runs by typing its number (or picking
   from the suggestions). The page then opens that PR's latest run, or offers
   to configure the first one. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { s } from "./styles";

export type PrSearchProps = {
  pulls: Array<{ id?: string | null; number: number; title: string }>;
  onSelect: (prId: string) => void;
};

export function PrSearch({ pulls, onSelect }: PrSearchProps) {
  const t = useTranslations("runs");
  const listId = React.useId();
  const [value, setValue] = React.useState("");
  const [missing, setMissing] = React.useState(false);

  const submit = (raw: string) => {
    const digits = raw.match(/\d+/)?.[0];
    if (!digits) return;
    const pull = pulls.find((p) => p.number === Number(digits));
    if (pull?.id) {
      setMissing(false);
      onSelect(pull.id);
    } else {
      setMissing(true);
    }
  };

  return (
    <div style={s.root}>
      <input
        type="text"
        inputMode="numeric"
        list={listId}
        value={value}
        aria-label={t("search.label")}
        placeholder={t("search.placeholder")}
        style={s.input}
        onChange={(e) => {
          setValue(e.target.value);
          setMissing(false);
          // A suggestion pick fills "#482 · title": go straight to it.
          if (e.target.value.includes("·")) submit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit(value);
        }}
      />
      <datalist id={listId}>
        {pulls.map((p) => (
          <option key={p.number} value={t("page.prItem", { number: p.number, title: p.title })} />
        ))}
      </datalist>
      {missing && (
        <span role="alert" style={s.hint}>
          {t("search.notFound", { number: Number(value.match(/\d+/)?.[0]) })}
        </span>
      )}
    </div>
  );
}
