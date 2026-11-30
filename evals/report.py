from dataclasses import dataclass, field
import json
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from time import monotonic


@dataclass
class Totals:
    tickets: int = 0
    category: int = 0
    priority: int = 0
    both: int = 0
    high_expected: int = 0
    high_matched: int = 0
    fixed_summary: int = 0
    judged: int = 0
    judge_score: float = 0.0
    classifier_errors: int = 0
    judge_errors: int = 0
    mismatches: int = 0
    examples: list = field(default_factory=list)

    def add(self, case, example_limit):
        matches = case["matches"]
        self.tickets += 1
        self.category += matches["category"]
        self.priority += matches["priority"]
        self.both += matches["category"] and matches["priority"]
        if case["expected"]["priority"] == "high":
            self.high_expected += 1
            self.high_matched += matches["priority"]
        self.fixed_summary += matches.get("summary", False)

        if "summaryEvaluation" in case:
            self.judged += 1
            self.judge_score += case["summaryEvaluation"]["score"]
        self.classifier_errors += "error" in case
        self.judge_errors += "judgeError" in case

        if all(matches.values()) and "judgeError" not in case:
            return
        self.mismatches += 1
        if len(self.examples) < example_limit:
            self.examples.append(case)

    def summary(self, metadata, elapsed, cases_path):
        def metric(correct, total):
            return {"correct": correct, "total": total, "rate": correct / total if total else None}

        local = metadata["mode"] == "local"
        return {
            **metadata,
            "tickets": self.tickets,
            "agreement": {
                "category": metric(self.category, self.tickets),
                "priority": metric(self.priority, self.tickets),
                "both": metric(self.both, self.tickets),
            },
            "highPriority": metric(self.high_matched, self.high_expected),
            "fixedSummaryMatches": self.fixed_summary if local else None,
            "summaryScore": self.judge_score / self.judged if self.judged else None,
            "summariesScored": self.judged,
            "errors": self.classifier_errors + self.judge_errors,
            "classifierErrors": self.classifier_errors,
            "judgeErrors": self.judge_errors,
            "mismatches": self.mismatches,
            "examples": self.examples,
            "durationSeconds": round(elapsed, 3),
            "casesFile": cases_path.name,
        }


def write_report(metadata, cases, output: Path, example_limit, started, *, progress_updates=True):
    totals = Totals()
    cases_path = output.with_suffix(".cases.jsonl")
    next_update = started + 10
    temporary_path = None
    try:
        with NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=output.parent,
            prefix=f".{cases_path.name}.", delete=False,
        ) as detail:
            temporary_path = Path(detail.name)
            for case in cases:
                detail.write(json.dumps(case, separators=(",", ":")) + "\n")
                totals.add(case, example_limit)
                now = monotonic()
                if progress_updates and now >= next_update:
                    rate = totals.tickets / (now - started)
                    print(f"Scored {totals.tickets:,} tickets so far ({rate:,.1f}/s)", file=sys.stderr)
                    next_update = now + 10

        if not totals.tickets:
            raise ValueError("The eval dataset is empty")
        report = totals.summary(metadata, monotonic() - started, cases_path)
        temporary_path.replace(cases_path)
        output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        return report
    finally:
        if temporary_path:
            temporary_path.unlink(missing_ok=True)


def print_report(report, output):
    def show_metric(name, metric):
        if metric["total"]:
            counts = f"{metric['correct']:,}/{metric['total']:,}"
            print(f"  {name:<22} {counts:>17}  {metric['rate']:>6.1%}")

    models = report["models"]
    mode = report["mode"]
    if mode == "live" and not report["judge"]:
        mode = "live / labels only"
    tickets = report["tickets"]
    unit = "ticket" if tickets == 1 else "tickets"
    print(f"Ticket evaluation | {mode} | {tickets:,} {unit} | {report['durationSeconds']:,.2f}s")
    print(f"  Classifier: {models['classifier']}")
    if "concurrency" in report:
        local = f" | Local workers: {report['localWorkers']}" if "localWorkers" in report else ""
        print(f"  Concurrency: {report['concurrency']}{local}")
    if report["judge"]:
        print(f"  Summarizer: {models['summarizer']} | Judge: {report['judge']}")

    print("\nLabel agreement")
    for title, name in (("Category", "category"), ("Priority", "priority"), ("Both labels", "both")):
        show_metric(title, report["agreement"][name])
    show_metric("High-priority recall", report["highPriority"])

    if report["fixedSummaryMatches"] is not None:
        print(f"\nFixed summary: {report['fixedSummaryMatches']:,}/{report['tickets']:,} matched")
    if report["judge"]:
        count = report["summariesScored"]
        score = f"{report['summaryScore']:.3f}/1" if count else "unavailable"
        print(f"\nSummary score: {score} ({count:,}/{report['tickets']:,} scored by Jev)")
    print(f"Errors: {report['classifierErrors']:,} classifier, {report['judgeErrors']:,} judge")

    if report["examples"]:
        shown = len(report["examples"])
        print(f"\nExamples to inspect ({shown:,} of {report['mismatches']:,})")
        for case in report["examples"]:
            if "error" in case:
                detail = case["error"]
            else:
                differences = [
                    f"{name}: expected {case['expected'][name]}, got {case['actual'][name]}"
                    for name, matched in case["matches"].items() if not matched
                ]
                if "judgeError" in case:
                    differences.append(f"judge: {case['judgeError']}")
                detail = " | ".join(differences)
            ticket_id = json.dumps(case["id"])[1:-1]
            print(f"  {ticket_id} | {detail}")

    print(f"\nSummary report: {output}")
    print(f"Per-ticket results: {output.with_name(report['casesFile'])}")
