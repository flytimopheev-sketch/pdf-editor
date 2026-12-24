"use client";

/**
 * Новогодние украшения (v2.1.6, пдф.txt п.3; v2.1.7, пдф.txt п.4).
 *
 * NewYearDecor — векторная сценка: БОЛЬШАЯ ёлка с гирляндой, снегом на
 * ветвях и звездой, подарки, Дед Мороз с посохом и мешком, Снегурочка в
 * кокошнике с косой, луна и дальние ели на горизонте.
 *
 * v2.1.7 («покрупнее и реалистичнее, красивее»): сцена расширена
 * (viewBox 520×280 вместо 340×190) и полностью перерисована:
 *  - ёлка выше и пышнее — ярусы с «рваными» краями веток, снег на лапах,
 *    светящаяся гирлянда и шары с бликами;
 *  - Дед Мороз — фигура в полный рост: шуба с опушкой и ромбами, пояс,
 *    валенки, посох с ледяным кристаллом, борода волнами, румяное лицо;
 *  - добавлена Снегурочка (в v2.1.6 её не было) — голубая шубка, кокошник,
 *    золотая коса с бантом, варежка-приветствие;
 *  - подарки объёмнее — ленты, банты, боковые тени;
 *  - снежинки двухслойные (сизая подложка + белые лучи) — хорошо видны на
 *    светлом фоне.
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

/**
 * Снежинка: 6 лучей. Двухслойная — светло-сизая подложка даёт контраст на
 * белом/светлом фоне, белые лучи поверх — выразительность.
 */
function Snowflake({ x, y, s, o = 0.9 }: { x: number; y: number; s: number; o?: number }) {
  const arms = [0, 60, 120].map((deg) => {
    const a = (deg * Math.PI) / 180;
    return { dx: Math.cos(a) * s, dy: Math.sin(a) * s };
  });
  const lines = (stroke: string, width: number, shift: number) => (
    <g
      stroke={stroke}
      strokeWidth={width}
      transform={`translate(${shift} ${shift * 0.8})`}
      strokeLinecap="round"
    >
      {arms.map((arm, i) => (
        <line key={i} x1={-arm.dx} y1={-arm.dy} x2={arm.dx} y2={arm.dy} />
      ))}
    </g>
  );
  return (
    <g transform={`translate(${x} ${y})`} opacity={o} fill="none">
      {lines("rgba(148, 176, 199, 0.75)", Math.max(1.6, s * 0.22), 0.7)}
      {lines("#ffffff", Math.max(1.2, s * 0.16), 0)}
      {/* «бусины» на концах лучей */}
      {arms.map((arm, i) => (
        <g key={`d${i}`}>
          <circle cx={arm.dx} cy={arm.dy} r={s * 0.12} fill="#ffffff" />
          <circle cx={-arm.dx} cy={-arm.dy} r={s * 0.12} fill="#ffffff" />
        </g>
      ))}
      <circle cx={0} cy={0} r={s * 0.16} fill="#ffffff" />
    </g>
  );
}

/** Шарик на ёлке: тельце с бликом и креплением */
function Bauble({ x, y, r, color }: { x: number; y: number; r: number; color: string }) {
  return (
    <g>
      <rect x={x - 1.4} y={y - r - 3.4} width={2.8} height={3.4} rx={1} fill="#92400e" />
      <circle cx={x} cy={y} r={r} fill={color} />
      <path
        d={`M ${x - r * 0.62} ${y - r * 0.28} A ${r * 0.62} ${r * 0.62} 0 0 1 ${x - r * 0.05} ${y - r * 0.8}`}
        stroke="#ffffff"
        strokeOpacity={0.75}
        strokeWidth={1.3}
        fill="none"
        strokeLinecap="round"
      />
    </g>
  );
}

/** Огонёк гирлянды: мягкое свечение + яркое ядро */
function Light({ x, y, color }: { x: number; y: number; color: string }) {
  return (
    <g>
      <circle cx={x} cy={y} r={4.6} fill={color} opacity={0.28} />
      <circle cx={x} cy={y} r={2} fill={color} />
    </g>
  );
}

