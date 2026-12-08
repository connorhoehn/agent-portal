# Ledger C-23: what was left of the room-tool walks: the pad confirmation (a candidate's pad request waits for the lead's
# Confirm in the footer), the board outline (the candidate's labels in the lead's checkpoint) and ask_probe (a probe about
# them), on the turn owner with the mock world's scripted Decide, judged by its walk
# (scripts/journeys/interviews/MP-probepad.mjs). Sourced by scripts/validate-interviews.sh.
row_MP() {
  for t in ask-probe board-outline pad-request; do exists "middleware/src/lib/interviews/milo-tools/$t.ts" "the tool $t"; done
  exists scripts/journeys/interviews/MP-probepad.mjs "the walk"
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d; do journey_step "MP$s"; done
  fi
}
built_row MP row_MP
