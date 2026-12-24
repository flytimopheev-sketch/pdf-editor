"use client";

/**
 * Падающие снежинки для новогодней темы (v2.1.6, пдф.txt п.3).
 *
 * Компонент монтируется один раз; активен только когда на <html>
 * стоит класс theme-newyear (следит через MutationObserver).
 * Canvas на весь экран с pointer-events: none — снег не мешает
 * редактированию и не попадает в сохраняемые файлы.
 *
 * Бережность к ресурсам:
 *  - уважает prefers-reduced-motion (одна статичная кадр-сцена);
 *  - останавливает анимацию, когда вкладка скрыта (document.hidden);
 *  - плотность снега зависит от ширины окна (кэп 110 снежинок);
 *  - devicePixelRatio-aware, обработчик resize с дебаунсом.
 */

import { useEffect, useRef } from "react";

interface Flake {
  x: number; // px, текущее
  y: number; // px, текущее
  r: number; // радиус снежинки
  vy: number; // скорость падения px/s
  sway: number; // амплитуда покачивания
  phase: number; // фаза покачивания
  speed: number; // скорость покачивания
  opacity: number;
  soft: boolean; // «мягкая» крупная снежинка с размытием
}

export function SnowfallOverlay() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const docEl = document.documentElement;
    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let active = docEl.classList.contains("theme-newyear");
    let running = false;
    let raf = 0;
    let flakes: Flake[] = [];
    let lastTs = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const rand = (a: number, b: number) => a + Math.random() * (b - a);

    const makeFlake = (w: number, h: number, fromTop: boolean): Flake => {
      const r = rand(1.2, 4.6);
      return {
        x: rand(-10, w + 10),
        y: fromTop ? rand(-30, -5) : rand(0, h),
        r,
        vy: rand(18, 55) * (0.6 + r / 4.6 * 0.7), // крупные падают быстрее
        sway: rand(8, 26),
        phase: rand(0, Math.PI * 2),
        speed: rand(0.4, 1.3),
        opacity: rand(0.35, 0.85),
        soft: r > 3.4,
      };
    };

    const populate = (fromTop: boolean) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const count = Math.max(30, Math.min(110, Math.round(w / 16)));
      flakes = Array.from({ length: count }, () => makeFlake(w, h, fromTop));
    };

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = (dt: number) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.y += f.vy * dt;
        f.phase += f.speed * dt;
        const x = f.x + Math.sin(f.phase) * f.sway;
        ctx.globalAlpha = f.opacity;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
        if (f.soft) {
          ctx.globalAlpha = f.opacity * 0.35;
          ctx.beginPath();
          ctx.arc(x, f.y, f.r * 1.9, 0, Math.PI * 2);
          ctx.fill();
        }
        if (f.y - f.r > h) {
          Object.assign(f, makeFlake(w, h, true));
        }
      }
      ctx.globalAlpha = 1;
    };

    const loop = (ts: number) => {
      if (!running) return;
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;
      drawFrame(dt);
      raf = requestAnimationFrame(loop);
    };

    const start = () => {
      if (running || !active) return;
      if (reducedMotion) {
        // Одна статичная сцена без анимации
        resize();
        populate(false);
        drawFrame(0);
        return;
      }
      running = true;
      lastTs = 0;
      resize();
      populate(false);
      raf = requestAnimationFrame(loop);
    };

    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const onResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (active) {
          stop();
          start();
        }
      }, 150);
    };

    const onVisibility = () => {
      if (!active || reducedMotion) return;
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!running) {
        running = true;
        lastTs = 0;
        raf = requestAnimationFrame(loop);
      }
    };

    const observer = new MutationObserver(() => {
      active = docEl.classList.contains("theme-newyear");
      if (active) start();
      else stop();
    });
    observer.observe(docEl, { attributes: true, attributeFilter: ["class"] });

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);

    if (active) start();

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (resizeTimer) clearTimeout(resizeTimer);
      running = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[35]"
    />
  );
}
