# Замеры памяти (ROADMAP п. 18)

Методика контроля потребления памяти «Редактора PDF» на РЕД ОС.

## 1. Встроенное окно диагностики (Electron)

Меню: **Справка → Память (диагностика)**. Показывает:

- `RSS / heap / external / arrayBuffers` main-процесса;
- `app.getAppMetrics()` — по каждому процессу (renderer, GPU, OCR-воркер
  через `ELECTRON_RUN_AS_NODE`): working set и JS heap.

## 2. Внешние замеры

```bash
# Сводка по процессам приложения (RSS, КБ)
ps -eo pid,rss,args | grep -E 'electron|ocr|server.js' | grep -v grep

# Размер дерево-кэша страниц на диске не учитывается — всё в RAM; смотреть:
du -xh --max-depth=2 /opt/pdf-editor | sort -h
```

## 3. Что ожидать (п. 15/17 после оптимизаций)

| Компонент | Лимит | Где |
|---|---|---|
| Кэш страниц (ImageBitmap, LRU) | ~160 МБ | `pdf-cache.ts` MAX_CACHE_BYTES |
| Кэш миниатюр (LRU по байтам) | ~48 МБ | `thumbnail-sidebar.tsx` THUMB_CACHE_BYTES |
| Бюджет истории (уникальные байты документов) | ~320 МБ | `pdf-store.ts` HISTORY_BYTES_LIMIT |
| OCR-воркер | поднимается по первому запросу, выгружается после 10 мин простоя | `ocr-service` WORKER_IDLE_MS |

## 4. Регрессия

Если суммарный RSS растёт при листании одного и того же документа:

1. Проверить, что `invalidatePageCache('primary')` вызывается при каждой
   замене байтов документа (см. `pdf-store.ts`: loadPdf, deletePages,
   appendPdfFiles, appendImagesAsPages, rebuildPrimaryDoc, дублирование/обрезка).
2. Проверить `trimHistoryBudget()` после undo/redo (п. 17).
3. Замерить: окно диагностики → «Обновить» до/после листания.
