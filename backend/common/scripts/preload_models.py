import os
from pathlib import Path

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HOME", str(Path(__file__).resolve().parents[1] / "models"))
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

from transformers import (
    AutoConfig,
    AutoModel,
    AutoModelForSequenceClassification,
    AutoTokenizer,
    GPT2LMHeadModel,
    GPT2TokenizerFast,
)

CLASSIFIERS = [
    "roberta-base-openai-detector",
    "Hello-SimpleAI/chatgpt-detector-roberta",
    "hyunseoki/ReMoDetect-deberta",
    "fakespot-ai/roberta-base-ai-text-detection-v1",
    "MayZhou/e5-small-lora-ai-generated-detector",
    "Oxidane/tmr-ai-text-detector",
    "ShantanuT01/BERT-tiny-RAID",
    "yibo365/paperpass-v3",
    "ronghua/xiaoyu-chinese-ai-detect",
    "AnxForever/chinese-ai-detector-bert",
    "yuchuantian/AIGC_detector_zhv3",
]


def main() -> None:
    Path(os.environ["HF_HOME"]).mkdir(parents=True, exist_ok=True)

    print("[1/15] gpt2-medium...", flush=True)
    GPT2TokenizerFast.from_pretrained("gpt2-medium")
    GPT2LMHeadModel.from_pretrained("gpt2-medium")

    print("[2/15] distilgpt2...", flush=True)
    GPT2TokenizerFast.from_pretrained("distilgpt2")
    GPT2LMHeadModel.from_pretrained("distilgpt2")

    idx = 3
    for repo_id in CLASSIFIERS:
        print(f"[{idx}/15] {repo_id}...", flush=True)
        AutoTokenizer.from_pretrained(repo_id)
        AutoModelForSequenceClassification.from_pretrained(repo_id)
        idx += 1

    print("[14/15] desklib/ai-text-detector-v1.01...", flush=True)
    AutoTokenizer.from_pretrained("desklib/ai-text-detector-v1.01")
    AutoConfig.from_pretrained("desklib/ai-text-detector-v1.01")
    AutoModel.from_pretrained("desklib/ai-text-detector-v1.01")

    print("[15/15] SuperAnnotate/ai-detector-low-fpr...", flush=True)
    AutoConfig.from_pretrained("FacebookAI/roberta-large")
    AutoTokenizer.from_pretrained("FacebookAI/roberta-large")
    from app.engines.classifier_superannotate import _SuperAnnotateDetector

    _SuperAnnotateDetector.from_pretrained(
        "SuperAnnotate/ai-detector-low-fpr",
        config=AutoConfig.from_pretrained("FacebookAI/roberta-large"),
    )

    print("All 15 models downloaded successfully.", flush=True)


if __name__ == "__main__":
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    main()
