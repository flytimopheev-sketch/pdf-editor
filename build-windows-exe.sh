#!/bin/bash
# Сборка Windows-версии (п. 8 дорожной карты): NSIS-установщик + portable exe.
# Работает на Windows CI (windows-latest, Git Bash) и на Linux при наличии wine
# не требуется: electron-builder собирает unsigned NSIS-сборки без wine.
set -e

echo "=== Building Редактор PDF Windows package (NSIS + portable) ==="

SCRIPT_DIR="$(cd "$(dirname "$(realpath "$0")")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"
STAGE="$PROJECT_DIR/build/win"
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' "$PROJECT_DIR/package.json" | head -1)"
echo "Версия из package.json: $VERSION"

echo "[1/5] Building Next.js static export (без Node-сервера)..."
API_DIR="$PROJECT_DIR/src/app/api"
API_BAK="$PROJECT_DIR/.api-hidden-for-export"
restore_api() {
  if [ -d "$API_BAK" ]; then
    mv "$API_BAK" "$API_DIR"
  fi
}
trap restore_api EXIT INT TERM
if [ -d "$API_DIR" ]; then
  mv "$API_DIR" "$API_BAK"
fi

BUILD_OK=0
if command -v bun >/dev/null 2>&1; then
  (cd "$PROJECT_DIR" && NEXT_EXPORT=1 bun run build:export) && BUILD_OK=1
elif [ -x /usr/local/bin/bun ]; then
  (cd "$PROJECT_DIR" && NEXT_EXPORT=1 /usr/local/bin/bun run build:export) && BUILD_OK=1
else
  (cd "$PROJECT_DIR" && NEXT_EXPORT=1 npx next build) && BUILD_OK=1
fi
restore_api
trap - EXIT INT TERM

if [ "$BUILD_OK" -ne 1 ] || [ ! -f "$PROJECT_DIR/out/index.html" ]; then
  echo "  ERROR: статическая сборка не удалась (out/index.html не найден)"
  exit 1
fi

echo "[2/5] Staging build/win (раскладка как в tar.gz: app/ + electron/)..."
rm -rf "$STAGE"
mkdir -p "$STAGE/app" "$STAGE/electron" "$STAGE/icons"

# Статический экспорт → app/
cp -r "$PROJECT_DIR/out/." "$STAGE/app/"
rm -rf "$STAGE/app/public" 2>/dev/null || true

# ── OCR-сервис (поиск по сканам) ────────────────────────────────────
# Node-совместимый сервер → app/ocr-service.js; модели tesseract — офлайн-фолбэк.
cp "$PROJECT_DIR/mini-services/ocr-service/node-server.cjs" "$STAGE/app/ocr-service.js"
mkdir -p "$STAGE/app/ocr-data"
cp "$PROJECT_DIR/ocr-data/rus.traineddata" "$STAGE/app/ocr-data/" 2>/dev/null || echo "  WARNING: rus.traineddata не найден"
cp "$PROJECT_DIR/ocr-data/eng.traineddata" "$STAGE/app/ocr-data/" 2>/dev/null || echo "  WARNING: eng.traineddata не найден"
for pkg in tesseract.js tesseract.js-core bmp-js idb-keyval is-electron is-url node-fetch opencollective-postinstall regenerator-runtime tr46; do
  SRC_PKG="$PROJECT_DIR/mini-services/ocr-service/node_modules/$pkg"
  [ -d "$SRC_PKG" ] || SRC_PKG="$PROJECT_DIR/node_modules/$pkg"
  if [ -d "$SRC_PKG" ]; then
    mkdir -p "$STAGE/app/node_modules/$pkg"
    cp -r "$SRC_PKG"/. "$STAGE/app/node_modules/$pkg/"
  else
    echo "  WARNING: пакет $pkg не найден для OCR"
  fi
done

CORE_DIR="$STAGE/app/node_modules/tesseract.js-core"
if [ -d "$CORE_DIR" ]; then
  find "$CORE_DIR" -maxdepth 1 -type f \
    ! -name "tesseract-core-simd-lstm.wasm.js" \
    ! -name "tesseract-core-lstm.wasm.js" \
    ! -name "package.json" \
    -delete 2>/dev/null || true
fi

find "$STAGE/app" -name "*.map" -type f -delete 2>/dev/null || true

# Electron-слой: ВСЕ JS-модули (main, preload, engines — см. фикс 2.2.1) + скрипты движков
for jsf in "$PROJECT_DIR/electron/"*.js; do
  [ -f "$jsf" ] && cp "$jsf" "$STAGE/electron/"
done
if [ -d "$PROJECT_DIR/electron/scripts" ]; then
  mkdir -p "$STAGE/electron/scripts"
  cp "$PROJECT_DIR/electron/scripts/"*.py "$STAGE/electron/scripts/" 2>/dev/null || true
fi
# Python-воркер RapidOCR рядом с ocr-service.js (опциональный движок OCR)
[ -f "$PROJECT_DIR/mini-services/ocr-service/rapidocr_worker.py" ] && \
  cp "$PROJECT_DIR/mini-services/ocr-service/rapidocr_worker.py" "$STAGE/app/"

# Опциональные python-движки: файл зависимостей + скрипт установки (документация)
cp "$PROJECT_DIR/requirements-optional.txt" "$STAGE/" 2>/dev/null || true
cp "$PROJECT_DIR/install-engines.sh" "$STAGE/" 2>/dev/null || true

# Иконка для electron-builder (PNG 512x512 → ICO конвертируется автоматически)
cp "$PROJECT_DIR/public/app-icon.png" "$STAGE/icons/icon.png"

echo "[3/5] Минимальный package.json для electron-builder..."
cat > "$STAGE/package.json" << PKG
{
  "name": "pdf-editor",
  "productName": "PDF Editor",
  "version": "$VERSION",
  "description": "Редактор PDF — настольный редактор PDF-документов для РЕД ОС",
  "main": "electron/main.js",
  "license": "MIT",
  "author": "flytimopheev-sketch",
  "devDependencies": {
    "electron": "45.7.0"
  }
}
PKG

echo "[4/5] electron-builder: NSIS + portable (x64)..."
EB_BIN="$PROJECT_DIR/node_modules/.bin/electron-builder"
if [ ! -x "$EB_BIN" ] && [ -f "$EB_BIN" ]; then :; fi
if [ ! -f "$EB_BIN" ]; then
  echo "  ERROR: electron-builder не найден в node_modules (bun install?)"
  exit 1
fi
# Вывод кладём в release-win/ (конфиг: directories.output = ../../release-win)
(cd "$STAGE" && "$EB_BIN" --win nsis portable --x64 --config "$PROJECT_DIR/electron-builder.yml")

echo "[5/5] Готово. Артефакты в release-win/:"
ls -la "$PROJECT_DIR/release-win/" || true