export function NewYearDecor({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 520 280"
      className={className}
      role="img"
      aria-label="Новогодняя сценка: большая ёлка с гирляндой, подарки, Дед Мороз и Снегурочка"
    >
      <defs>
        <linearGradient id="ny-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#dfeefa" />
          <stop offset="60%" stopColor="#eef6fc" />
          <stop offset="100%" stopColor="#f8fbfd" />
        </linearGradient>
        <radialGradient id="ny-moon-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fde68a" stopOpacity="0.75" />
          <stop offset="55%" stopColor="#fde68a" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#fde68a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="ny-star-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fde047" stopOpacity="0.85" />
          <stop offset="45%" stopColor="#fbbf24" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#fbbf24" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ny-snow-ground" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#dcebf5" />
        </linearGradient>
        <linearGradient id="ny-tree-a" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22c55e" />
          <stop offset="100%" stopColor="#15803d" />
        </linearGradient>
        <linearGradient id="ny-tree-b" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#16a34a" />
          <stop offset="100%" stopColor="#166534" />
        </linearGradient>
        <linearGradient id="ny-coat" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e03030" />
          <stop offset="100%" stopColor="#a81c1c" />
        </linearGradient>
        <linearGradient id="ny-scoat" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#8ecdf2" />
          <stop offset="100%" stopColor="#3f8fd0" />
        </linearGradient>
        <linearGradient id="ny-sack" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2f7a3d" />
          <stop offset="100%" stopColor="#14532d" />
        </linearGradient>
        <linearGradient id="ny-crystal" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#bae6fd" />
          <stop offset="55%" stopColor="#67e8f9" />
          <stop offset="100%" stopColor="#22b8cf" />
        </linearGradient>
        <linearGradient id="ny-gift-red" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ef4444" />
          <stop offset="100%" stopColor="#b91c1c" />
        </linearGradient>
        <linearGradient id="ny-gift-green" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22c55e" />
          <stop offset="100%" stopColor="#15803d" />
        </linearGradient>
        <linearGradient id="ny-gift-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fcd34d" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
      </defs>

      {/* ── Фон: небо, луна, звёзды ── */}
      <rect x="0" y="0" width="520" height="280" rx="14" fill="url(#ny-sky)" />
      <circle cx="66" cy="46" r="34" fill="url(#ny-moon-glow)" />
      <circle cx="66" cy="46" r="14" fill="#fde68a" />
      <circle cx="62" cy="42" r="2.2" fill="#fcd34d" opacity="0.8" />
      <circle cx="70" cy="50" r="1.6" fill="#fcd34d" opacity="0.7" />
      {/* звёздочки */}
      <circle cx="215" cy="26" r="1.3" fill="#ffffff" opacity="0.9" />
      <circle cx="255" cy="52" r="1.1" fill="#ffffff" opacity="0.7" />
      <circle cx="320" cy="30" r="1.3" fill="#ffffff" opacity="0.85" />
      <circle cx="368" cy="58" r="1.1" fill="#ffffff" opacity="0.65" />
      <circle cx="52" cy="72" r="1.2" fill="#ffffff" opacity="0.8" />
      <circle cx="20" cy="130" r="1.1" fill="#ffffff" opacity="0.6" />
      <circle cx="500" cy="104" r="1.2" fill="#ffffff" opacity="0.7" />

      {/* Снежинки (двухслойные — видны на светлом небе) */}
      <Snowflake x={30} y={96} s={8} o={0.9} />
      <Snowflake x={96} y={20} s={6} o={0.8} />
      <Snowflake x={205} y={44} s={10} o={0.95} />
      <Snowflake x={262} y={18} s={5.5} o={0.7} />
      <Snowflake x={308} y={66} s={6.5} o={0.8} />
      <Snowflake x={388} y={26} s={8} o={0.9} />
      <Snowflake x={430} y={86} s={5} o={0.65} />
      <Snowflake x={16} y={104} s={6} o={0.75} />
      <Snowflake x={70} y={132} s={5} o={0.6} />
      <Snowflake x={508} y={66} s={5.5} o={0.7} />

      {/* ── Дальние ели на горизонте ── */}
      <g opacity="0.55">
        <path d="M60 216 L60 176 L48 200 L56 198 L44 220 Z" fill="#5e8fa8" />
        <path d="M60 176 L48 200 L56 198 L44 220 L76 220 L64 198 L72 200 Z" fill="#6b9cb4" />
        <path d="M492 214 L492 180 L482 200 L488 198 L478 218 L506 218 L496 198 L502 200 Z" fill="#5e8fa8" />
      </g>

      {/* ── Земля: сугробы ── */}
      <ellipse cx="120" cy="252" rx="170" ry="26" fill="url(#ny-snow-ground)" />
      <ellipse cx="400" cy="256" rx="180" ry="28" fill="url(#ny-snow-ground)" />
      <ellipse cx="260" cy="262" rx="260" ry="22" fill="#ffffff" opacity="0.9" />
      {/* блики-искорки на снегу */}
      <circle cx="90" cy="244" r="1.3" fill="#ffffff" />
      <circle cx="196" cy="252" r="1.2" fill="#ffffff" opacity="0.8" />
      <circle cx="318" cy="256" r="1.3" fill="#ffffff" opacity="0.9" />
      <circle cx="452" cy="258" r="1.2" fill="#ffffff" opacity="0.8" />

      {/* ── Ёлка ── */}
      <g>
        <ellipse cx="150" cy="240" rx="92" ry="9" fill="#0f172a" opacity="0.07" />
        {/* ствол */}
        <rect x="140" y="206" width="20" height="30" rx="3" fill="#7c4a21" />
        <rect x="153" y="206" width="7" height="30" rx="3" fill="#5c3413" />
        {/* ярусы снизу вверх — «рваные» края веток */}
        <path d="M150 128 L64 216 L85 207 L106 216 L128 207 L150 216 L171 207 L192 216 L214 207 L236 216 Z" fill="url(#ny-tree-a)" />
        <path d="M150 88 L80 168 L97 160 L114 168 L131 160 L148 168 L166 160 L183 168 L200 160 L220 168 Z" fill="#166534" />
        <path d="M150 58 L94 122 L109 115 L124 122 L139 115 L154 122 L170 115 L185 122 L206 122 Z" fill="url(#ny-tree-b)" />
        <path d="M150 32 L108 80 L121 74 L134 80 L148 74 L161 80 L174 74 L192 80 Z" fill="url(#ny-tree-a)" />
        {/* снег на ветвях — шапочки на кончиках лап */}
        <ellipse cx="64" cy="214" rx="9" ry="3.4" fill="#ffffff" />
        <ellipse cx="236" cy="214" rx="9" ry="3.4" fill="#ffffff" />
        <ellipse cx="128" cy="205" rx="7" ry="3" fill="#ffffff" opacity="0.9" />
        <ellipse cx="171" cy="205" rx="7" ry="3" fill="#ffffff" opacity="0.9" />
        <ellipse cx="80" cy="166" rx="7.5" ry="3" fill="#ffffff" />
        <ellipse cx="220" cy="166" rx="7.5" ry="3" fill="#ffffff" />
        <ellipse cx="148" cy="166" rx="6.5" ry="2.8" fill="#ffffff" opacity="0.85" />
        <ellipse cx="94" cy="120" rx="6.5" ry="2.7" fill="#ffffff" />
        <ellipse cx="206" cy="120" rx="6.5" ry="2.7" fill="#ffffff" />
        <ellipse cx="108" cy="78" rx="6" ry="2.6" fill="#ffffff" />
        <ellipse cx="192" cy="78" rx="6" ry="2.6" fill="#ffffff" />
        {/* снежная дорожка по левому склону нижнего яруса */}
        <path d="M150 132 L86 208 Q94 212 100 210 L152 140 Z" fill="#ffffff" opacity="0.5" />

        {/* гирлянда — волнистые нити */}
        <path d="M92 190 Q110 200 128 192 Q146 184 164 194 Q182 204 208 194" stroke="#f59e0b" strokeWidth="1.7" fill="none" strokeLinecap="round" opacity="0.85" />
        <path d="M98 140 Q116 150 134 142 Q152 134 170 144 Q186 152 202 144" stroke="#f87171" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity="0.8" />
        {/* огоньки */}
        <Light x={104} y={196} color="#fbbf24" />
        <Light x={132} y={192} color="#f87171" />
        <Light x={160} y={196} color="#fbbf24" />
        <Light x={190} y={198} color="#f87171" />
        <Light x={214} y={196} color="#fbbf24" />
        <Light x={112} y={146} color="#fbbf24" />
        <Light x={140} y={142} color="#f87171" />
        <Light x={172} y={146} color="#fbbf24" />
        <Light x={196} y={145} color="#f87171" />

        {/* шары */}
        <Bauble x={118} y={162} r={6} color="#ef4444" />
        <Bauble x={182} y={160} r={6} color="#fbbf24" />
        <Bauble x={150} y={134} r={5.5} color="#ef4444" />
        <Bauble x={126} y={116} r={5} color="#fbbf24" />
        <Bauble x={174} y={114} r={5} color="#ef4444" />
        <Bauble x={150} y={94} r={4.6} color="#fbbf24" />
        <Bauble x={134} y={62} r={4.2} color="#ef4444" />
        <Bauble x={166} y={60} r={4.2} color="#fbbf24" />

        {/* звезда со свечением */}
        <circle cx="150" cy="20" r="22" fill="url(#ny-star-glow)" />
        <path
          d="M150 7 L152.7 14.3 L160.5 14.6 L154.4 19.4 L156.5 26.9 L150 22.6 L143.5 26.9 L145.6 19.4 L139.5 14.6 L147.3 14.3 Z"
          fill="#fbbf24"
          stroke="#f59e0b"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        {/* лучи-искры */}
        <g stroke="#fde047" strokeWidth="1.3" strokeLinecap="round" opacity="0.85">
          <line x1="150" y1="0" x2="150" y2="4.5" />
          <line x1="166" y1="10" x2="162.5" y2="12.5" />
          <line x1="134" y1="10" x2="137.5" y2="12.5" />
          <line x1="163" y1="27" x2="159.5" y2="24.5" />
          <line x1="137" y1="27" x2="140.5" y2="24.5" />
        </g>
      </g>

      {/* ── Подарки ── */}
      <g>
        <ellipse cx="248" cy="248" rx="52" ry="6.5" fill="#0f172a" opacity="0.07" />
        {/* красная коробка с золотой лентой */}
        <rect x="222" y="214" width="36" height="34" rx="2.5" fill="url(#ny-gift-red)" />
        <rect x="222" y="214" width="36" height="9" rx="2.5" fill="#991b1b" />
        <rect x="236.5" y="214" width="7" height="34" fill="#fbbf24" />
        <path d="M240 212 C235 204 227 206 228.5 211 C229.6 214.6 235.5 213.8 240 212 C244.5 204.4 252.5 206.2 251.5 211.2 C250.4 214.8 244.5 213.8 240 212 Z" fill="#fbbf24" />
        {/* зелёная коробка с белой лентой */}
        <rect x="256" y="222" width="30" height="26" rx="2.5" fill="url(#ny-gift-green)" />
        <rect x="256" y="222" width="30" height="7.5" rx="2.5" fill="#14532d" />
        <rect x="268.5" y="222" width="6" height="26" fill="#fef9c3" />
        <path d="M271.5 220 C267.5 213.5 261 215 262.2 219.2 C263.1 222.2 268.2 221.4 271.5 220 C274.8 213.8 281.5 215.2 280.4 219.4 C279.5 222.4 274.4 221.4 271.5 220 Z" fill="#fef9c3" />
        {/* золотая коробка с красной лентой */}
        <rect x="286" y="228" width="24" height="20" rx="2.5" fill="url(#ny-gift-gold)" />
        <rect x="286" y="228" width="24" height="6.5" rx="2.5" fill="#b45309" />
        <rect x="295.5" y="228" width="5" height="20" fill="#dc2626" />
        <path d="M298 226.5 C294.8 221 289.5 222.2 290.5 225.6 C291.2 228 295.4 227.4 298 226.5 C300.6 221.2 305.8 222.4 304.9 225.8 C304.2 228.2 300 227.4 298 226.5 Z" fill="#dc2626" />
        {/* маленький синий подарок у мешка */}
        <rect x="380" y="230" width="20" height="16" rx="2" fill="#6366f1" />
        <rect x="380" y="230" width="20" height="5.5" rx="2" fill="#4338ca" />
        <rect x="388" y="230" width="4" height="16" fill="#fef3c7" />
      </g>

      {/* ── Снегурочка ── */}
      <g>
        <ellipse cx="340" cy="248" rx="40" ry="7" fill="#0f172a" opacity="0.08" />

        {/* шубка */}
        <path d="M312 244 L312 156 Q312 136 340 136 Q368 136 368 156 L368 244 Z" fill="url(#ny-scoat)" />
        {/* опушка шубы */}
        <rect x="308" y="238" width="64" height="9" rx="4.5" fill="#ffffff" />
        <rect x="308" y="238" width="64" height="3" rx="1.5" fill="#e2e8f0" opacity="0.7" />
        {/* снежинки-узоры на шубке */}
        <g fill="#eaf6ff" opacity="0.95">
          <path d="M322 172 l2.4 2.4 M324.4 172 l-2.4 2.4 M322 172 h3.4 M322 172 v3.4" stroke="#eaf6ff" strokeWidth="1.1" />
          <path d="M354 186 l2.4 2.4 M356.4 186 l-2.4 2.4 M354 186 h3.4 M354 186 v3.4" stroke="#eaf6ff" strokeWidth="1.1" />
          <path d="M326 208 l2.4 2.4 M328.4 208 l-2.4 2.4 M326 208 h3.4 M326 208 v3.4" stroke="#eaf6ff" strokeWidth="1.1" />
          <circle cx="322" cy="172" r="1.1" />
          <circle cx="354" cy="186" r="1.1" />
          <circle cx="326" cy="208" r="1.1" />
        </g>
        {/* поясок */}
        <rect x="312" y="182" width="56" height="6" rx="3" fill="#ffffff" opacity="0.92" />

        {/* левая рука вниз, правая — приветствие */}
        <path d="M315 158 Q305 172 307 188" stroke="#4a97d6" strokeWidth="11" fill="none" strokeLinecap="round" />
        <circle cx="307" cy="191" r="6.2" fill="#ffffff" />
        <path d="M364 158 Q376 152 380 140" stroke="#4a97d6" strokeWidth="11" fill="none" strokeLinecap="round" />
        <circle cx="381" cy="136" r="6.2" fill="#ffffff" />

        {/* воротник-опушка */}
        <ellipse cx="340" cy="138" rx="15" ry="5.5" fill="#ffffff" />

        {/* коса */}
        <path d="M350 118 Q356 130 352 146 Q350 152 346 156" stroke="#f5c33b" strokeWidth="6.5" fill="none" strokeLinecap="round" />
        <path d="M350 120 Q354 130 351 142" stroke="#fde68a" strokeWidth="2" fill="none" strokeLinecap="round" opacity="0.85" />
        {/* бант на косе */}
        <path d="M346 154 C340 150 336 154 339 158 C341 160.6 345 159.4 346 158 C347 159.4 351 160.6 353 158 C356 154 352 150 346 154 Z" fill="#38bdf8" />
        <path d="M346 158 L343 166 M346 158 L349 166" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />

        {/* лицо */}
        <circle cx="338" cy="118" r="11.5" fill="#fcd9b8" />
        {/* пряди у лица */}
        <path d="M327 112 Q326 122 330 128 Q327 118 329 110 Z" fill="#f5c33b" />
        <path d="M349 112 Q350 122 346 128 Q349 118 347 110 Z" fill="#f5c33b" />
        {/* румянец, глаза, улыбка */}
        <circle cx="331" cy="121" r="2.4" fill="#fda4af" opacity="0.7" />
        <circle cx="345" cy="121" r="2.4" fill="#fda4af" opacity="0.7" />
        <circle cx="334.5" cy="116.5" r="1.6" fill="#1c1917" />
        <circle cx="341.5" cy="116.5" r="1.6" fill="#1c1917" />
        <circle cx="335" cy="116" r="0.5" fill="#ffffff" />
        <circle cx="342" cy="116" r="0.5" fill="#ffffff" />
        <path d="M335.5 123 Q338 125.5 340.5 123" stroke="#b45309" strokeWidth="1.2" fill="none" strokeLinecap="round" />

        {/* кокошник */}
        <path d="M326 108 Q328 96 338 92 Q348 96 350 108 Q344 104 338 104 Q332 104 326 108 Z" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.8" />
        <path d="M331 105 Q333 98 338 96 Q343 98 345 105 Q341.5 102.5 338 102.5 Q334.5 102.5 331 105 Z" fill="#7dd3fc" />
        <circle cx="338" cy="100.5" r="2" fill="#e0f2fe" />
        <circle cx="338" cy="89.5" r="2.2" fill="#ffffff" stroke="#cbd5e1" strokeWidth="0.6" />
      </g>

      {/* ── Дед Мороз ── */}
      <g>
        <ellipse cx="446" cy="250" rx="44" ry="7" fill="#0f172a" opacity="0.08" />

        {/* мешок с подарками за спиной */}
        <path d="M408 244 Q400 214 412 202 Q424 194 430 210 L432 244 Z" fill="url(#ny-sack)" />
        <path d="M410 204 Q416 196 422 202" stroke="#166534" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <circle cx="417" cy="206" r="3.2" fill="#fbbf24" opacity="0.95" />
        <circle cx="424" cy="212" r="2.6" fill="#ef4444" opacity="0.9" />

        {/* валенки */}
        <rect x="428" y="243" width="15" height="9" rx="3" fill="#1c1917" />
        <rect x="450" y="243" width="15" height="9" rx="3" fill="#1c1917" />
        <ellipse cx="444" cy="250" rx="4.5" ry="2.6" fill="#1c1917" />
        <ellipse cx="466" cy="250" rx="4.5" ry="2.6" fill="#1c1917" />

        {/* шуба */}
        <path d="M418 244 L418 140 Q418 118 446 118 Q474 118 474 140 L474 244 Z" fill="url(#ny-coat)" />
        {/* опушка шубы */}
        <rect x="414" y="238" width="64" height="10" rx="5" fill="#ffffff" />
        <rect x="414" y="238" width="64" height="3.4" rx="1.7" fill="#e2e8f0" opacity="0.7" />
        {/* средняя планка с ромбами */}
        <rect x="441" y="130" width="10" height="108" fill="#fdf2f2" />
        <g fill="#fbbf24">
          <path d="M446 146 l3.4 3.8 l-3.4 3.8 l-3.4 -3.8 Z" />
          <path d="M446 162 l3.4 3.8 l-3.4 3.8 l-3.4 -3.8 Z" />
          <path d="M446 178 l3.4 3.8 l-3.4 3.8 l-3.4 -3.8 Z" />
          <path d="M446 194 l3.4 3.8 l-3.4 3.8 l-3.4 -3.8 Z" />
          <path d="M446 210 l3.4 3.8 l-3.4 3.8 l-3.4 -3.8 Z" />
        </g>
        {/* пояс */}
        <rect x="418" y="168" width="56" height="8" rx="3.5" fill="#1c1917" />
        <rect x="440" y="165" width="12" height="14" rx="2.5" fill="#fbbf24" />
        <rect x="443" y="168" width="6" height="8" rx="1.2" fill="#b45309" />

        {/* руки: левая к мешку, правая к посоху */}
        <path d="M421 146 Q410 158 412 176" stroke="#c22626" strokeWidth="13" fill="none" strokeLinecap="round" />
        <circle cx="412" cy="180" r="7" fill="#ffffff" />
        <path d="M470 146 Q481 158 483 172" stroke="#c22626" strokeWidth="13" fill="none" strokeLinecap="round" />
        <circle cx="484" cy="176" r="7" fill="#ffffff" />

        {/* борода */}
        <path d="M434 104 Q430 128 438 146 Q446 158 454 146 Q462 128 458 104 Q452 114 446 114 Q440 114 434 104 Z" fill="#ffffff" />
        <path d="M437 110 Q435 128 441 142 Q446 150 451 142 Q457 128 455 110 Q450 118 446 118 Q441 118 437 110 Z" fill="#f1f5f9" />
        {/* усы */}
        <path d="M440 112 Q434 108 428 112 Q434 114 440 113.5 Z" fill="#ffffff" />
        <path d="M452 112 Q458 108 464 112 Q458 114 452 113.5 Z" fill="#ffffff" />

        {/* лицо */}
        <circle cx="446" cy="96" r="13" fill="#fcd9b8" />
        {/* румянец */}
        <circle cx="437" cy="100" r="3" fill="#fda4af" opacity="0.7" />
        <circle cx="455" cy="100" r="3" fill="#fda4af" opacity="0.7" />
        {/* глаза-дуги добрые */}
        <path d="M440 93 Q442.5 90.5 445 93" stroke="#1c1917" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        <path d="M447 93 Q449.5 90.5 452 93" stroke="#1c1917" strokeWidth="1.6" fill="none" strokeLinecap="round" />
        <circle cx="442.8" cy="94.4" r="1.2" fill="#1c1917" />
        <circle cx="449.2" cy="94.4" r="1.2" fill="#1c1917" />
        {/* нос */}
        <ellipse cx="446" cy="99" rx="3" ry="2.3" fill="#f3b98d" />

        {/* шапка */}
        <path d="M433 88 Q433 70 446 70 Q459 70 459 88 L459 90 L433 90 Z" fill="url(#ny-coat)" />
        <path d="M457 76 Q468 72 466 62" stroke="url(#ny-coat)" strokeWidth="8" fill="none" strokeLinecap="round" />
        <circle cx="466" cy="59" r="5" fill="#ffffff" />
        <circle cx="464.4" cy="57.4" r="1.4" fill="#e2e8f0" />
        <rect x="430" y="84" width="32" height="8.5" rx="4.25" fill="#ffffff" />

        {/* посох */}
        <rect x="487.4" y="112" width="4.6" height="132" rx="2.3" fill="#cbd5e1" />
        <rect x="487.4" y="112" width="1.8" height="132" fill="#e2e8f0" />
        <path d="M489.7 66 L500 86 L489.7 106 L479.4 86 Z" fill="url(#ny-crystal)" stroke="#67e8f9" strokeWidth="1" />
        <path d="M489.7 70 L489.7 102 M482 86 L497.4 86" stroke="#e0fbff" strokeWidth="1.4" opacity="0.9" />
        <circle cx="486" cy="82" r="2" fill="#ffffff" opacity="0.95" />
        {/* искры у кристалла */}
        <g stroke="#a5f3fc" strokeWidth="1.2" strokeLinecap="round" opacity="0.9">
          <line x1="489.7" y1="58" x2="489.7" y2="62.5" />
          <line x1="502" y1="72" x2="498.5" y2="75" />
          <line x1="477.5" y1="72" x2="481" y2="75" />
        </g>
        <circle cx="489.7" cy="108" r="4.6" fill="#e2e8f0" />
      </g>
    </svg>
  );
}
