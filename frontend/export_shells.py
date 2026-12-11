"""Export static HTML shells (index.html & report_local.html) using SlopTotal's Jinja2 templates."""

from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from jinja2 import Environment, FileSystemLoader

from app.analyzer import get_engine_list_rich
from app.routes.web import BAND_INFO, BANDS

root = Path("/app")
env = Environment(loader=FileSystemLoader(str(root / "web" / "templates")), autoescape=True)
engines = get_engine_list_rich()

out_dir = Path("/out")
out_dir.mkdir(parents=True, exist_ok=True)

index_html = env.get_template("index.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
    error="",
)
(out_dir / "index.html").write_text(index_html, encoding="utf-8")

dummy_report = SimpleNamespace(
    id="local",
    engines_total=len(engines),
    created_at=datetime.now(timezone.utc),
    word_count=0,
    source_type="text",
    source="",
    language="other",
    text_excerpt="",
)
report_html = env.get_template("report.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/report/local")),
    report=dummy_report,
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
    notes=[],
)
(out_dir / "report_local.html").write_text(report_html, encoding="utf-8")

polish_html = env.get_template("polish.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/polish")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
)
(out_dir / "polish.html").write_text(polish_html, encoding="utf-8")

guide_html = env.get_template("guide.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/guide")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
)
(out_dir / "guide.html").write_text(guide_html, encoding="utf-8")

download_html = env.get_template("download.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/download")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
)
(out_dir / "download.html").write_text(download_html, encoding="utf-8")

plagiarism_html = env.get_template("plagiarism.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/plagiarism")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
)
(out_dir / "plagiarism.html").write_text(plagiarism_html, encoding="utf-8")

plagiarism_report_html = env.get_template("plagiarism_report.html").render(
    request=SimpleNamespace(url=SimpleNamespace(path="/plagiarism/report")),
    engines=engines,
    engine_count=len(engines),
    bands=BANDS,
    band_info=BAND_INFO,
)
(out_dir / "plagiarism_report.html").write_text(plagiarism_report_html, encoding="utf-8")
print("Exported shells:", len(index_html), len(report_html), len(polish_html), len(guide_html), len(download_html), len(plagiarism_html), len(plagiarism_report_html))
