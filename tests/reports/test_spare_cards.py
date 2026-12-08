"""Independent mathematical checks and comparison with the supplied report."""
import itertools
import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'reports/spare-cards'))
from calculate import (MAIN_CARDS, SIZES, aggregate_risk, build_data, evaluate,
                       minimum, poisson_tail, window_risk)
from annual_bounds import pair_moment_upper


class SpareCardsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = build_data()
        cls.original = json.loads((ROOT / 'tests/fixtures/spare-cards-original.json').read_text())

    def test_exact_window_reflection_against_enumerated_event_orderings(self):
        # Independent combinatorics: enumerate which of i+j events are arrivals.
        for s in range(6):
            for i in range(s + 1):
                for j in range(s + 1):
                    hit = total = 0
                    for arrivals in itertools.combinations(range(i + j), j):
                        x = i
                        peak = x
                        for event in range(i + j):
                            x += 1 if event in arrivals else -1
                            peak = max(peak, x)
                        hit += peak > s
                        total += 1
                    reflected = math.comb(i + j, s + 1) if i + j > s else 0
                    self.assertEqual(hit, reflected, (s, i, j))
                    self.assertEqual(total, math.comb(i + j, i))

    def test_zero_capacity_requires_no_arrivals_over_two_holding_windows(self):
        for mu in [.01, .32768, 1.2]:
            self.assertAlmostEqual(window_risk(mu, 0), -math.expm1(-2 * mu), places=14)

    def test_no_failures_and_zero_inventory_are_safe(self):
        r = evaluate(4096, 0, rate_scale=0)
        self.assertEqual(r['window_risk'], 0)
        self.assertEqual(r['annual_lower'], 1)
        self.assertEqual(r['annual_upper'], 1)
        self.assertEqual(r['annual_pair_moment_upper'], 0)

    def test_tail_does_not_cancel_to_zero(self):
        self.assertGreater(poisson_tail(.01, 10), 0)
        r = evaluate(128, 10)
        self.assertGreater(r['annual_risk_lower'], 0)
        self.assertGreater(r['annual_risk_upper'], r['annual_risk_lower'])
        self.assertAlmostEqual(aggregate_risk(1e-25, 3904) / 3.904e-22, 1, places=13)

    def test_all_original_numeric_results_reproduced(self):
        pairs = []
        for old, new in zip(self.original['rows'], self.data['rows']):
            pairs.extend((old[h], new[h]) for h in ['day', 'year', 'previous_year'])
        pairs.extend(zip(self.original['four_k'], self.data['four_k']))
        pairs.extend((old['result'], new['result']) for old, new in zip(self.original['sensitivity'], self.data['sensitivity']))
        for old, new in pairs:
            for key, value in old.items():
                if isinstance(value, (int, float)):
                    self.assertTrue(math.isclose(value, new[key], rel_tol=2e-12, abs_tol=2e-15), (old['k'], old['s'], key, value, new[key]))

    def test_selected_groups_are_sufficient_and_predecessors_are_not(self):
        self.assertEqual([r['day']['s'] for r in self.data['rows']], [3, 3, 3, 4, 5, 6])
        self.assertEqual([r['year']['s'] for r in self.data['rows']], [4, 4, 5, 5, 6, 7])
        for k in SIZES:
            for horizon in ['day', 'year']:
                chosen, previous, proven = minimum(k, horizon)
                self.assertTrue(proven)
                self.assertGreaterEqual(chosen['window_safe' if horizon == 'day' else 'annual_lower'], .999)
                self.assertLess(previous['window_safe' if horizon == 'day' else 'annual_upper'], .999)

    def test_512_domain_requires_the_pair_bound(self):
        r = evaluate(512, 4)
        self.assertGreater(r['annual_upper_alternate'], .999)
        self.assertLess(r['annual_upper'], .999)

    def test_pair_bound_dominates_independent_numerical_integration(self):
        # Compute the exact two-arrival density directly, then integrate it.
        # This is a validation calculation, not the implementation's beta sum.
        for k, s, T in [(512, 4, 1), (4096, 6, 1), (4096, 7, 1), (4096, 5, .25)]:
            r = evaluate(k, s, repair_days=T)
            m, rate, H = r['m'], r['rate_domain'], 365
            def pmf(mean, n): return math.exp(-mean) * mean**n / math.factorial(n)
            def density(t):
                joint = math.fsum(pmf(rate * (T - t), c) * pmf(rate * t, s - c)
                                  * pmf(rate * t, s - c - 1) for c in range(s))
                return (H - t) * joint
            n = 4000
            h = T / n
            integral = h / 3 * (density(0) + density(T) + math.fsum((4 if i % 2 else 2) * density(i * h) for i in range(1, n)))
            intensity = rate * pmf(rate * T, s)
            exact = (m * H * intensity)**2 / 2 + m * rate**2 * integral - m * intensity**2 * (H*T - T*T/2)
            self.assertLessEqual(exact, pair_moment_upper(m, rate, T, s, H))
            self.assertGreater(exact, 0)

    def test_inventory_monotonicity_and_bound_ordering(self):
        for row in self.data['rows']:
            previous_day = previous_year = 0
            for r in row['candidates']:
                self.assertTrue(0 <= r['annual_lower'] <= r['annual_upper'] <= 1)
                self.assertTrue(0 <= r['annual_risk_lower'] <= r['annual_risk_upper'] <= 1)
                self.assertGreaterEqual(r['window_safe'], previous_day)
                self.assertGreaterEqual(r['annual_lower'], previous_year)
                self.assertLessEqual(r['annual_lower'], r['window_safe'])
                previous_day, previous_year = r['window_safe'], r['annual_lower']

    def test_subday_sensitivity_reports_actual_window_length(self):
        r = self.data['sensitivity'][1]['result']
        self.assertEqual(r['window_days'], .5)
        self.assertEqual(r['domain_spares'], 48)
        self.assertEqual(r['horizon_days'], 365)

    def test_rate_and_repair_duration_have_distinct_annual_effects(self):
        fast = evaluate(4096, 6, repair_days=.5)
        reliable = evaluate(4096, 6, rate_scale=.5)
        self.assertEqual(fast['mu'], reliable['mu'])
        self.assertEqual(fast['window_safe'], reliable['window_safe'])
        self.assertGreater(fast['annual_risk_upper'], reliable['annual_risk_upper'])

    def test_domain_count_matters_even_at_equal_mu(self):
        a = evaluate(2048, 6)
        b = evaluate(4096, 6, repair_days=.5)
        self.assertEqual(a['mu'], b['mu'])
        self.assertGreater(a['window_risk'], b['window_risk'])

    def test_card_accounting_and_group_size_linearity(self):
        for row in self.data['rows']:
            r = row['year']
            self.assertEqual(r['m'] * r['k'], MAIN_CARDS)
            self.assertEqual(r['total_spares'], r['m'] * r['s'] * 8)
            self.assertEqual(r['ratio'], r['total_spares'] / MAIN_CARDS)
        one = evaluate(4096, 7, g=1)
        eight = evaluate(4096, 7)
        self.assertEqual(one['annual_lower'], eight['annual_lower'])
        self.assertEqual(one['total_spares'] * 8, eight['total_spares'])

    def test_stress_scenarios_have_proven_minima(self):
        self.assertEqual([s['recommended']['domain_spares'] for s in self.data['stress']], [56, 64, 72, 72])
        for stress in self.data['stress'][1:]:
            self.assertTrue(stress['minimum_proven'])
            self.assertLess(stress['fixed']['annual_upper'], .999)

    def test_invalid_model_inputs_are_rejected(self):
        for args in [(1000, 7), (4096, -1), (0, 7), (4096, 1.5)]:
            with self.assertRaises(ValueError): evaluate(*args)
        with self.assertRaises(ValueError): evaluate(4096, 7, repair_days=0)
        with self.assertRaises(ValueError): evaluate(4096, 7, rate_scale=-1)
        with self.assertRaises(ValueError): evaluate(4096, 7, repair_days=366)


if __name__ == '__main__':
    unittest.main()
