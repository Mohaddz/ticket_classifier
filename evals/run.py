import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from functools import lru_cache
import json
import os
from pathlib import Path
import subprocess
from time import monotonic
import warnings

os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")
warnings.filterwarnings("ignore", message="'return' in a 'finally' block",
                        category=SyntaxWarning, module=r"deepeval\.evaluate\.execute\.loop")

from deepeval.metrics import ExactMatchMetric, SummarizationMetric
from deepeval.metrics.utils.verbose import print_verbose_logs
from deepeval.models import TypeSafeModel
from deepeval.test_case import LLMTestCase
from rich.console import Console
from rich.progress import BarColumn, Progress, SpinnerColumn, TextColumn, TimeElapsedColumn

from report import print_report, write_report

JUDGE = "typesafe/jev-1.14"
ROOT = Path(__file__).resolve().parents[1]


def read_records(process):
    for line in process.stdout:
        yield json.loads(line)
    if process.wait() != 0:
        raise ValueError("Classifier collection failed")


@contextmanager
def collect(args):
    command = ["bun", "evals/collect.ts", "--mode", args.mode, "--concurrency", str(args.concurrency)]
    for name, value in (("fixture", args.fixture), ("dataset", args.dataset), ("limit", args.limit)):
        if value is not None:
            command.extend([f"--{name}", str(value)])
    if args.labels_only:
        command.append("--labels-only")

    with subprocess.Popen(
        command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
    ) as process:
        def acknowledge():
            process.stdin.write("\n")
            process.stdin.flush()

        try:
            metadata = next(process.stdout, "")
            if not metadata:
                raise ValueError("Classifier could not start")
            yield json.loads(metadata), read_records(process), acknowledge
        finally:
            if process.poll() is None:
                process.kill()


@lru_cache(maxsize=32)
def measure_match(expected, actual):
    metric = ExactMatchMetric()
    score = metric.measure(
        LLMTestCase(input="Ticket classification", expected_output=expected, actual_output=actual),
        _show_indicator=False,
    )
    return score, metric.reason


def score_case(record, fields, judge, show_logs):
    expected, actual = record["expected"], record["actual"]
    ticket = record["input"]
    matches = dict.fromkeys(fields, False)
    case = {
        "id": ticket["id"], "holdout": record["holdout"], "expected": expected,
        "actual": actual, "matches": matches,
    }
    logs = []
    if actual is None:
        case["error"] = record["error"]
        return case, logs

    for name in fields:
        score, reason = measure_match(expected[name], actual[name])
        matches[name] = score == 1
        if show_logs:
            logs.append((f"Exact Match ({name})", f"Score: {score:.2f}\n\nReason: {reason}"))

    if judge is not None:
        try:
            metric = SummarizationMetric(
                eval_mode="system_one", system_one_model=judge, threshold=None, async_mode=False,
            )
            score = metric.measure(
                LLMTestCase(
                    input=json.dumps({"subject": ticket["subject"], "body": ticket["body"]}),
                    actual_output=actual["summary"],
                ),
                _show_indicator=False,
            )
            case["summaryEvaluation"] = {"score": score, "reason": metric.reason}
            if show_logs:
                logs.append(("Summarization", f"{metric.verbose_logs or ''}\n\nReason: {metric.reason}".strip()))
        except Exception as error:
            case["judgeError"] = type(error).__name__
    return case, logs


def score_cases(records, acknowledge, mode, judge, concurrency, show_logs):
    fields = ("category", "priority", "summary") if mode == "local" else ("category", "priority")
    with ThreadPoolExecutor(max_workers=concurrency if judge else 1) as executor:
        pending = []
        for record in records:
            if record.get("windowComplete"):
                for future in as_completed(pending):
                    yield future.result()
                pending.clear()
                acknowledge()
            else:
                pending.append(executor.submit(score_case, record, fields, judge, show_logs))
        if pending:
            raise ValueError("Collector stopped before completing its current window")


def shown_cases(scored, progress, task):
    for case, logs in scored:
        if logs:
            ticket_id = json.dumps(case["id"])[1:-1]
            print(f"Ticket {ticket_id}")
            for metric_name, log in logs:
                print_verbose_logs(metric_name, log)
        progress.advance(task)
        yield case


def integer(value):
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("must be non-negative")
    return number


def main():
    parser = argparse.ArgumentParser(description="Measure classifier agreement and score live summaries.")
    parser.add_argument("--mode", choices=("local", "live"), default="local")
    parser.add_argument("--labels-only", action="store_true", help="Evaluate Groundhog without generating or judging summaries.")
    parser.add_argument("--fixture", help="Evaluate one ticket by ID.")
    parser.add_argument("--dataset", type=Path, help="Read labeled tickets from a JSONL file.")
    parser.add_argument("--limit", type=integer, help="Evaluate at most this many tickets.")
    parser.add_argument("--concurrency", "--concurrent", type=integer, default=64, metavar="N",
                        help="Maximum in-flight tickets, 1 through 256 (default: 64).")
    parser.add_argument("--examples", type=integer, default=5, choices=range(21), metavar="0-20",
                        help="Show up to this many mismatches or errors (default: 5).")
    parser.add_argument("--output", type=Path, default=Path("eval-report.json"), help="Path for the summary JSON.")
    display = parser.add_mutually_exclusive_group()
    display.add_argument("--deepeval-output", choices=("all", "progress", "logs", "none"), default="progress",
                         help="Choose progress and metric logs (default: progress).")
    display.add_argument("--quiet", dest="deepeval_output", action="store_const", const="none",
                         help="Shortcut for --deepeval-output none.")
    args = parser.parse_args()

    if args.limit == 0:
        parser.error("--limit must be positive")
    if not 1 <= args.concurrency <= 256:
        parser.error("--concurrency must be between 1 and 256")
    if args.labels_only and args.mode != "live":
        parser.error("--labels-only requires --mode live")
    key = os.environ.get("OPENROUTER_API_KEY")
    if args.mode == "live" and not key:
        parser.error("OPENROUTER_API_KEY is required in live evaluation")
    if args.dataset:
        args.dataset = args.dataset.resolve()
        if args.dataset in (args.output.resolve(), args.output.with_suffix(".cases.jsonl").resolve()):
            parser.error("Choose a report path separate from the dataset")

    judge = None
    if args.mode == "live" and not args.labels_only:
        judge = TypeSafeModel(model=JUDGE, api_key=key, base_url="https://openrouter.ai/api", timeout=60.0)

    show_logs = args.deepeval_output in ("all", "logs")
    show_progress = args.deepeval_output in ("all", "progress")
    console = Console(stderr=True)
    interactive_progress = show_progress and console.is_terminal
    started = monotonic()
    try:
        progress = Progress(
            SpinnerColumn(), TextColumn("{task.description}"), BarColumn(),
            TextColumn("{task.completed:,.0f} tickets"), TimeElapsedColumn(),
            console=console, disable=not interactive_progress,
        )
        with progress, collect(args) as (metadata, records, acknowledge):
            total = metadata.pop("total")
            task = progress.add_task("Evaluating", total=total)
            metadata["judge"] = JUDGE if judge else None
            scored = score_cases(records, acknowledge, args.mode, judge, args.concurrency, show_logs)
            report = write_report(
                metadata, shown_cases(scored, progress, task), args.output, args.examples, started,
                progress_updates=show_progress and not interactive_progress,
            )
    except (ValueError, OSError) as error:
        raise SystemExit(str(error)) from error

    print_report(report, args.output)
    return int(report["errors"] > 0)


if __name__ == "__main__":
    raise SystemExit(main())
