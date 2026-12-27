#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
RapidOCR-воркер для OCR mini-service (дочерний python-процесс).

Постоянный процесс: один раз инициализирует движок RapidOCR (PP-OCR ONNX
модели через ONNX Runtime CPU), дальше обслуживает запросы через stdin/stdout.
Инициализация и первая инференция — самые дорогие операции, поэтому воркер
живёт всё время работы сервиса и выгружается только после простоя (10 минут)
или при падении.

ПРОТОКОЛ (JSON-строки, одна строка = одно сообщение):

  stdout при старте (ровно одна строка):
    {"event": "ready", "model": "<описание моделей>"}
    {"event": "fatal", "error": "<причина>"}          — после неё процесс завершается

  stdin — запрос:
    {"image": "<base64 png/jpg>", "id": <любое>}
    (допускается dataURL — префикс data:image/...;base64, срезается)

  stdout — ответ (ровно одна строка на каждый запрос):
    {"id": N, "ok": true,  "words": [{text, x0, y0, x1, y1, confidence}], "text": "..."}
    {"id": N, "ok": false, "error": "..."}

Соглашения по полям words (обратная совместимость с tesseract.js):
  - text: строка слова;
  - x0/y0/x1/y1: int, рамка слова (4-угольник PP-OCR [[x,y]×4] сжимается до
    прямоугольника x0=min(x), y0=min(y), x1=max(x), y1=max(y));
  - confidence: float 0..100 — RapidOCR отдаёт 0..1, приводим к шкале
    tesseract.js (0..100).

text — текст строк в порядке возврата движком, строки через "\\n".

Переменные окружения:
  RAPIDOCR_THREADS — ограничение потоков ONNX Runtime (intra_op), по умолчанию
                     2; "0" — не ограничивать (все ядра).

