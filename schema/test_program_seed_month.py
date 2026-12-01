"""The program seed's spend counts this month (ledger P-26). Database-free.

Run from schema/: python3 -m unittest test_program_seed_month
"""
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'seeds'))

import generate_program_seed as g  # noqa: E402


class DaysInMonth(unittest.TestCase):
    def test_matches_the_mock_lead_in(self):
        clock = open(os.path.join(HERE, '..', 'middleware', 'src', 'mock', 'core', 'clock.ts')).read()
        self.assertIn(f'export const MONTH_LEAD_IN_DAYS = {g.MONTH_LEAD_IN_DAYS};', clock)

    def test_today_and_rows_outside_the_lead_in_are_plain_days(self):
        for n in (0, g.MONTH_LEAD_IN_DAYS, g.MONTH_LEAD_IN_DAYS + 1, 30):
            self.assertEqual(g.days_in_month(n), g.days(n))

    def test_rows_inside_the_lead_in_fold_into_the_month(self):
        for n in range(1, g.MONTH_LEAD_IN_DAYS):
            expr = g.days_in_month(n)
            self.assertTrue(expr.startswith('(CASE WHEN') and expr.endswith('END)'), expr)
            self.assertEqual(expr.count('('), expr.count(')'))
            self.assertIn(f"NOW() - INTERVAL '{n} days'", expr)
            self.assertIn("date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'", expr)

    def test_the_generated_seed_stamps_recent_bot_runs_in_month(self):
        sql = open(os.path.join(HERE, 'seed_program.sql')).read()
        runs = [l for l in sql.splitlines() if l.startswith('INSERT INTO bot_runs')]
        self.assertTrue(runs)
        recent = [l for l in runs if re.search(r"NOW\(\) - INTERVAL '[12] days'", l)]
        self.assertTrue(recent, 'some seeded bot runs are a day or two old')
        for line in recent:
            self.assertIn('CASE WHEN', line)


if __name__ == '__main__':
    unittest.main()
