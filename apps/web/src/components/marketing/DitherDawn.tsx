import { useId } from "react";
import { FillPattern } from "@/lib/dither/fill";

/** A two-ink sunrise made from the same Bayer fills used by the design system. */
export function DitherDawn() {
  const id = useId();
  const sun = `${id}-sun`;
  const hills = `${id}-hills`;
  const water = `${id}-water`;
  return (
    <svg className="dither-dawn" viewBox="0 0 1200 520" aria-hidden="true" focusable="false">
      <defs>
        <FillPattern id={sun} fill="gradient" color="--brand" cell={2} matrix="bayer8"
          level={0.98} floor={0.12} ramp={{ edge: "top", at: 60, length: 330 }} />
        <FillPattern id={hills} fill="gradient" color="--brand" cell={2} matrix="bayer8"
          level={0.76} floor={0.06} ramp={{ edge: "top", at: 280, length: 206 }} />
        <FillPattern id={water} fill="gradient" color="--brand" cell={2} matrix="bayer8"
          level={0.48} floor={0} ramp={{ edge: "bottom", at: 520, length: 160 }} />
        <path id={`${id}-ridge`} d="M0 455 C175 454 236 425 365 437 S547 441 655 409 S805 381 885 363 S1044 350 1126 310 Q1163 292 1200 280 V520 H0Z" />
        <path id={`${id}-shore`} d="M0 478 Q111 457 249 467 T490 474 Q614 458 718 445 T952 421 Q1082 414 1200 379 V520 H0Z" />
      </defs>

      <circle cx="935" cy="234" r="174" fill={`url(#${sun})`} />
      {/* The paper strokes carve two banks of cloud out of the disc. */}
      <g fill="var(--dawn-paper)">
        <path d="M753 232q66-4 122-2t177 1q-47 5-142 4t-157 1z" />
        <path d="M895 251q99-6 231-4v5q-148-1-231-1z" />
      </g>
      <use href={`#${id}-ridge`} fill="var(--dawn-paper)" />
      <use href={`#${id}-ridge`} fill={`url(#${hills})`} />
      <use href={`#${id}-shore`} fill="var(--dawn-paper)" />
      <use href={`#${id}-shore`} fill={`url(#${water})`} />
    </svg>
  );
}
