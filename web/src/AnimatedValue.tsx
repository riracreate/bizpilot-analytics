import { useEffect, useRef, useState } from "react";

/**
 * Pure visual number roll-up micro-animation.
 * Interpolates only for display motion (~360ms) and ALWAYS settles on the exact
 * verbatim string returned by the server (zero client-side business math).
 */
export function AnimatedValue({
  value,
  prefix = "",
  suffix = "",
}: {
  value: string | number | null | undefined;
  prefix?: string;
  suffix?: string;
}) {
  const targetText = value === null || value === undefined ? "—" : String(value);
  const [display, setDisplay] = useState(targetText);
  const prevNumeric = useRef<number | null>(null);

  useEffect(() => {
    if (value === null || value === undefined) {
      prevNumeric.current = null;
      setDisplay("—");
      return;
    }

    const raw = String(value);
    const cleaned = raw.replace(/,/g, "");
    const targetNum = Number(cleaned);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!Number.isFinite(targetNum) || reduced) {
      prevNumeric.current = Number.isFinite(targetNum) ? targetNum : null;
      setDisplay(raw);
      return;
    }

    const from = prevNumeric.current ?? targetNum * 0.72;
    const decimals = cleaned.includes(".") ? cleaned.split(".")[1].length : 0;
    const useGrouping = raw.includes(",");
    const duration = 380;
    const start = performance.now();
    let frame = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      // Smooth easeOutExpo curve
      const eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
      const current = from + (targetNum - from) * eased;

      if (progress >= 1) {
        prevNumeric.current = targetNum;
        setDisplay(raw);
        return;
      }

      if (decimals > 0) {
        setDisplay(current.toFixed(decimals));
      } else {
        const rounded = Math.round(current);
        setDisplay(useGrouping ? rounded.toLocaleString() : String(rounded));
      }
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  if (display === "—") return <>—</>;
  return <>{prefix}{display}{suffix}</>;
}
