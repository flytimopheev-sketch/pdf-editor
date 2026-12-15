# Contributing — Редактор PDF

Спасибо за интерес к проекту! Ниже — краткий гид, как собрать проект локально и предложить изменения.

## Сборка и запуск (разработка)

```bash
bun install          # зависимости (bun >= 1.2)
bun run dev          # Next.js dev-сервер на http://localhost:3000
bun run lint         # ESLint
bunx tsc --noEmit    # проверка типов
```

## Настольная сборка (РЕД ОС / Linux)

```bash
bash build-electron.sh   # Next.js standalone + Electron-дистрибутив в dist-electron/
python3 build-rpm.py     # RPM-пакет для РЕД ОС 8 (нужен rpmbuild)
```

## Правила

1. **Один PR — одна задача.** Крупные изменения обсуждайте сначала в issue.
2. **Стиль кода:** TypeScript, ESLint (`bun run lint`) и `bunx tsc --noEmit` должны проходить без ошибок.
3. **Коммиты:** короткое сообщение по-русски или на английском, отражающее суть (пример: «фикс undo после закрытия второго документа»).
4. **Без секретов:** не коммитьте токены, ключи, пароли — PR с ними будет отклонён и отозван.
5. **Приватность:** приложение полностью офлайн; не добавляйте зависимости, отправляющие данные наружу (телеметрия, CDN-шрифты и т.п.).
6. **Совместимость:** целевая система — РЕД ОС 8 (glibc 2.28, el8). Учитывайте это при обновлении Electron и системных библиотек.

## Структура проекта

```
src/app/                    страница приложения и API-роуты
src/components/pdf-editor/  toolbar, canvas-viewer, thumbnail-sidebar, save-as-dialog
src/lib/                    pdf-store (zustand + история слоёв), pdf-cache, pdf-utils, OCR-клиент
electron/                   main.js (окно, меню, IPC), preload.js (contextBridge)
mini-services/ocr-service/  OCR-сервис (tesseract.js, rus+eng, полностью офлайн)
rpm/pdf-editor.spec         spec для сборки RPM
build-electron.sh           сборка настольного дистрибутива
build-rpm.py                сборка RPM через rpmbuild
scripts/make-icons.mjs      генерация иконок из логотипа
```

## Что полезно сделать прямо сейчас

Смотрите [ROADMAP.md](ROADMAP.md) — там отмечены приоритеты: хотфиксы, память, размер пакета, интеграция с ОС.
