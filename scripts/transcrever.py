"""Transcreve áudios com o faster-whisper. Lê um JSON {"id", "file"} por linha e responde um JSON por linha."""
import json
import os
import sys

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

from faster_whisper import WhisperModel  # noqa: E402

model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=int(sys.argv[3]), download_root=sys.argv[2])
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    job = json.loads(line)
    try:
        segments, info = model.transcribe(job["file"], beam_size=1, vad_filter=True, condition_on_previous_text=False)
        # Música e ruído costumam gerar trechos de baixa confiança: ficam de fora.
        text = " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.6 and s.avg_logprob > -1 and s.compression_ratio < 2.4)
        out = {"id": job["id"], "text": text, "language": info.language}
    except Exception as error:  # um áudio com defeito não interrompe os demais
        out = {"id": job["id"], "error": str(error)[:200]}
    print(json.dumps(out, ensure_ascii=False), flush=True)
