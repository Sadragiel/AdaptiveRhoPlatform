"""Permutation-invariant candidate scorer used by Step 08."""

from __future__ import annotations

from dataclasses import dataclass

import torch
from torch import nn


STEP_FEATURE_NAMES = ("alpha_over_q", "beta_over_q", "x_over_p", "y_over_p")
CONTEXT_FEATURE_NAMES = (
    "field_bits_over_20", "subgroup_bits_over_20",
    "r_is_8", "r_is_16", "r_is_32", "r_is_64",
    "family_is_random", "model_is_edwards_convertible",
)


class DeepSetCandidateScorer(nn.Module):
    """A scalar scorer whose result is invariant to increment-table order."""

    def __init__(self, step_mean: torch.Tensor, step_scale: torch.Tensor,
                 context_mean: torch.Tensor, context_scale: torch.Tensor,
                 hidden: int = 48) -> None:
        super().__init__()
        self.register_buffer("step_mean", step_mean.reshape(1, 1, -1))
        self.register_buffer("step_scale", step_scale.reshape(1, 1, -1))
        self.register_buffer("context_mean", context_mean.reshape(1, -1))
        self.register_buffer("context_scale", context_scale.reshape(1, -1))
        self.phi = nn.Sequential(nn.Linear(len(STEP_FEATURE_NAMES), hidden), nn.ReLU(),
                                 nn.Linear(hidden, hidden), nn.ReLU())
        self.rho = nn.Sequential(nn.Linear(hidden * 2 + len(CONTEXT_FEATURE_NAMES), 64), nn.ReLU(),
                                 nn.Linear(64, 32), nn.ReLU(), nn.Linear(32, 1))

    def forward(self, steps: torch.Tensor, mask: torch.Tensor, context: torch.Tensor) -> torch.Tensor:
        normalized_steps = (steps - self.step_mean) / self.step_scale
        encoded = self.phi(normalized_steps)
        expanded_mask = mask.unsqueeze(-1)
        mean_pool = (encoded * expanded_mask).sum(dim=1) / expanded_mask.sum(dim=1).clamp_min(1.0)
        max_pool = encoded.masked_fill(expanded_mask <= 0, -1.0e9).max(dim=1).values
        normalized_context = (context - self.context_mean) / self.context_scale
        return self.rho(torch.cat((mean_pool, max_pool, normalized_context), dim=1)).squeeze(1)


@dataclass(frozen=True)
class TensorDataset:
    steps: torch.Tensor
    mask: torch.Tensor
    context: torch.Tensor
    target: torch.Tensor
    candidate_ids: tuple[str, ...]
    context_ids: tuple[str, ...]
    groups: tuple[str, ...]
    splits: tuple[str, ...]

    def subset(self, split: str) -> "TensorDataset":
        indices = [index for index, value in enumerate(self.splits) if value == split]
        tensor_indices = torch.tensor(indices, dtype=torch.long)
        return TensorDataset(self.steps[tensor_indices], self.mask[tensor_indices],
                             self.context[tensor_indices], self.target[tensor_indices],
                             tuple(self.candidate_ids[i] for i in indices),
                             tuple(self.context_ids[i] for i in indices),
                             tuple(self.groups[i] for i in indices),
                             tuple(self.splits[i] for i in indices))


def ranking_loss(prediction: torch.Tensor, target: torch.Tensor,
                 groups: tuple[str, ...], temperature: float = 0.05) -> torch.Tensor:
    losses = []
    group_indices: dict[str, list[int]] = {}
    for index, group in enumerate(groups):
        group_indices.setdefault(group, []).append(index)
    for indices in group_indices.values():
        if len(indices) < 2:
            continue
        values = torch.tensor(indices, dtype=torch.long, device=prediction.device)
        predicted = prediction[values]
        actual = target[values]
        difference = actual[:, None] - actual[None, :]
        upper = torch.triu(torch.ones_like(difference, dtype=torch.bool), diagonal=1)
        comparable = upper & (difference.abs() > 1.0e-8)
        if comparable.any():
            predicted_difference = predicted[:, None] - predicted[None, :]
            losses.append(torch.nn.functional.softplus(
                -difference.sign()[comparable] * predicted_difference[comparable] / temperature).mean())
    return torch.stack(losses).mean() if losses else prediction.sum() * 0.0