Модели: основной вариант — rec PP-OCRv5 (cyrillic dict: кириллица + латиница +
цифры, rus+eng); det/cls берутся из комплекта пакета rapidocr. Если предпочитаемая
rec-модель недоступна (нет сети при самом первом запуске rapidocr, старая версия
пакета) — откат на дефолтную конфигурацию установленного пакета. Если недоступен
и он — {"event":"fatal"} и выход: сервис-родитель уйдёт на tesseract.js.
"""

import base64
import json
import os
import sys
import struct
import zlib

# stdout занят протоколом — весь «шум» (логи rapidocr/onnxruntime, случайные
# print библиотек) уводим на stderr, чтобы не ломать JSON-строки.
_REAL_STDOUT = sys.stdout
try:
    sys.stdout = sys.stderr
except Exception:
    pass


def _log(msg: str) -> None:
    try:
        # Без префикса: сервис-родитель помечает строки stderr сам,
        # а при standalone-запуске сообщения и так читаемы.
        print(msg, file=sys.stderr, flush=True)
    except Exception:
        pass


def _emit(obj: dict) -> None:
    """Пишет одну JSON-строку в протокол; при закрытом stdout — тихий выход."""
    try:
        _REAL_STDOUT.write(json.dumps(obj, ensure_ascii=False) + "\n")
        _REAL_STDOUT.flush()
    except (BrokenPipeError, OSError, ValueError):
        raise SystemExit(0)


def _threads_limit() -> int:
    try:
        return int(os.environ.get("RAPIDOCR_THREADS", "2") or "0")
    except ValueError:
        return 2


def _make_engine():
    """Инициализация RapidOCR; возвращает (engine, описание моделей)."""
    from rapidocr import RapidOCR

    params = {}
    threads = _threads_limit()
    if threads > 0:
        # Ограничение потоков onnxruntime (см. config.yaml пакета rapidocr)
        params["EngineConfig.onnxruntime.intra_op_num_threads"] = threads

    # Предпочитаемая конфигурация: rec PP-OCRv5 с кириллическим словарём
    # (rus + eng + цифры). Модель скачивается при самом первом запуске и
    # кешируется рядом с моделями пакета; det/cls — bundled пакета.
    try:
        from rapidocr import OCRVersion, LangRec, ModelType

        engine = RapidOCR(params={
            **params,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
            "Rec.lang_type": LangRec.CYRILLIC,
            "Rec.model_type": ModelType.MOBILE,
        })
        desc = "PP-OCRv5 cyrillic rec (rus+eng)"
        return engine, desc
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 — любой сбой инициализации не фатален здесь
        _log(f"предпочитаемые модели недоступны ({exc}); откат на дефолтные")

    engine = RapidOCR(params=params if params else None)
    return engine, "default bundled models"


def _tiny_png(width: int = 64, height: int = 32) -> bytes:
    """Минимальный белый PNG без внешних зависимостей (для прогрева)."""
    raw = b"".join(b"\x00" + b"\xff" * (width * 3) for _ in range(height))

    def chunk(tag: bytes, data: bytes) -> bytes:
        body = tag + data
        return (struct.pack(">I", len(data)) + body +
                struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) +
            chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def _extract(res) -> tuple:
    """RapidOCROutput → (words, text). Возвращает пустые списки на пустой результат."""
    words = []

    line_boxes = getattr(res, "boxes", None)
    txts = getattr(res, "txts", None)
    scores = getattr(res, "scores", None)
    word_results = getattr(res, "word_results", None) or ()

    if word_results:
        # return_word_box=True: кортеж строк, внутри — кортежи слов
        # (word_text, score, box_4pt или None)
        for line_words in word_results:
            for item in line_words:
                try:
                    wtext, score, box = item
                except (TypeError, ValueError):
                    continue
                if not wtext or box is None:
                    continue
                try:
                    xs = [int(p[0]) for p in box]
                    ys = [int(p[1]) for p in box]
                except (TypeError, ValueError):
                    continue
                words.append({
                    "text": str(wtext),
                    "x0": min(xs), "y0": min(ys),
                    "x1": max(xs), "y1": max(ys),
                    "confidence": round(float(score) * 100.0, 2),
                })
    elif line_boxes is not None and txts:
        # Запасной путь: словесная разметка недоступна — отдаём строки как «слова»
        for i, txt in enumerate(txts):
            if not txt or i >= len(line_boxes):
                continue
            box = line_boxes[i]
            try:
                xs = [int(p[0]) for p in box]
                ys = [int(p[1]) for p in box]
            except (TypeError, ValueError):
                continue
            score = scores[i] if scores and i < len(scores) else 0.0
            words.append({
                "text": str(txt),
                "x0": min(xs), "y0": min(ys),
                "x1": max(xs), "y1": max(ys),
                "confidence": round(float(score) * 100.0, 2),
            })

    if txts:
        text = "\n".join(str(t) for t in txts if t)
    else:
        text = "\n".join(w["text"] for w in words)

    return words, text


def main() -> int:
    try:
        engine, model_desc = _make_engine()
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        _log(f"fatal: инициализация RapidOCR не удалась: {exc}")
        _emit({"event": "fatal", "error": f"RapidOCR init failed: {exc}"})
        return 1

    _emit({"event": "ready", "model": model_desc})
    _log(f"готов, модели: {model_desc}")

    # Прогрев: первая инференция компилирует графы и занимает секунды,
    # делаем её на пустой картинке, чтобы первый реальный запрос был быстрым.
    try:
        engine(_tiny_png())
        _log("прогрев выполнен")
    except Exception as exc:  # noqa: BLE001
        _log(f"прогрев пропущен: {exc}")

    # Цикл запросов: readline → EOF выход 0; сбой одного запроса не убивает процесс.
    while True:
        try:
            line = sys.stdin.readline()
        except (OSError, ValueError):
            break
        if not line:  # EOF
            break
        line = line.strip()
        if not line:
            continue

        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            img_b64 = req.get("image") or ""
            if img_b64.startswith("data:"):
                img_b64 = img_b64.split(",", 1)[1] if "," in img_b64 else ""
            img_bytes = base64.b64decode(img_b64)
            if not img_bytes:
                raise ValueError("пустое изображение")
            res = engine(img_bytes, return_word_box=True)
            words, text = _extract(res)
            _emit({"id": rid, "ok": True, "words": words, "text": text})
        except SystemExit:
            raise
        except Exception as exc:  # noqa: BLE001 — плохой запрос не должен убивать воркер
            _log(f"ошибка обработки запроса: {exc}")
            try:
                _emit({"id": rid, "ok": False, "error": str(exc)})
            except SystemExit:
                raise
            except Exception:  # noqa: BLE001
                break

    _log("stdin закрыт, воркер завершается")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except BrokenPipeError:
        sys.exit(0)
    except Exception as exc:  # noqa: BLE001
        _log(f"fatal: {exc}")
        try:
            _emit({"event": "fatal", "error": str(exc)})
        except SystemExit:
            raise
        except Exception:  # noqa: BLE001
            pass
        sys.exit(1)
