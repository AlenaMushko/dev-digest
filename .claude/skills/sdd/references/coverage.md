# Coverage check (phase 1) — designs and `--prompt` against an existing spec

Run when a spec already exists (draft or approved) AND `--designs` or `--prompt` is given. When there is no spec,
spec-creator does this analysis itself while writing it.

Do it in the main session (you can Read images); do not delegate to a writer agent.

1. Read the SPEC (headers, ACs, Verification table, Non-goals). Read each design image.
2. List, per design, every observable item: screens/states (empty, loading, error, populated), controls and their
   actions, texts/labels, navigation, validation, permissions, responsive notes. From `--prompt`: every distinct
   requirement sentence.
3. Fill the table (write it to `<run-dir>/artifacts/coverage.md`, show to the user):

| # | Source (design file / prompt line) | Item | Covered by | Verdict |
|---|---|---|---|---|
| 1 | designs/list.png | empty state with CTA "Run review" | AC-4 | COVERED |
| 2 | designs/list.png | sort dropdown | — | GAP |
| 3 | prompt:2 | "keep API backwards compatible" | AC-9 conflicts (renames field) | CONFLICT |
| 4 | designs/detail.png | decorative illustration | Non-goals | OUT-OF-SCOPE |

   Verdicts: COVERED (cite AC id) · GAP (no AC) · CONFLICT (contradicts a spec AC/Non-goal) · OUT-OF-SCOPE (spec
   Non-goal or purely decorative — say which).
4. Decide:
   - all COVERED/OUT-OF-SCOPE → proceed to STOP 1 (or straight to plan if the spec is already approved and the user
     confirms the table).
   - GAP/CONFLICT + **draft** spec → `spec-creator` extends the spec (pass the table, the designs, the feature dir).
   - GAP/CONFLICT + **approved** spec → do not edit. Offer: (a) amendment: new superseding spec (`Supersedes:` header,
     `specs.py next --parent` or a new F###), user re-approves; (b) record the gap as a Non-goal in the brief and
     continue; (c) stop. The user picks.
5. Write the final verdict into the state file (`coverage: ok | amended | waived`). A design item that is GAP and
   was not amended or waived by the user must not be built.
