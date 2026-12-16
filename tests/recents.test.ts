/**
 * Тесты логики «Недавних документов» (v2.1.0): дедупликация, лимит,
 * порядок (свежие первыми). Чистая функция mergeRecent.
 */
import { describe, it, expect } from "bun:test";
import { mergeRecent, MAX_RECENTS, type RecentItem } from "../src/lib/recents";

const item = (path: string, name?: string): RecentItem => ({
  path,
  name: name ?? (path.split("/").pop() || path),
  time: 0,
});

describe("recents: mergeRecent", () => {
  it("добавляет документ первым", () => {
    const list = mergeRecent([item("/a/старый.pdf")], item("/b/новый.pdf"));
    expect(list[0].path).toBe("/b/новый.pdf");
    expect(list.length).toBe(2);
  });

  it("дедупликация по пути: повторное открытие поднимает файл наверх", () => {
    const list = mergeRecent(
      [item("/a/док.pdf"), item("/b/другой.pdf")],
      item("/a/док.pdf"),
    );
    expect(list.length).toBe(2);
    expect(list[0].path).toBe("/a/док.pdf");
    expect(list[1].path).toBe("/b/другой.pdf");
  });

  it("лимит списка: максимум MAX_RECENTS", () => {
    let list: RecentItem[] = [];
    for (let i = 0; i < MAX_RECENTS + 5; i++) {
      list = mergeRecent(list, item(`/dir/file-${i}.pdf`));
    }
    expect(list.length).toBe(MAX_RECENTS);
    // самый свежий первым, самые старые вытеснены
    expect(list[0].path).toBe(`/dir/file-${MAX_RECENTS + 4}.pdf`);
    expect(list[list.length - 1].path).toBe(`/dir/file-5.pdf`);
  });

  it("веб-режим: ключ дедупликации — имя файла (без пути)", () => {
    const list = mergeRecent(
      [{ name: "документ.pdf", time: 1 }],
      { name: "документ.pdf" },
    );
    expect(list.length).toBe(1);
    expect(list[0].name).toBe("документ.pdf");
  });

  it("время записи обновляется", () => {
    const old = { path: "/a/x.pdf", name: "x.pdf", time: 1000 };
    const list = mergeRecent([old], item("/a/x.pdf"));
    expect(list[0].time).toBeGreaterThan(0);
  });
});
