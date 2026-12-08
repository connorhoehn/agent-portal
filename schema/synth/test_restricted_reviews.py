"""P-27: performance reviews never enter the shared corpus.

The knowledge base ingests only the prefixes declared in tenants/kb-prefixes.json,
the evidence routes and the search agent read `documents`/`mentions`. A review
must land in none of them: its body under restricted/, its signal in
`review_mentions` (read only by the scoring job).
"""
import unittest
from unittest import mock

from . import load
from .config import CONFIG
from .load import LoadableDoc


def review(prefix="synth/internal/perf_review"):
    # A review staged before the move still carries the old synth/ prefix.
    return LoadableDoc(
        id="perf-p-004", title="Perf Review: Nora Vance — Q1 2026", source="perf_review",
        body_markdown="# Review", mentions=[{"entity_type": "person", "entity_id": "p-004", "count": 3}],
        s3_prefix=prefix, doc_type="perf_review",
    )


class RestrictedReviews(unittest.TestCase):
    def test_restricted_prefix_is_not_declared_to_any_knowledge_base(self):
        self.assertIsNone(load.declared_owner(CONFIG.s3_restricted_prefix + "perf_review/x.md"))
        for prefix, _tenant in load._declared():
            self.assertFalse(CONFIG.s3_restricted_prefix.startswith(prefix), prefix)

    def test_a_review_loads_outside_the_corpus_and_removes_any_old_copy(self):
        s3 = mock.MagicMock()
        sql: list[str] = []
        with mock.patch.object(load, "_s3", return_value=s3), \
             mock.patch.object(type(CONFIG), "s3_bucket", new_callable=mock.PropertyMock, return_value="bucket"), \
             mock.patch.object(load.aurora, "execute", side_effect=lambda q, **_: sql.append(q) or []), \
             mock.patch.object(load.aurora, "execute_many", side_effect=lambda q, _p: sql.append(q)):
            uri = load.load_one(review())

        self.assertEqual(uri, "s3://bucket/restricted/perf_review/perf-p-004.md")
        put_keys = [c.kwargs["Key"] for c in s3.put_object.call_args_list]
        self.assertEqual(put_keys, ["restricted/perf_review/perf-p-004.md"])  # no tenant metadata sidecar
        joined = "\n".join(sql)
        self.assertNotIn("INSERT INTO documents", joined)
        self.assertNotIn("INSERT INTO mentions", joined)
        self.assertIn("INSERT INTO review_mentions", joined)
        self.assertIn("DELETE FROM documents WHERE id = :doc_id", joined)
        deleted = [o["Key"] for o in s3.delete_objects.call_args.kwargs["Delete"]["Objects"]]
        self.assertIn("synth/internal/perf_review/perf-p-004.md", deleted)

    def test_the_generator_plans_reviews_under_the_restricted_prefix(self):
        # Read, not imported: the generator needs pydantic on Python 3.10+.
        from pathlib import Path
        src = (Path(__file__).parent / "generate.py").read_text(encoding="utf-8")
        self.assertNotIn('s3_internal_prefix + "perf_review"', src)
        self.assertIn('s3_restricted_prefix + "perf_review"', src)


if __name__ == "__main__":
    unittest.main()
