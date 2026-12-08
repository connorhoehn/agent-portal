# Ledger C-23: the whiteboard round end to end (pages/interviews/board/InterviewBoard.tsx, room/ProvidedDesignTab.tsx,
# board/BoardSnapshots.tsx; routes/interviews/board.ts), judged by its walk (scripts/journeys/interviews/WB-board.mjs):
# draw, the lead's checkpoint, the provided design's reveal, and the record page's playback. Sourced by
# scripts/validate-interviews.sh.
row_WB() {
  exists portal/src/pages/interviews/board/InterviewBoard.tsx "the board"
  exists portal/src/pages/interviews/board/BoardSnapshots.tsx "the record's board"
  exists middleware/src/routes/interviews/board.ts "the board's routes"
  exists scripts/journeys/interviews/WB-board.mjs "the walk"
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d; do journey_step "WB$s"; done
  fi
}
built_row WB row_WB
