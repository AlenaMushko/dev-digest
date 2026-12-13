/* Test helper: render inside next-intl with EVERY messages/en/*.json namespace and a QueryClient,
   so a component's namespace choice never matters and a missing key shows up as raw text. */
import React from "react";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AbstractIntlMessages } from "next-intl";

const files = (import.meta as unknown as { glob: (p: string, o: { eager: true }) => unknown }).glob("../../messages/en/*.json", { eager: true }) as Record<
  string,
  { default: AbstractIntlMessages }
>;
export const allMessages: AbstractIntlMessages = Object.fromEntries(
  Object.entries(files).map(([path, mod]) => [path.split("/").pop()!.replace(".json", ""), mod.default]),
);

export function renderWithIntl(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={allMessages}>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
