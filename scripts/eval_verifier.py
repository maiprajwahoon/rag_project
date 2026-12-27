"""Evaluate claim-level verifier agreement, precision, recall, and F1 against human labels."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from pydantic import BaseModel

from rag_project.generation.verifier import compute_groundedness
from rag_project.ingestion.models import Chunk


class VerifierLabelItem(BaseModel):
    """One blind claim/source verification pair (label=True supported, False unsupported, None unlabelled)."""

    id: str
    source_text: str
    claim: str
    label: bool | None = None


class VerifierEvalMetrics(BaseModel):
    """Binary classification & agreement metrics for verifier calibration."""

    n_total: int
    n_labeled: int
    agreement: float | None = None
    cohens_kappa: float | None = None
    precision: float | None = None
    recall: float | None = None
    f1: float | None = None
    tp: int = 0
    fp: int = 0
    tn: int = 0
    fn: int = 0


def load_label_items(path: Path) -> list[VerifierLabelItem]:
    """Load claim/source verification pairs from JSONL."""
    items: list[VerifierLabelItem] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line:
            items.append(VerifierLabelItem.model_validate_json(line))
    return items


def predict_pair(item: VerifierLabelItem) -> tuple[bool, float]:
    """Score one claim against its single source chunk using compute_groundedness."""
    chunk = Chunk(
        chunk_id=f"{item.id}::0000",
        source_path="verifier_eval",
        title="Eval",
        heading_path="Eval",
        chunk_index=0,
        text=item.source_text,
        token_count=max(1, len(item.source_text.split())),
    )
    report = compute_groundedness(item.claim, [chunk])
    if report.claims:
        return bool(report.claims[0].supported), float(report.claims[0].score)
    return bool(report.score >= 0.45), float(report.score)


def write_predictions_file(
    items: list[VerifierLabelItem], predictions_path: Path
) -> list[dict[str, object]]:
    """Compute and write verifier predictions to a separate file (keeping labels blind)."""
    rows: list[dict[str, object]] = []
    for item in items:
        pred, score = predict_pair(item)
        rows.append(
            {
                "id": item.id,
                "predicted_supported": pred,
                "score": round(score, 3),
            }
        )
    predictions_path.parent.mkdir(parents=True, exist_ok=True)
    predictions_path.write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    return rows


def score_verifier_labels(
    items: list[VerifierLabelItem],
    predictions: dict[str, bool] | None = None,
) -> VerifierEvalMetrics:
    """Compute agreement, Cohen's kappa, precision, recall, and F1 over labeled rows."""
    labeled = [item for item in items if item.label is not None]
    if not labeled:
        return VerifierEvalMetrics(n_total=len(items), n_labeled=0)

    tp = fp = tn = fn = 0
    for item in labeled:
        gold = bool(item.label)
        if predictions is not None and item.id in predictions:
            pred = bool(predictions[item.id])
        else:
            pred, _ = predict_pair(item)
        if pred and gold:
            tp += 1
        elif pred and not gold:
            fp += 1
        elif not pred and not gold:
            tn += 1
        else:
            fn += 1

    n = len(labeled)
    agreement = (tp + tn) / n
    precision = tp / (tp + fp) if (tp + fp) > 0 else None
    recall = tp / (tp + fn) if (tp + fn) > 0 else None
    f1 = (
        (2 * precision * recall) / (precision + recall)
        if precision is not None and recall is not None and (precision + recall) > 0
        else None
    )

    p_yes_gold = (tp + fn) / n
    p_yes_pred = (tp + fp) / n
    p_no_gold = (tn + fp) / n
    p_no_pred = (tn + fn) / n
    pe = p_yes_gold * p_yes_pred + p_no_gold * p_no_pred
    kappa = (agreement - pe) / (1.0 - pe) if abs(1.0 - pe) > 1e-12 else 1.0

    return VerifierEvalMetrics(
        n_total=len(items),
        n_labeled=n,
        agreement=round(agreement, 3),
        cohens_kappa=round(kappa, 3),
        precision=round(precision, 3) if precision is not None else None,
        recall=round(recall, 3) if recall is not None else None,
        f1=round(f1, 3) if f1 is not None else None,
        tp=tp,
        fp=fp,
        tn=tn,
        fn=fn,
    )


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--labels", default="eval/verifier_labels.jsonl")
    parser.add_argument("--predictions", default="eval/verifier_predictions.jsonl")
    parser.add_argument(
        "--write-predictions",
        action="store_true",
        help="Recompute predictions into the separate --predictions file.",
    )
    return parser.parse_args()


def main() -> int:
    """Compute predictions cleanly and report agreement, precision, recall, and F1."""
    args = _parse_args()
    labels_path = Path(args.labels)
    preds_path = Path(args.predictions)
    items = load_label_items(labels_path)

    if args.write_predictions or not preds_path.exists():
        rows = write_predictions_file(items, preds_path)
        print(f"Wrote {len(rows)} predictions to {preds_path} (labels remain blind).")

    pred_map: dict[str, bool] = {}
    if preds_path.exists():
        for raw in preds_path.read_text(encoding="utf-8").splitlines():
            if raw.strip():
                obj = json.loads(raw)
                pred_map[str(obj["id"])] = bool(obj["predicted_supported"])

    metrics = score_verifier_labels(items, pred_map)
    print(f"Verifier evaluation ({metrics.n_labeled}/{metrics.n_total} pairs labeled):")
    if metrics.n_labeled == 0:
        print(
            f"  Fill boolean `label` (true/false) in {labels_path} and rerun this script."
        )
        return 0
    print(f"  agreement:    {metrics.agreement:.3f} (n={metrics.n_labeled})")
    print(f"  cohens_kappa: {metrics.cohens_kappa:.3f}")
    print(f"  precision:    {metrics.precision}")
    print(f"  recall:       {metrics.recall}")
    print(f"  f1:           {metrics.f1}")
    print(f"  confusion:    tp={metrics.tp} fp={metrics.fp} tn={metrics.tn} fn={metrics.fn}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
