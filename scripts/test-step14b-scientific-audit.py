"""Read-only regression checks against the pinned local smoke, never AWS."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('audit', Path(__file__).with_name('verify-step14b-scientific-local-v2.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class AuditTests(unittest.TestCase):
    def roots(self):
        root = audit.ROOT / 'artifacts/step14b/scientific-v2-9ea1efc6749545e39dbbc35fb87837e1'
        return tuple(audit.safe_path(root, audit.read(root / f'{s}.json')['output']) for s in ('generation', 'evaluation'))

    def test_real_math_and_labels(self):
        self.assertEqual(audit.verify_exact_labels(*self.roots()), 40)

    def test_changed_spectral_number_rejected(self):
        original = audit.exact_evaluate
        def wrong(*args, **kwargs):
            value = original(*args, **kwargs)
            field = next(k for k, v in value.items() if isinstance(v, float))
            return {**value, field: value[field] + 0.1}
        with patch.object(audit, 'exact_evaluate', side_effect=wrong):
            with self.assertRaises(AssertionError):
                audit.verify_exact_labels(*self.roots())

    def test_unvalidated_candidate_rejected(self):
        with patch.object(audit, 'hard_validate', side_effect=ValueError('invalid coefficient')):
            with self.assertRaisesRegex(ValueError, 'invalid coefficient'):
                audit.verify_exact_labels(*self.roots())

    def test_group_budget_refuses_before_enumeration(self):
        original = audit.read
        def oversized(path):
            value = original(path)
            if 'subgroup_order' in value:
                return {**value, 'subgroup_order': '1000000000'}
            return value
        with patch.object(audit, 'read', side_effect=oversized), patch.object(audit, 'exact_evaluate') as evaluator:
            with self.assertRaisesRegex(ValueError, 'group budget'):
                audit.verify_exact_labels(*self.roots())
            evaluator.assert_not_called()


if __name__ == '__main__':
    unittest.main()
