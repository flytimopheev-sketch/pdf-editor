#!/bin/bash
# ─────────────────────────────────────────────────────────────────────
# «Редактор PDF»: установка НЕОБЯЗАТЕЛЬНЫХ движков обработки (ROADMAP п. 5).
#
# Ставит python-пакеты (PyMuPDF, pikepdf, RapidOCR) в пользовательский
# профиль (--user) и проверяет системные утилиты qpdf и LibreOffice.
# Без всего этого приложение работает штатно: сжатие выполняется
# встроенным пресетом (pdf-lib), Office-документы открываются, только
# если установлен LibreOffice или MS Office.
#
# Запуск:  ./install-engines.sh   (права root не нужны: pip --user)
# ─────────────────────────────────────────────────────────────────────
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

ok()   { echo "  ✓ $*"; }
warn() { echo "  ✗ $*"; }
hr()   { echo "────────────────────────────────────────────────────────"; }

echo "=== Редактор PDF — установка необязательных движков ==="
hr

# 1. python3 ──────────────────────────────────────────────────────────
if ! command -v python3 >/dev/null 2>&1; then
    warn "python3 не найден — PyMuPDF/pikepdf/RapidOCR установить нельзя."
    echo "    РЕД ОС / RHEL:   sudo dnf install python3"
    echo "    Debian / Ubuntu: sudo apt install python3"
    echo
else
    PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || echo '?')"
    ok "python3 найден (версия $PY_VER): $(command -v python3)"

    # 2. pip ──────────────────────────────────────────────────────────
    if python3 -m pip --version >/dev/null 2>&1; then
        ok "pip доступен: $(python3 -m pip --version | awk '{print $1, $2}')"
        echo
        echo "Ставим python-пакеты в профиль пользователя (--user)…"
        if python3 -m pip install --user -r requirements-optional.txt; then
            ok "python-пакеты установлены"
        elif python3 -m pip install --user --break-system-packages -r requirements-optional.txt; then
            ok "python-пакеты установлены (PEP 668: --break-system-packages)"
        else
            warn "pip не смог установить пакеты (см. сообщения выше)."
            echo "    В РЕД ОС может понадобиться: sudo dnf install python3-pip"
        fi
        echo
        # Проверяем, что реально импортируется
        for mod in fitz pikepdf rapidocr; do
            if python3 -c "import $mod" >/dev/null 2>&1; then
                ok "модуль python3: $mod — доступен"
            else
                warn "модуль python3: $mod — НЕ доступен (приложение обойдётся без него)"
            fi
        done
    else
        warn "pip не найден: python3 -m pip недоступен."
        echo "    РЕД ОС / RHEL:   sudo dnf install python3-pip"
        echo "    Debian / Ubuntu: sudo apt install python3-pip"
    fi
fi

echo
hr

# 3. Системные утилиты: qpdf и LibreOffice ────────────────────────────
if command -v qpdf >/dev/null 2>&1; then
    ok "qpdf: $(qpdf --version 2>/dev/null | head -1) — ($(command -v qpdf))"
else
    warn "qpdf не найден — сжатие/починка PDF пойдут через встроенный пресет."
    echo "    РЕД ОС / RHEL:   sudo dnf install qpdf"
    echo "    Debian / Ubuntu: sudo apt install qpdf"
fi
echo

if command -v soffice >/dev/null 2>&1 || command -v libreoffice >/dev/null 2>&1; then
    ok "LibreOffice найден: $(command -v soffice || command -v libreoffice)"
else
    warn "LibreOffice не найден — импорт Office-документов (Word/Excel/…) работать не будет."
    echo "    РЕД ОС / RHEL:   sudo dnf install libreoffice"
    echo "    Debian / Ubuntu: sudo apt install libreoffice"
fi

echo
hr
echo "Готово. Приложение подхватит движки автоматически при следующем запуске."
echo "Нестандартный интерпретатор можно указать переменной RAPIDOCR_PYTHON,"
echo "например: RAPIDOCR_PYTHON=/home/user/venv/bin/python3 pdf-editor"
