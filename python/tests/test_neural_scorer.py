import torch

from adaptive_rho.neural.scorer import DeepSetCandidateScorer, ranking_loss


def model() -> DeepSetCandidateScorer:
    return DeepSetCandidateScorer(torch.zeros(4), torch.ones(4), torch.zeros(8), torch.ones(8), hidden=12)


def test_deepset_score_is_permutation_invariant() -> None:
    torch.manual_seed(7)
    scorer = model().eval()
    steps = torch.rand(2, 64, 4)
    mask = torch.zeros(2, 64)
    mask[:, :16] = 1
    context = torch.rand(2, 8)
    permutation = torch.randperm(16)
    shuffled = steps.clone()
    shuffled[:, :16] = steps[:, permutation]
    with torch.no_grad():
        expected = scorer(steps, mask, context)
        actual = scorer(shuffled, mask, context)
    assert torch.allclose(expected, actual, atol=1e-7, rtol=1e-6)


def test_padding_is_masked() -> None:
    torch.manual_seed(8)
    scorer = model().eval()
    steps = torch.rand(1, 64, 4)
    mask = torch.zeros(1, 64)
    mask[:, :8] = 1
    context = torch.rand(1, 8)
    changed = steps.clone()
    changed[:, 8:] = 999
    with torch.no_grad():
        assert torch.allclose(scorer(steps, mask, context), scorer(changed, mask, context))


def test_ranking_loss_rewards_correct_order() -> None:
    target = torch.tensor([0.1, 0.5, 0.9])
    groups = ("same", "same", "same")
    correct = ranking_loss(torch.tensor([0.1, 0.5, 0.9]), target, groups)
    reversed_order = ranking_loss(torch.tensor([0.9, 0.5, 0.1]), target, groups)
    assert correct < reversed_order


def test_control_regressor_accepts_protocol_uint64_seed_deterministically() -> None:
    import numpy as np
    from adaptive_rho.neural.scorer import TensorDataset
    from adaptive_rho.neural.train import baseline_predictions
    torch.manual_seed(17)
    data = TensorDataset(torch.rand(8, 64, 4), torch.ones(8, 64), torch.rand(8, 8), torch.linspace(0, 1, 8),
                         tuple(f"c{i}" for i in range(8)), ("ctx",)*8, ("ctx:r8",)*8, ("train",)*8)
    first = baseline_predictions(data, data, 202609180044)
    second = baseline_predictions(data, data, 202609180044)
    assert all(np.array_equal(first[k], second[k]) for k in first)
