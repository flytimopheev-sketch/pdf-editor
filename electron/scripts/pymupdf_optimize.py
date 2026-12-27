#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Оптимизация PDF через PyMuPDF (fitz) — необязательный движок «Редактора PDF».

Используется main-процессом Electron, когда qpdf недоступен, а PyMuPDF
установлен (см. install-engines.sh / requirements-optional.txt).

Аргументы командной строки:
    pymupdf_optimize.py <вход.pdf> <выход.pdf> [standard|max]

Уровни:
    standard — garbage=4, deflate, clean, deflate_fonts (безопасный ресайкл
               объектов и сжатие потоков);
    max      — то же + deflate_images (доп. сжатие изображений).

Коды выхода:
    0 — успех; 2 — неверные аргументы; 3 — входной файл не найден;
    4 — не установлен PyMuPDF; 5 — не удалось открыть PDF;
    6 — PDF защищён паролем; 7 — ошибка сохранения.

Логи — в stderr (по-русски), чтобы не попадать в полезный вывод.
"""

import os
import sys


def log(message: str) -> None:
    """Лог в stderr (main-процесс читает его только при ошибке)."""
    print(message, file=sys.stderr, flush=True)


def main() -> int:
    argv = sys.argv[1:]
    if len(argv) < 2:
        log("Использование: pymupdf_optimize.py <вход.pdf> <выход.pdf> [standard|max]")
        return 2

    input_path, output_path = argv[0], argv[1]
    level = argv[2] if len(argv) > 2 else "standard"
    if level not in ("standard", "max"):
        log(f"Неизвестный уровень «{level}» — допустимо standard или max")
        return 2

    if not os.path.isfile(input_path):
        log(f"Входной файл не найден: {input_path}")
        return 3

    try:
        import fitz  # PyMuPDF
    except ImportError:
        log("Не установлен PyMuPDF: pip3 install --user pymupdf (см. install-engines.sh)")
        return 4

    try:
        doc = fitz.open(input_path)
    except Exception as exc:  # noqa: BLE001 — сообщение уходит в UI как есть
        log(f"Не удалось открыть PDF: {exc}")
        return 5

    try:
        if doc.needs_pass:
            log("PDF защищён паролем — оптимизация невозможна")
            doc.close()
            return 6

        # garbage=4 — удаление неиспользуемых объектов + дедупликация;
        # clean — чистка потоков содержимого; deflate — сжатие потоков.
        # Сохраняем шифрование как есть (обычно документ без пароля).
        save_kwargs = {
            "garbage": 4,
            "deflate": True,
            "clean": True,
            "deflate_fonts": True,
            "encryption": fitz.PDF_ENCRYPT_KEEP,
        }
        if level == "max":
            save_kwargs["deflate_images"] = True

        doc.save(output_path, **save_kwargs)
        doc.close()
    except Exception as exc:  # noqa: BLE001
        log(f"Ошибка оптимизации/сохранения: {exc}")
        try:
            doc.close()
        except Exception:  # noqa: BLE001
            pass
        return 7

    try:
        before, after = os.path.getsize(input_path), os.path.getsize(output_path)
        log(f"Готово: {before} → {after} байт (уровень {level})")
    except OSError:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
