import { useEffect, useRef, useState } from "react";
import { money } from "../shared/money";

export const reduceMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counters keep their current position when a new total interrupts them. */
export function AnimatedMoney({ amount }: { amount: number }) {
  const value = useRef(0);
  const [display, setDisplay] = useState(0);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const finish = () => {
      cancelAnimationFrame(frame);
      value.current = amount;
      setDisplay(amount);
    };
    if (media.matches) finish();
    else {
      const from = value.current;
      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - start) / 700);
        value.current = from + (amount - from) * (1 - (1 - progress) ** 3);
        setDisplay(Math.round(value.current));
        if (progress < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }
    const change = () => {
      if (media.matches) finish();
    };
    media.addEventListener("change", change);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", change);
    };
  }, [amount]);
  return (
    <span aria-label={money(amount)}>
      <span aria-hidden="true">{money(display)}</span>
    </span>
  );
}

/** Two frames establish the initial track geometry before its one-off reveal. */
export function useReveal() {
  const [ready, setReady] = useState(reduceMotion);
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setReady(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);
  return ready;
}

export function usePageMotion<T extends string>(initial: T) {
  const [page, setPage] = useState(initial);
  const ref = useRef<HTMLElement>(null);
  const pending = useRef<Animation | null>(null);
  const sequence = useRef(0);
  const navigate = (next: T) => {
    const request = ++sequence.current;
    pending.current?.cancel();
    if (next === page || !ref.current || reduceMotion()) {
      setPage(next);
      return;
    }
    const animation = ref.current.animate(
      [
        { opacity: 1, transform: "translateY(0)" },
        { opacity: 0, transform: "translateY(-5px)" },
      ],
      { duration: 130, easing: "ease-out" },
    );
    pending.current = animation;
    void animation.finished
      .then(() => {
        if (request === sequence.current) setPage(next);
      })
      .catch(() => {});
  };
  useEffect(() => {
    if (!reduceMotion() && ref.current) {
      pending.current = ref.current.animate(
        [
          { opacity: 0, transform: "translateY(9px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 300, easing: "cubic-bezier(.2,.7,.2,1)" },
      );
    }
  }, [page]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      if (media.matches) pending.current?.finish();
    };
    media.addEventListener("change", change);
    return () => {
      sequence.current++;
      pending.current?.cancel();
      media.removeEventListener("change", change);
    };
  }, []);
  return [page, navigate, ref] as const;
}

export function useDialogMotion(close: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const animation = useRef<Animation | null>(null);
  const closing = useRef(false);
  const latestClose = useRef(close);
  latestClose.current = close;
  useEffect(() => {
    ref.current?.showModal();
    if (ref.current && !reduceMotion())
      animation.current = ref.current.animate(
        [
          { opacity: 0, transform: "translateY(10px) scale(.985)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 200, easing: "cubic-bezier(.2,.7,.2,1)" },
      );
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      if (media.matches) animation.current?.finish();
    };
    media.addEventListener("change", change);
    return () => {
      animation.current?.cancel();
      media.removeEventListener("change", change);
    };
  }, []);
  const requestClose = () => {
    if (closing.current) return;
    closing.current = true;
    animation.current?.cancel();
    if (!ref.current || reduceMotion()) {
      latestClose.current();
      return;
    }
    animation.current = ref.current.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(7px) scale(.99)" },
      ],
      { duration: 140, easing: "ease-in", fill: "forwards" },
    );
    void animation.current.finished
      .then(() => latestClose.current())
      .catch(() => {});
  };
  return { ref, requestClose };
}
