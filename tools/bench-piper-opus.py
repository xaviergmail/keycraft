#!/usr/bin/env python3
"""Time a JSON list of narration prompts with Piper and FFmpeg/libopus."""

import argparse
import io
import json
import re
import subprocess
import sys
import wave
from importlib.metadata import version
from pathlib import Path
from time import perf_counter

from piper import PiperVoice

OPUS_KBPS = 24
NOTE_A = re.compile(r'\bEh\b')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()

    texts = json.load(sys.stdin)
    if not isinstance(texts, list) or not texts or not all(isinstance(text, str) and text.strip() for text in texts):
        parser.error('stdin must contain a non-empty JSON array of prompt strings')
    args.out.mkdir(parents=True)
    ffmpeg = subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0]
    encode = ['ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0',
              '-c:a', 'libopus', '-application', 'voip', '-b:a', f'{OPUS_KBPS}k', '-vbr', 'on', '-f', 'ogg']

    start = perf_counter()
    voice = PiperVoice.load(str(args.model), use_cuda=False)
    render_start = perf_counter()
    synthesis_seconds = 0.0
    encoding_seconds = 0.0
    audio_seconds = 0.0
    opus_bytes = 0
    for index, text in enumerate(texts, start=1):
        synth_start = perf_counter()
        with io.BytesIO() as wav:
            with wave.open(wav, 'wb') as samples:
                # KeyCraft uses "Eh" to spell the letter A for Kokoro, not Piper.
                voice.synthesize_wav(NOTE_A.sub('Ay', text), samples)
                frames = samples.getnframes()
                rate = samples.getframerate()
            if not frames:
                raise ValueError(f'Piper returned no audio for clip {index}')
            audio_seconds += frames / rate
            encode_start = perf_counter()
            synthesis_seconds += encode_start - synth_start
            clip = args.out / f'{index:04d}.opus'
            with wav.getbuffer() as pcm:
                subprocess.run([*encode, str(clip)], input=pcm, check=True)
            encoding_seconds += perf_counter() - encode_start
        size = clip.stat().st_size
        if not size:
            raise ValueError(f'FFmpeg returned an empty Opus file for clip {index}')
        opus_bytes += size

    elapsed = perf_counter() - render_start
    print(json.dumps({
        'model': args.model.stem,
        'piperVersion': version('piper-tts'),
        'onnxRuntimeVersion': version('onnxruntime'),
        'ffmpegVersion': ffmpeg,
        'opusTargetKbps': OPUS_KBPS,
        'clips': len(texts),
        'clipsPerSecond': round(len(texts) / elapsed, 2),
        'modelLoadSeconds': round(render_start - start, 3),
        'renderSeconds': round(elapsed, 3),
        'synthesisSeconds': round(synthesis_seconds, 3),
        'encodingSeconds': round(encoding_seconds, 3),
        'audioSeconds': round(audio_seconds, 3),
        'opusBytes': opus_bytes,
    }))


if __name__ == '__main__':
    main()
