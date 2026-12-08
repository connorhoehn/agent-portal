# Ledger C-23 (and C-8): Milo's four room tools, pad_set_language, pad_run, next_question and board_write, each run by the
# turn owner from a line the lead says, in the mock world's scripted Decide (ledger M-7), judged by its walk
# (scripts/journeys/interviews/MR-roomtools.mjs). Sourced by scripts/validate-interviews.sh.
row_MR() {
  for t in pad-language pad-run next-question board-write; do exists "middleware/src/lib/interviews/milo-tools/$t.ts" "the tool $t"; done
  exists scripts/journeys/interviews/MR-roomtools.mjs "the walk"
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d; do journey_step "MR$s"; done
  fi
}
built_row MR row_MR
