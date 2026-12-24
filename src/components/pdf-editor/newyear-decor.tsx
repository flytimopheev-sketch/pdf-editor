"use client";

/**
 * Новогодние украшения (v2.1.6, пдф.txt п.3).
 *
 * NewYearDecor — плоская векторная сценка: ёлочка с гирляндой и звездой,
 * подарки, Дед Мороз с мешком и снежинки. Показывается в приветственном
 * экране, когда активна тема «Новогодняя».
 *
 * useNewYearTheme() — подписка на класс theme-newyear у <html>
 * (MutationObserver): тема применяется и снимается без перезагрузки.
 *
 * Всё — инлайн-SVG без растровых ассетов: чётко на любом DPI, ноль
 * нагрузки на бандл, никаких сетевых запросов (приложение офлайн).
 */

import { useEffect, useState } from "react";

export function useNewYearTheme(): boolean {
  const [isNewYear, setIsNewYear] = useState(false);

  useEffect(() => {
    const docEl = document.documentElement;
    const sync = () => setIsNewYear(docEl.classList.contains("theme-newyear"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(docEl, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return isNewYear;
}

/** Снежинка: 6 лучей из трёх повёрнутых линий */
function Snowflake({ x, y, s, o = 0.85 }: { x: number; y: number; s: number; o?: number }) {
  return (
    <g transform={`translate(${x} ${y})`} stroke="#ffffff" strokeWidth={1.4} opacity={o} strokeLinecap="round">
      <line x1={-s} y1={0} x2={s} y2={0} />
      <line x1={0} y1={-s} x2={0} y2={s} />
      <line x1={-s * 0.7} y1={-s * 0.7} x2={s * 0.7} y2={s * 0.7} />
      <line x1={-s * 0.7} y1={s * 0.7} x2={s * 0.7} y2={-s * 0.7} />
      <circle cx={0} cy={0} r={s * 0.22} fill="#ffffff" stroke="none" />
    </g>
  );
}

export function NewYearDecor({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 340 190"
      className={className}
      role="img"
      aria-label="Новогодняя сценка: ёлочка, подарки и Дед Мороз"
    >
      <defs>
        <linearGradient id="ny-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#eff6fb" />
          <stop offset="100%" stopColor="#f8fafb" />
        </linearGradient>
        <linearGradient id="ny-snow-ground" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#e3eef5" />
        </linearGradient>
        <linearGradient id="ny-tree" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22c55e" />
          <stop offset="100%" stopColor="#15803d" />
        </linearGradient>
        <linearGradient id="ny-coat" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e03030" />
          <stop offset="100%" stopColor="#b91c1c" />
        </linearGradient>
      </defs>

      {/* Небо и сугробы */}
      <rect x="0" y="0" width="340" height="190" rx="14" fill="url(#ny-sky)" />
      <ellipse cx="90" cy="178" rx="120" ry="26" fill="url(#ny-snow-ground)" />
      <ellipse cx="265" cy="182" rx="130" ry="24" fill="url(#ny-snow-ground)" />
      <ellipse cx="170" cy="186" rx="150" ry="18" fill="#ffffff" opacity="0.85" />

      {/* Снежинки */}
      <Snowflake x={36} y={34} s={7} />
      <Snowflake x={84} y={16} s={5} o={0.7} />
      <Snowflake x={150} y={30} s={8} o={0.9} />
      <Snowflake x={205} y={14} s={5} o={0.65} />
      <Snowflake x={296} y={40} s={7} />
      <Snowflake x={320} y={86} s={4.5} o={0.6} />
      <Snowflake x={16} y={92} s={5} o={0.7} />
      <Snowflake x={186} y={62} s={4} o={0.55} />

      {/* ── Ёлочка ── */}
      <g>
        {/* тень */}
        <ellipse cx="120" cy="172" rx="44" ry="7" fill="#0f172a" opacity="0.07" />
        {/* ствол */}
        <rect x="114" y="150" width="12" height="18" rx="2.5" fill="#8a5a2b" />
        {/* ярусы (снизу вверх) */}
        <path d="M120 92 L84 152 Q120 160 156 152 Z" fill="#14532d" />
        <path d="M120 66 L92 122 Q120 130 148 122 Z" fill="url(#ny-tree)" />
        <path d="M120 42 L100 96 Q120 104 140 96 Z" fill="#166534" />
        <path d="M120 22 L106 68 Q120 75 134 68 Z" fill="url(#ny-tree)" />
        {/* гирлянда */}
        <path d="M104 128 Q112 134 120 130 Q128 126 136 132" stroke="#fbbf24" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        <path d="M100 142 Q112 148 120 144 Q128 140 140 146" stroke="#f87171" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        {/* шарики */}
        <circle cx="106" cy="112" r="4" fill="#f87171" />
        <circle cx="134" cy="116" r="4" fill="#fbbf24" />
        <circle cx="120" cy="128" r="4" fill="#f87171" />
        <circle cx="110" cy="142" r="4" fill="#fbbf24" />
        <circle cx="130" cy="144" r="4" fill="#f87171" />
        <circle cx="120" cy="60" r="3.4" fill="#fbbf24" />
        <circle cx="126" cy="84" r="3.4" fill="#f87171" />
        {/* звезда */}
        <path
          d="M120 4 L123.5 12.5 L132.5 13 L125.5 18.8 L128 27.5 L120 22.4 L112 27.5 L114.5 18.8 L107.5 13 L116.5 12.5 Z"
          fill="#fbbf24"
          stroke="#f59e0b"
          strokeWidth="1"
        />
      </g>

      {/* ── Подарки ── */}
      <g>
        <ellipse cx="190" cy="171" rx="34" ry="6" fill="#0f172a" opacity="0.07" />
        {/* зелёная коробка */}
        <rect x="168" y="140" width="30" height="28" rx="3" fill="#16a34a" />
        <rect x="168" y="140" width="30" height="7" rx="3" fill="#15803d" />
        <rect x="180" y="140" width="6" height="28" fill="#fef2f2" />
        <path d="M183 139 C179 132 172 133 173 138 C174 141 179 140 183 139 C187 132 194 133 193 138 C192 141 187 140 183 139 Z" fill="#fef2f2" />
        {/* красная коробка */}
        <rect x="196" y="148" width="24" height="20" rx="3" fill="#dc2626" />
        <rect x="196" y="148" width="24" height="5.5" rx="3" fill="#b91c1c" />
        <rect x="205.5" y="148" width="5" height="20" fill="#fbbf24" />
        <path d="M208 147 C205 141 199 142 200 146.2 C200.8 148.6 204.8 147.8 208 147 C211.2 141.2 217 142.2 216 146.4 C215.2 148.8 211 147.8 208 147 Z" fill="#fbbf24" />
      </g>

      {/* ── Дед Мороз ── */}
      <g>
        <ellipse cx="278" cy="174" rx="36" ry="7" fill="#0f172a" opacity="0.08" />

        {/* тул (шуба) */}
        <path d="M262 174 L262 132 Q262 118 278 118 Q294 118 294 132 L294 174 Z" fill="url(#ny-coat)" />
        {/* опушка шубы */}
        <rect x="262" y="168" width="32" height="7" rx="3.5" fill="#ffffff" />
        {/* пояс */}
        <rect x="262" y="146" width="32" height="6" rx="2" fill="#1c1917" />
        <rect x="275" y="145.5" width="6" height="7" rx="1.5" fill="#fbbf24" />

        {/* борода */}
        <path d="M266 92 Q266 110 278 112 Q290 110 290 92 Q290 86 286 86 L270 86 Q266 86 266 92 Z" fill="#ffffff" />
        <path d="M268 96 Q268 106 278 108 Q288 106 288 96 Q284 100 278 100 Q272 100 268 96 Z" fill="#f1f5f9" />

        {/* лицо */}
        <circle cx="278" cy="86" r="12" fill="#fcd9b8" />
        {/* румянец */}
        <circle cx="270" cy="89" r="2.6" fill="#fda4af" opacity="0.7" />
        <circle cx="286" cy="89" r="2.6" fill="#fda4af" opacity="0.7" />
        {/* глаза */}
        <circle cx="274" cy="84" r="1.6" fill="#1c1917" />
        <circle cx="282" cy="84" r="1.6" fill="#1c1917" />
        {/* нос */}
        <ellipse cx="278" cy="88.5" rx="2.6" ry="2" fill="#f3b98d" />

        {/* шапка */}
        <path d="M266 80 Q266 66 278 66 Q291 66 290 80 L290 82 L266 82 Z" fill="url(#ny-coat)" />
        <path d="M290 72 Q297 68 296 62" stroke="url(#ny-coat)" strokeWidth="7" fill="none" strokeLinecap="round" />
        <circle cx="296" cy="60" r="4.4" fill="#ffffff" />
        <rect x="264" y="78" width="28" height="7" rx="3.5" fill="#ffffff" />

        {/* варежка с посохом */}
        <rect x="292.4" y="104" width="4" height="52" rx="2" fill="#cbd5e1" />
        <circle cx="294.4" cy="102" r="5" fill="#e2e8f0" />
        <path d="M294.4 97 Q298 93 296 89" stroke="#e2e8f0" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <circle cx="261" cy="150" r="5.5" fill="#1c1917" />

        {/* мешок с подарками */}
        <path d="M250 172 Q244 150 254 142 Q262 136 266 146 L266 172 Z" fill="#166534" />
        <circle cx="255" cy="144" r="3" fill="#fbbf24" opacity="0.9" />
        <path d="M252 141 Q255 136 258 141" stroke="#15803d" strokeWidth="2" fill="none" />
      </g>
    </svg>
  );
}
