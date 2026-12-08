#!/usr/bin/env python3
"""Render exact KeyCraft prompt strings as content-addressed Ogg Opus."""

import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import wave
from importlib.metadata import version
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit

MODEL = 'en_US-lessac-medium'
MODEL_SHA = '5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f'
CONFIG_SHA = 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0'
PIPER_VERSION = '1.4.2'
ORT_VERSION = '1.24.4'
NOTE_A = re.compile(r'\bEh\b')
SPOKEN_A = 'Ay'
ENCODE = ['-c:a', 'libopus', '-application', 'voip', '-b:a', '24k', '-vbr', 'on', '-f', 'ogg']


def public_attribution() -> str:
    value = json.loads(os.environ.get('KEYCRAFT_LESSAC_CLEARANCE') or 'null')
    if not isinstance(value, dict) or value.get('modelSha256') != MODEL_SHA or value.get('use') != 'public-keycraft-pages-opus':
        raise ValueError('Public Lessac audio requires documented, model-specific distribution clearance')
    reference = value.get('reference')
    credit = value.get('attribution')
    if not isinstance(reference, str) or urlsplit(reference).scheme != 'https' or not urlsplit(reference).hostname:
        raise ValueError('Record the HTTPS reference to the distribution grant in KEYCRAFT_LESSAC_CLEARANCE')
    if not isinstance(credit, str) or not credit.strip() or len(credit) > 2048 or any(ord(ch) < 32 for ch in credit):
        raise ValueError('Record the approved public voice credit in KEYCRAFT_LESSAC_CLEARANCE')
    return credit


def check_file(path: Path, expected: str) -> None:
    with path.open('rb') as source:
        if hashlib.file_digest(source, 'sha256').hexdigest() != expected:
            raise ValueError(f'Unexpected SHA-256 for {path.name}')


def render(model: Path, out: Path, credit: str, texts: list[str]) -> None:
    from piper import PiperVoice

    piper = version('piper-tts')
    onnx = version('onnxruntime')
    if piper != PIPER_VERSION or onnx != ORT_VERSION:
        raise ValueError(f'Render requires piper-tts {PIPER_VERSION} and onnxruntime {ORT_VERSION}')
    if model.name != f'{MODEL}.onnx':
        raise ValueError(f'Expected the pinned {MODEL}.onnx model')
    check_file(model, MODEL_SHA)
    check_file(Path(f'{model}.json'), CONFIG_SHA)
    ffmpeg = subprocess.check_output(['ffmpeg', '-version'], text=True)
    profile = hashlib.sha256(json.dumps({
        'renderer': 1, 'model': MODEL_SHA, 'config': CONFIG_SHA, 'piper': piper, 'onnx': onnx,
        'pronunciation': [NOTE_A.pattern, SPOKEN_A], 'ffmpeg': ffmpeg, 'encoding': ENCODE,
        'synthesis': 'cpu/model-defaults/mono-pcm',
    }, sort_keys=True).encode()).hexdigest()
    if out.exists() or out.is_symlink():
        raise ValueError('Narration output directory must not already exist')
    out.parent.mkdir(parents=True, exist_ok=True)
    started = perf_counter()
    voice = PiperVoice.load(str(model), use_cuda=False)
    model_seconds = perf_counter() - started
    synthesizing = 0.0
    encoding = 0.0
    audio_seconds = 0.0
    total_bytes = 0
    entries = []
    with tempfile.TemporaryDirectory(prefix='.render-', dir=out.parent) as temp:
        stage = Path(temp) / 'voice'
        stage.mkdir()
        for text in sorted(texts):
            started_clip = perf_counter()
            with io.BytesIO() as wav:
                with wave.open(wav, 'wb') as samples:
                    voice.synthesize_wav(NOTE_A.sub(SPOKEN_A, text), samples)
                    frames, rate = samples.getnframes(), samples.getframerate()
                if not frames or not rate:
                    raise ValueError(f'Piper produced no audio for {text!r}')
                audio_seconds += frames / rate
                started_encoder = perf_counter()
                synthesizing += started_encoder - started_clip
                with wav.getbuffer() as pcm:
                    opus = subprocess.run(
                        ['ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', *ENCODE, 'pipe:1'],
                        input=pcm, stdout=subprocess.PIPE, check=True, timeout=15,
                    ).stdout
            if not opus.startswith(b'OggS') or opus[28:36] != b'OpusHead':
                raise ValueError(f'FFmpeg produced invalid Ogg Opus for {text!r}')
            digest = hashlib.sha256(opus).hexdigest()
            clip = stage / f'{digest}.opus'
            if not clip.exists():
                clip.write_bytes(opus)
            entries.append([text, digest, len(opus)])
            total_bytes += len(opus)
            encoding += perf_counter() - started_encoder
        index = {'schema': 1, 'profile': profile, 'attribution': credit, 'totalBytes': total_bytes, 'clips': entries}
        (stage / 'index.json').write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
        stage.rename(out)
    print(json.dumps({
        'clips': len(entries), 'opusBytes': total_bytes, 'audioSeconds': round(audio_seconds, 3),
        'renderSeconds': round(perf_counter() - started, 3), 'modelLoadSeconds': round(model_seconds, 3),
        'synthesisSeconds': round(synthesizing, 3), 'encodingSeconds': round(encoding, 3),
        'profile': profile, 'piper': piper, 'onnxRuntime': onnx, 'ffmpeg': ffmpeg.splitlines()[0],
    }))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', type=Path)
    parser.add_argument('--out', type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--public', action='store_true', help='Require the maintainer distribution clearance record')
    modes.add_argument('--check-clearance', action='store_true', help='Check the clearance record without rendering')
    args = parser.parse_args()
    try:
        credit = public_attribution() if args.public or args.check_clearance else 'Piper Lessac Medium (local evaluation only)'
        if args.check_clearance:
            return
        if not args.model or not args.out:
            parser.error('--model and --out are required to render')
        texts = json.load(sys.stdin)
        if not isinstance(texts, list) or not texts or not all(isinstance(text, str) and text.strip() for text in texts):
            parser.error('stdin must contain a nonempty JSON array of exact prompt strings')
        if len(set(texts)) != len(texts):
            parser.error('stdin contains duplicate prompt strings')
        render(args.model, args.out, credit, texts)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f'KeyCraft narration: {error}\n')


if __name__ == '__main__':
    main()
