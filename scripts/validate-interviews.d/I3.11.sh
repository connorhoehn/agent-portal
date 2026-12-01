# Row I3.11: Milo's interview tools (introduce, time left, repeat, test cases, an import, a helper; the lead's switch for the
# candidate; every refusal one fixed sentence). Sourced by scripts/validate-interviews.sh.
row_I3_11() {
  local T=$MW/lib/interviews/milo-tools
  needF "NOT_SOLUTION = \"I can add test cases, imports or a helper, but I can't write the solution.\"" "$T/deps.ts" "the refusal to write the solution is one fixed sentence"
  needF "miloRouter.put('/interviews/:id/milo-settings'" "$MW/routes/interviews/milo.ts" "the lead's switch for the candidate"
  needF "candidateMayAsk: false" "$MW/lib/interviews/milo-settings.ts" "the switch is off by default"
  needF "describe('the solution check cannot be gone around" "$T/__tests__/milo-tools.test.ts" "the solution check is tested"
  needF "describe('the scripted stand-in and the isolation of the server tools'" "$T/__tests__/milo-tools.test.ts" "the scripted stand-in and isolation are tested"
  refuses_404 I3.11
  if [ "$QUICK" -eq 0 ]; then
    run_journey
    for s in a b c d e; do journey_step "I3.11$s"; done
  fi
}
built_row I3.11 row_I3_11
