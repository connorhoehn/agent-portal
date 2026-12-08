# Ledger C-23: the room's call in three states, floating, docked and minimised (components/calls/RoomCallGallery.tsx,
# lib/roomCallMode.ts), judged by its walk (scripts/journeys/interviews/C3-callfloat.mjs). Sourced by
# scripts/validate-interviews.sh.
row_C3() {
  exists portal/src/components/calls/RoomCallGallery.tsx "the call's gallery"
  exists portal/src/lib/roomCallMode.ts "the call's mode"
  exists scripts/journeys/interviews/C3-callfloat.mjs "the walk"
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d e f; do journey_step "C3$s"; done
  fi
}
built_row C3 row_C3
