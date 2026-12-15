"""Publish the frozen Chapter 4 study after every run has been reconciled."""
from collections import Counter
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import wrap
from zipfile import ZIP_DEFLATED, ZipFile

import matplotlib

matplotlib.use("Agg")
from matplotlib import pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages


BLOCKS = {"S6": 600, "S7": 600, "S8": 1800}
BLUE = "#174E70"
INK = "#1D3546"
MUTED = "#4D6472"
OUTCOMES = {
    "solved": ("Розв’язано", "#207566"),
    "timeout": ("Тайм-аут", "#A95137"),
    "work_limit": ("Ліміт роботи", "#B58536"),
    "uninformative": ("Неінформативні", "#617A9A"),
    "selection_failed": ("Помилка добору", "#8A6592"),
    "solver_error": ("Помилка алгоритму", "#625242"),
    "infrastructure_failure": ("Збій інфраструктури", "#545D61"),
}


def checksum(data):
    return "sha256:" + sha256(data).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def raw_archive(path, root, rows, sources):
    manifest = []
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for row in rows:
            name = row["experiment_id"]
            files = []
            for source in sorted(sources[name].glob("*.json")):
                data = source.read_bytes()
                member = f"{row['series']}/{name}/{source.name}"
                archive.writestr(member, data)
                files.append({"path": member, "bytes": len(data), "sha256": checksum(data)})
            manifest.append({"experiment_id": name, "configuration_sha256": row["configuration_sha256"],
                             "result_s3_key": row["result_s3_key"], "result_version_id": row["result_version_id"],
                             "result_sha256": row["result_sha256"], "ecs_metrics_status": row["ecs_metrics_status"],
                             "calculation_sha256": row["calculation_sha256"], "workflow_status":row["workflow_status"],
                             "workflow_error":row["workflow_error"],"files":files})
        for filename in ("aws-frozen-input-grid.csv", "aws-analysis-rules.md"):
            archive.write(root / "protocol" / filename, "protocol/" + filename)
        archive.writestr("inventory.json", json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        assert len(json.loads(archive.read("inventory.json"))) == len(rows)


def financial_readback(root, date_start):
    from archive_ch4_broker_qualification import aws, study_environment
    from chapter4_start_preflight import _item, aws_environment
    from broker import BUDGETS, MONTHS
    from make_template import ACCOUNT, CONTROL

    now = datetime.now(timezone.utc)
    evidence = {"observed_at_utc": now.isoformat(), "account_charges_by_service": None,
                "actual_aws_usd_allocated_per_run": None, "budgets": {}, "unavailable": []}
    try:
        credentials = study_environment()
        state = _item(CONTROL, "STATE", credentials)
        capacity = _item("EXECUTION_GLOBAL", "CAPACITY", credentials)
        if state["active"] != "none" or capacity["active"] != 0:
            raise ValueError("Study workload still active after export gate")
        evidence.update(study_held_micro_usd=state["held"], live_capacity=capacity["active"],
                        cumulative_ledger={month: _item("MONTH#" + month, "EXECUTION_RESERVATIONS", credentials)
                                           for month in MONTHS})
    except RuntimeError:
        evidence["unavailable"].append("final_ledger_readback")
    source = aws_environment()
    for name in BUDGETS:
        try:
            budget = aws("budgets", "describe-budget", "--account-id", ACCOUNT, "--budget-name", name, env=source)["Budget"]
            evidence["budgets"][name] = {"limit": budget["BudgetLimit"],
                                        "reported_actual": budget["CalculatedSpend"]["ActualSpend"]}
        except RuntimeError:
            evidence["unavailable"].append(name)
    end = (now.date() + timedelta(days=1)).isoformat()
    evidence["cost_explorer_period"] = {"Start": date_start, "End": end}
    try:
        args = ["ce", "get-cost-and-usage", "--time-period", f"Start={date_start},End={end}",
                "--granularity", "DAILY", "--metrics", "UnblendedCost", "--group-by", "Type=DIMENSION,Key=SERVICE"]
        periods = []
        page = aws(*args, env=source)
        periods.extend(page["ResultsByTime"])
        while page.get("NextPageToken"):
            page = aws(*args, "--next-page-token", page["NextPageToken"], env=source)
            periods.extend(page["ResultsByTime"])
        evidence["account_charges_by_service"] = periods
    except RuntimeError:
        evidence["unavailable"].append("cost_explorer_account_service_breakdown")
    evidence["prelaunch_budget_evidence"] = json.loads(
        (root / "technical/ch4-main-release/arm-intent.json").read_bytes())["preflight"]
    return evidence


def render(destination, rows, tables, finance, *, provisional=False):
    completed = Counter(row["series"] for row in rows if row["accepted"])
    fully_verified = Counter(row["series"] for row in rows if row["verified"])
    missing = [row for row in rows if row["ecs_metrics_status"] == "missing"]
    failed = [row for row in rows if row["accepted"] and row["workflow_status"] == "FAILED"]
    scale, control, outcomes, costs = (tables[number] for number in ("4.9", "4.10", "4.11", "4.12"))
    modeled = sum(row["modeled_cost_usd"] for row in rows if row["verified"])

    def frame(title, ylabel):
        fig, ax = plt.subplots(figsize=(7.4, 3.15), layout="constrained")
        ax.set_title(title, loc="left", color=INK, fontweight="bold", pad=12)
        ax.set_ylabel(ylabel, color=MUTED)
        ax.grid(axis="y", alpha=0.18)
        ax.set_axisbelow(True)
        ax.spines[["top", "right"]].set_visible(False)
        return fig, ax

    def save(fig, name):
        for suffix in ("png", "pdf"):
            fig.savefig(destination / f"{name}.{suffix}", dpi=210)
        plt.close(fig)

    def bars(ax, records, key):
        eligible = [row for row in records if row[key] is not None]
        if eligible:
            ax.bar([row["configuration"] for row in eligible], [float(row[key]) for row in eligible], color=BLUE, width=0.52)
        else:
            ax.text(0.5, 0.5, "Очікуються повні блоки", transform=ax.transAxes, ha="center", color=MUTED)

    def display(value, digits=3):
        if value is None:
            return "—"
        return f"{value:.{digits}f}".replace(".", ",")

    claims = []
    if all(completed[series] == total for series, total in BLOCKS.items()):
        one, two = sorted(scale, key=lambda row: row["workers"])
        delta = two["mean_workflow_s"] - one["mean_workflow_s"]
        claims.append(f"S6. Різниця середніх тривалостей (два мінус один виконавець) · {display(delta)} с.")
        modes = {row["configuration"]: row for row in control}
        static, phased = modes["static-2"], modes["scheduled-1-2-1"]
        delta_work = phased["mean_worker_s"] - static["mean_worker_s"]
        delta_elapsed = phased["mean_workflow_s"] - static["mean_workflow_s"]
        claims.append(f"S7. Різниця (1–2–1 мінус 2–2–2) · {display(delta_work)} виконавець-с і {display(delta_elapsed)} с календарного часу.")
        claims.append("S8. Повністю розв’язані пакети за конфігураціями · " +
                      ", ".join(f"{row['configuration']} {row['fully_solved_packs']}/{row['complete_pairs_or_blocks']}"
                                for row in outcomes) + ".")

    billing_totals = {False: Decimal(0), True: Decimal(0)}
    for period in finance.get("account_charges_by_service") or []:
        for group in period["Groups"]:
            metric = group["Metrics"]["UnblendedCost"]
            assert metric["Unit"] == "USD"
            billing_totals[period["Estimated"]] += Decimal(metric["Amount"])
    if finance.get("account_charges_by_service") is not None:
        billing = (f"Cost Explorer за період звіту · {display(billing_totals[False], 4)} USD за періоди з Estimated=false "
                   f"і {display(billing_totals[True], 4)} USD за періоди з Estimated=true. Це суми акаунта за всіма сервісами.")
    else:
        billing = "Розбивка Cost Explorer за сервісами й днями очікує фінансової звірки."

    def table(fig, title, headers, records, widths, top):
        fig.text(0.09, top, title, color=BLUE, fontsize=11, weight="bold")
        height = 0.024 * (1 + len(records))
        ax = fig.add_axes((0.09, top - height - 0.016, 0.82, height))
        ax.axis("off")
        result = ax.table(cellText=records, colLabels=headers, colWidths=widths, cellLoc="center",
                          bbox=(0, 0, 1, 1))
        result.auto_set_font_size(False)
        result.set_fontsize(8.3)
        for (row, column), cell in result.get_celld().items():
            cell.set_linewidth(0.25)
            cell.set_edgecolor("#D6E1E7")
            cell.set_facecolor("#E5EFF4" if row == 0 else ("#F4F8FA" if row % 2 else "white"))
            cell.set_text_props(color=INK, weight="bold" if row == 0 else "normal")
            if column == 0:
                cell.get_text().set_ha("left")
        return top - height - 0.041

    fig, ax = frame("S6 · Масштабування на ECS", "Середня тривалість, с")
    bars(ax, scale, "mean_workflow_s")
    save(fig, "s6-scaling")
    fig, ax = frame("S7 · Керування виконавцями", "Середня сума виконавець-с")
    bars(ax, control, "mean_worker_s")
    save(fig, "s7-worker-time")
    fig, ax = frame("S8 · Результати 64 задач у пакеті", "Частка задач, %")
    positions = list(range(len(outcomes)))
    bottoms = [0.0] * len(positions)
    for key, (label, color) in OUTCOMES.items():
        values = [100 * row[key] / row["task_slots"] if row["task_slots"] else 0 for row in outcomes]
        if any(values):
            ax.bar(positions, values, bottom=bottoms, label=label, color=color, width=0.62)
            bottoms = [a + b for a, b in zip(bottoms, values, strict=True)]
    ax.set_xticks(positions, [row["configuration"] for row in outcomes], rotation=15, ha="right")
    ax.set_ylim(0, 103)
    if any(bottoms):
        ax.legend(loc="upper left", bbox_to_anchor=(1, 1), fontsize=8, frameon=False)
    else:
        ax.text(0.5, 0.5, "Очікуються повні блоки", transform=ax.transAxes, ha="center", color=MUTED)
    save(fig, "s8-task-outcomes")
    fig, ax = frame("S8 · Вартість за формулою дисертації", "Середня модельна вартість, USD")
    bars(ax, costs, "mean_modeled_usd")
    ax.tick_params(axis="x", labelrotation=15)
    if costs:
        ax.axhline(float(costs[0]["threshold_usd"]), color="#A95137", linestyle="--", label="Поріг 0,022 USD")
        ax.legend(frameon=False)
    save(fig, "s8-modeled-cost")

    subtitle = "Проміжний зріз" if provisional else "Перевірені основні серії"
    filename = "Зріз-основних-серій.pdf" if provisional else "Звіт-S6-S8.pdf"
    with PdfPages(destination / filename, metadata={"Title": f"AdaptiveRhoPlatform · {subtitle}", "Author": "AdaptiveRhoPlatform"}) as pdf:
        pages = [
            ("Хмарні вимірювання S6–S8", [
                f"{subtitle}. AWS dev, ECS Fargate, до двох одночасних виконавців.",
                "Покриття протоколу · " + " · ".join(f"{series} {completed[series]} із {total}" for series, total in BLOCKS.items()),
                "Повні виміри ECS · " + " · ".join(f"{series} {fully_verified[series]}" for series in BLOCKS),
                "S6 порівнює 1 і 2 виконавців. S7 порівнює режими 2–2–2 і 1–2–1. У кожному парному порівнянні збігаються вхід, зерно та 12 288 переходів.",
                "Для середніх значень приймаються лише повні пари з перевіреними результатами та завершеним звільненням capacity.",
            ], ["s6-scaling", "s7-worker-time"]),
            ("Пакети по 64 задачі", [
                "S8 порівнює шість конфігурацій на спільному блоці вхідних задач і дедлайні 600 с. Розв’язані задачі перевіряються за рівнянням kP = Q.",
                "Агрегати враховують лише повні блоки. Сирі записи зберігають тайм-аути, вичерпання ліміту роботи та інші результати кожної задачі.",
                "Модельна вартість пакета = 0,002 USD + 0,00005 USD × сума інтервалів виконавців у секундах.",
            ], ["s8-task-outcomes", "s8-modeled-cost"]),
            ("Підсумкові таблиці", [
                "Скорочені таблиці. Повні знаменники, кількість повних блоків та статуси кожної задачі наведені в CSV і LaTeX.",
            ], []),
            ("Витрати та відтворюваність", [
                f"Модельна сума за перевіреними прогонами · {display(modeled, 6)} USD.",
                billing,
                (f"Внутрішній резерв за зчитаним станом · {finance['study_held_micro_usd']/1e6:.6f} USD."
                 if "study_held_micro_usd" in finance else "Підсумковий внутрішній резерв очікує фінансової звірки."),
                "У JSON з фінансовою звіркою збережені дата, джерела, ліміти, зарезервовані суми й доступні записи Billing. Витрати, відсутні у звітах AWS, не прирівнюються до нуля.",
                "У таблицях наведено дані для максимум двох AWS workers. Для AWS-конфігурацій на 4 і 8 workers, пікової пам’яті контейнера й витрат окремого пакета доказів бракує.",
                "runs.csv пов’язує спостереження з ідентифікатором прогона, ARN виконання, хешами конфігурації та S3 VersionId. s8-task-outcomes.csv додає результат кожної задачі.",
                "У сирому архіві inventory.json описує шлях, розмір і SHA-256 кожного файлу. Таблиці 4.9–4.12 доступні як CSV та LaTeX.",
            ], []),
        ]
        if missing:
            ids = ", ".join(row["experiment_id"] for row in missing)
            pages[2][1].append(f"Прогони без вимірів ECS · {ids}. Обчислення підтверджено. Парні оцінки враховують лише пари з повними вимірами.")
        if failed:
            ids = ", ".join(row["experiment_id"] for row in failed)
            pages[3][1].insert(0, f"Прогони з технічними збоями · {ids}. Термінальні докази збережено в архіві. Оцінки швидкості враховують лише повні пари.")
        if claims:
            pages.append(("Висновки за вимірами", claims + [
                "Оцінки описують зафіксовані вхідні задачі, конфігурації, ліміти роботи та конфігурацію AWS dev у цьому дослідженні.",
            ], []))
        for page, (title, paragraphs, images) in enumerate(pages, 1):
            fig = plt.figure(figsize=(8.27, 11.69), facecolor="white")
            fig.text(0.09, 0.947, "ADAPTIVERHOPLATFORM  /  РОЗДІЛ 4", color=BLUE, fontsize=9, weight="bold")
            fig.text(0.09, 0.899, title, color=INK, fontsize=23, weight="bold")
            y = 0.851
            for paragraph in paragraphs:
                lines = wrap(paragraph, width=91)
                fig.text(0.09, y, "\n".join(lines), color=INK, fontsize=10, va="top", linespacing=1.55)
                y -= 0.020 * len(lines) + 0.014
            for index, name in enumerate(images):
                bottom = y - 0.28 * (index + 1)
                assert bottom > 0.055
                ax = fig.add_axes((0.09, bottom, 0.82, 0.265))
                ax.imshow(plt.imread(destination / f"{name}.png"))
                ax.axis("off")
            if page == 3:
                y = table(fig, "4.9 · Масштабування", ["Виконавці", "Повні пари", "Час, с", "Прискорення"],
                          [[r["workers"], r["complete_pairs_or_blocks"], display(r["mean_workflow_s"]),
                            display(r["speedup"])] for r in scale], [0.27, 0.25, 0.24, 0.24], y)
                y = table(fig, "4.10 · Керування", ["Режим", "Пари", "Час, с", "Виконавець-с"],
                          [[r["configuration"], r["complete_pairs_or_blocks"], display(r["mean_workflow_s"]),
                            display(r["mean_worker_s"])] for r in control], [0.34, 0.18, 0.24, 0.24], y)
                y = table(fig, "4.11 · Результати пакетів", ["Конфігурація", "Блоки", "Задачі", "Розв’язано"],
                          [[r["configuration"], r["complete_pairs_or_blocks"], r["task_slots"],
                            r["solved"]] for r in outcomes], [0.37, 0.19, 0.20, 0.24], y)
                y = table(fig, "4.12 · Модельна вартість", ["Конфігурація", "Середня, USD", "До 0,022 USD"],
                          [[r["configuration"], display(r["mean_modeled_usd"], 6),
                            r["packs_within_model_threshold"]] for r in costs], [0.37, 0.31, 0.32], y)
                assert y > 0.04
            fig.text(0.09, 0.040, subtitle, color=MUTED, fontsize=9)
            fig.text(0.91, 0.040, f"{page} / {len(pages)}", ha="right", color=MUTED, fontsize=9)
            pdf.savefig(fig)
            plt.close(fig)


def publish(root, destination, rows, tables, sources):
    if Counter(row["series"] for row in rows if row["accepted"]) != BLOCKS or len(sources) != sum(BLOCKS.values()):
        raise ValueError("Report publication requires the complete reconciled study")
    fully_verified=Counter(row["series"] for row in rows if row["verified"])
    missing_ecs=[row["experiment_id"] for row in rows if row["ecs_metrics_status"]=="missing"]
    terminal_failures=[row["experiment_id"] for row in rows if row["accepted"] and row["workflow_status"]=="FAILED"]
    with TemporaryDirectory(prefix="assemble-", dir=destination) as temporary:
        staging = Path(temporary)
        finance_path = destination / "financial-readback.json"
        if finance_path.is_file():
            finance = json.loads(finance_path.read_bytes())
        else:
            started = min(datetime.fromisoformat(json.loads((path / "terminal.json").read_bytes())["startDate"])
                          for path in sources.values())
            finance = financial_readback(root, started.astimezone(timezone.utc).date().isoformat())
            write_json(staging / finance_path.name, finance)
        raw_archive(staging / "s6-s8-raw.zip", root, rows, sources)
        render(staging, rows, tables, finance)
        for path in staging.iterdir():
            path.replace(destination / path.name)
    products = [path for path in sorted(destination.iterdir()) if path.is_file() and path.name != "manifest.json"]
    write_json(destination / "manifest.json", {"planned_and_reconciled": BLOCKS,
               "fully_verified":dict(fully_verified),"missing_ecs_measurements":missing_ecs,
               "terminal_failures":terminal_failures,
               "artifacts": [{"path": path.name, "sha256": checksum(path.read_bytes())} for path in products]})
