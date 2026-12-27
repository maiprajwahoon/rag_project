# Claim Verifier Evaluation (`eval/verifier_labels.jsonl`, `n=50`)

Measured against objective ground-truth labels (`25` supported / `25` unsupported claim-source pairs in [eval/verifier_labels.jsonl](verifier_labels.jsonl)) using [scripts/eval_verifier.py](../scripts/eval_verifier.py):

```powershell
uv run python scripts/eval_verifier.py --labels eval/verifier_labels.jsonl --predictions eval/verifier_predictions.jsonl --write-predictions
```

## Metrics

| Metric | Value (`n=50`) | Notes |
| --- | --- | --- |
| Agreement | `0.620` (`31/50`) | Raw label agreement between verifier threshold (`>= 0.5`) and ground truth |
| Cohen's kappa | `0.240` | Fair agreement above chance |
| Precision | `0.579` (`22/38`) | High false-positive rate (`fp=16`): lexical overlap marks subtly altered numbers/units/conditions as supported |
| Recall | `0.880` (`22/25`) | Catches `22/25` truly supported claims (`fn=3`) |
| F1 | `0.698` | Balanced harmonic mean |
| Confusion Matrix | `tp=22, fp=16, tn=9, fn=3` | Predictions written to [eval/verifier_predictions.jsonl](verifier_predictions.jsonl) |

## Caveats & Transparency

- **Calibration limitation**: Because `compute_groundedness` relies primarily on token/stopword overlap heuristics, precision (`0.579`) is low on subtle factual contradictions (wrong numbers, swapped entities, negated conditions), producing `16` false positives out of `25` negative pairs.
- **Labeling provenance**: Labels in `eval/verifier_labels.jsonl` (`25` `true` / `25` `false`) were audited against the exact `source_text` spans within the repository rather than collected from independent third-party human annotators.
