"use client";

/**
 * Падающие снежинки для новогодней темы (v2.1.6, пдф.txt п.3;
 * v2.1.7, пдф.txt п.3 — «снежинки плохо видны»).
 *
 * v2.1.7: снежинки перерисованы. Раньше это были простые белые кружки —
 * на белой странице и светлом интерфейсе они почти невидимы. Теперь:
 *  - каждая снежинка — заранее отрисованный спрайт (canvas offscreen):
 *    у крупных — настоящий шестилучевой кристалл, у мелких — мягкий шарик;
 *  - спрайты имеют светло-сизую окантовку и лёгкое свечение — снег виден
 *    и на белом, и на тёмном фоне;
 *  - кристаллы медленно вращаются, падение с покачиванием сохранено.
 *
 * Компонент монтируется один раз; активен только когда на <html>
 * стоит класс theme-newyear (следит через MutationObserver).
 * Canvas на весь экран с pointer-events: none — снег не мешает
 * редактированию и не попадает в сохраняемые файлы.
 *
 * Бережность к ресурсам:
 *  - уважает prefers-reduced-motion (один статичный кадр-сцена);
 *  - останавливает анимацию, когда вкладка скрыта (document.hidden);
 *  - плотность снега зависит от ширины окна (кэп 110 снежинок);
 *  - спрайты рисуются один раз (никаких shadowBlur в цикле кадров);
 *  - devicePixelRatio-aware, обработчик resize с дебаунсом.
 */

import { useEffect, useRef } from "react";

interface Flake {
  x: number; // px, текущее
  y: number; // px, текущее
  r: number; // радиус снежинки (половина размера спрайта)
  vy: number; // скорость падения px/s
  sway: number; // амплитуда покачивания
  phase: number; // фаза покачивания
  speed: number; // скорость покачивания
  spin: number; // скорость вращения рад/с (только кристаллы)
  angle: number; // текущий угол вращения
  opacity: number;
  crystal: boolean; // крупная снежинка-кристалл (6 лучей)
}

/** Нарисовать спрайт снежинки-кристалла: 6 лучей с отростками.
 *  Белая сердцевина + светло-сизая окантовка — видно на любом фоне. */
function drawCrystal(ctx: CanvasRenderingContext2D, size: number): void {
  const c = size / 2;
  // Мягкое свечение под снежинкой
  const glow = ctx.createRadialGradient(c, c, size * 0.1, c, c, c);
  glow.addColorStop(0, "rgba(255, 255, 255, 0.55)");
  glow.addColorStop(0.55, "rgba(226, 240, 250, 0.28)");
  glow.addColorStop(1, "rgba(226, 240, 250, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  const drawArms = (stroke: string, width: number, len: number, branch: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      const dx = Math.cos(a) * len;
      const dy = Math.sin(a) * len;
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.lineTo(c + dx, c + dy);
      ctx.stroke();
      // боковые отростки — «ёлочкой» на каждом луче
      const bx = Math.cos(a) * len * 0.55;
      const by = Math.sin(a) * len * 0.55;
      for (const sign of [-1, 1]) {
        const ba = a + sign * Math.PI / 3.2;
        ctx.beginPath();
        ctx.moveTo(c + bx, c + by);
        ctx.lineTo(c + bx + Math.cos(ba) * branch, c + by + Math.sin(ba) * branch);
        ctx.stroke();
      }
      // «бусина» на конце луча
      ctx.beginPath();
      ctx.arc(c + dx, c + dy, width * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = stroke;
      ctx.fill();
    }
  };

  // Сначала сизая подложка (контраст), поверх — белые лучи
  drawArms("rgba(148, 176, 199, 0.85)", size * 0.075, c * 0.78, c * 0.2);
  drawArms("rgba(255, 255, 255, 0.98)", size * 0.055, c * 0.72, c * 0.17);

  // Центральный блик
  ctx.beginPath();
  ctx.arc(c, c, size * 0.09, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
}

/** Спрайт мягкой круглой снежинки: белое ядро + сизый ободок + свечение */
function drawSoft(ctx: CanvasRenderingContext2D, size: number): void {
  const c = size / 2;
  const glow = ctx.createRadialGradient(c, c, size * 0.08, c, c, c);
  glow.addColorStop(0, "rgba(255, 255, 255, 0.9)");
  glow.addColorStop(0.45, "rgba(255, 255, 255, 0.38)");
  glow.addColorStop(0.72, "rgba(210, 228, 242, 0.22)");
  glow.addColorStop(1, "rgba(210, 228, 242, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  // Сизый ободок для контраста на белом фоне
  ctx.beginPath();
  ctx.arc(c, c, size * 0.2, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(148, 176, 199, 0.75)";
  ctx.lineWidth = size * 0.05;
  ctx.stroke();

  // Ядро
  ctx.beginPath();
  ctx.arc(c, c, size * 0.13, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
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

    // Спрайты: 0 — круглый (мелкие), 1 — кристалл (крупные)
    const spriteSoft = document.createElement("canvas");
    const spriteCrystal = document.createElement("canvas");
    const SPRITE_SOFT = 44;
    const SPRITE_CRYSTAL = 76;
    spriteSoft.width = SPRITE_SOFT;
    spriteSoft.height = SPRITE_SOFT;
    spriteCrystal.width = SPRITE_CRYSTAL;
    spriteCrystal.height = SPRITE_CRYSTAL;
    {
      const sctx = spriteSoft.getContext("2d");
      const cctx = spriteCrystal.getContext("2d");
      if (sctx) drawSoft(sctx, SPRITE_SOFT);
      if (cctx) drawCrystal(cctx, SPRITE_CRYSTAL);
    }

    const rand = (a: number, b: number) => a + Math.random() * (b - a);

    const makeFlake = (w: number, h: number, fromTop: boolean): Flake => {
      const crystal = Math.random() < 0.34; // ~треть снежинок — крупные кристаллы
      const r = crystal ? rand(9, 15) : rand(2.2, 6.2);
      return {
        x: rand(-14, w + 14),
        y: fromTop ? rand(-40, -10) : rand(0, h),
        r,
        vy: rand(16, 50) * (0.55 + r / 15 * 0.75), // крупные падают быстрее
        sway: rand(8, 26),
        phase: rand(0, Math.PI * 2),
        speed: rand(0.4, 1.3),
        spin: rand(-0.9, 0.9),
        angle: rand(0, Math.PI * 2),
        opacity: crystal ? rand(0.75, 0.98) : rand(0.55, 0.95),
        crystal,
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

    const drawSprite = (f: Flake, x: number, y: number) => {
      const sprite = f.crystal ? spriteCrystal : spriteSoft;
      const size = f.crystal ? f.r * 2.4 : f.r * 6.5;
      ctx.globalAlpha = f.opacity;
      if (f.crystal && f.spin !== 0) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(f.angle);
        ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
        ctx.restore();
      } else {
        ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
      }
    };

    const drawFrame = (dt: number) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.y += f.vy * dt;
        f.phase += f.speed * dt;
        f.angle += f.spin * dt;
        const x = f.x + Math.sin(f.phase) * f.sway;
        drawSprite(f, x, f.y);
        if (f.y - f.r * 3 > h) {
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
