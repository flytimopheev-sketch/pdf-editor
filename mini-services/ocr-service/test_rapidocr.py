#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Dev-утилита для проверки цепочки RapidOCR БЕЗ HTTP-сервиса (порт 3011 не нужен).

Что делает:
  1. Рендерит контрольное изображение /tmp/ocr-test.png ("Тест OCR 12345",
     чёрное на белом, ~40px) через Pillow — Pillow нужен только здесь, не воркеру.
  2. Спавнит rapidocr_worker.py, отправляет изображение по протоколу
    (stdin JSON-строки) и печатает ответы (stdout JSON-строки).

Запуск:  python3 mini-services/ocr-service/test_rapidocr.py
"""

import base64
import json
import subprocess
import sys
from pathlib import Path

TEST_PNG = Path("/tmp/ocr-test.png")
TEXT = "Тест OCR 12345"


def render_test_image() -> Path:
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (400, 120), "white")
    draw = ImageDraw.Draw(img)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 40)
    draw.text((20, 35), TEXT, fill="black", font=font)
    img.save(TEST_PNG)
    return TEST_PNG


def main() -> int:
    image_path = render_test_image()
    print(f"[test] контрольное изображение: {image_path}")

    worker_py = Path(__file__).resolve().parent / "rapidocr_worker.py"
    proc = subprocess.Popen(
        [sys.executable, str(worker_py)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
    )
    try:
        image_b64 = base64.b64encode(image_path.read_bytes()).decode()
        for rid, payload in ((1, image_b64), (2, "!!!не-base64!!!")):
            proc.stdin.write(json.dumps({"image": payload, "id": rid}) + "\n")
            proc.stdin.flush()
            # воркер сначала присылает {"event": "ready"} — служебные строки
            # без "id" пропускаем, ждём ответ на конкретный запрос
            while True:
                reply = json.loads(proc.stdout.readline())
                if "id" in reply:
                    break
            print(f"[test] ответ {rid}: " + json.dumps(reply, ensure_ascii=False)[:400])
            if rid == 1:
                ok = reply.get("ok") and any("Тест" in w["text"] for w in reply.get("words", []))
                texts = " | ".join(w["text"] for w in reply.get("words", []))
                conf = [w["confidence"] for w in reply.get("words", [])]
                print(f"[test] слова: {texts}; confidence: {conf}")
                if not ok:
                    print("[test] ПРОВАЛ: 'Тест' не распознан")
                    return 1
        print("[test] ОК: rapidocr_worker.py отвечает по протоколу")
        return 0
    finally:
        proc.stdin.close()
        proc.wait(timeout=30)


if __name__ == "__main__":
    sys.exit(main())
