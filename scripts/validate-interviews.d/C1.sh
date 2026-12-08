# Ledger C-23: the call chat's unread marks on the interview room's tabs (hooks/useCallChatUnread.ts), judged by its walk
# (scripts/journeys/interviews/C1-chatunread.mjs). Sourced by scripts/validate-interviews.sh.
row_C1() {
  exists portal/src/hooks/useCallChatUnread.ts "the unread hook"
  exists scripts/journeys/interviews/C1-chatunread.mjs "the walk"
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d; do journey_step "C1$s"; done
  fi
}
built_row C1 row_C1
