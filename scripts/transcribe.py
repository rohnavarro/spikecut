#!/usr/bin/env python3
"""Word-by-word transcript with faster-whisper, on the CPU. Prints [{"w": "word", "s": start_ms, "e": end_ms}, ...].

Usage: python3 scripts/transcribe.py video-or-audio > words.json
Settings (environment): WHISPER_MODEL (default "turbo"; "small" is lighter but invents words over game audio), WHISPER_LANGUAGE (default: detected), WHISPER_THREADS (default 4).
"""
import json
import os
import sys

from faster_whisper import WhisperModel

model = WhisperModel(os.environ.get("WHISPER_MODEL") or "turbo", device="cpu", compute_type="int8", cpu_threads=int(os.environ.get("WHISPER_THREADS") or 4))
# condition_on_previous_text=False: on long streams, one bad guess would otherwise repeat itself for minutes
segments, _ = model.transcribe(sys.argv[1], language=os.environ.get("WHISPER_LANGUAGE") or None, word_timestamps=True, vad_filter=True, condition_on_previous_text=False)
json.dump([{"w": w.word.strip(), "s": round(w.start * 1000), "e": round(w.end * 1000)} for s in segments for w in s.words or []], sys.stdout, ensure_ascii=False)
