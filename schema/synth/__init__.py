"""OrgIQ synthetic corpus pipeline.

Generates personas and internal docs (ADRs, postmortems, perf reviews — kept
out of the shared corpus, see load.load_restricted — Slack
threads, all-hands recaps) for the OrgIQ demo. Reads the seed graph from
Aurora (populated by schema/seed.py), writes documents to S3 + the Bedrock
Knowledge Base, and upserts the `documents` / `mentions` tables.

Run with:
    python -m schema.synth all          # full pipeline
    python -m schema.synth personas     # personas only
    python -m schema.synth docs         # internal docs only
    python -m schema.synth load         # upsert + KB sync
"""
