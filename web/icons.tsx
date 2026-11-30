import type React from "react";

const paths: Record<string, React.ReactNode> = {
  Overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  Transactions: (
    <>
      <path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4 4-4-4 4-4" />
    </>
  ),
  Connections: (
    <>
      <path
        d="m10 13 4-4m-6 7-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 0 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"
        transform="translate(1 -1)"
      />
    </>
  ),
  Coverage: (
    <>
      <path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  arrow: <path d="m8 5 7 7-7 7" />,
  "arrow-left": <path d="m16 5-7 7 7 7" />,
  up: <path d="m5 12 7-7 7 7M12 5v14" />,
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M7 3v4m10-4v4M3 11h18" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  wallet: (
    <>
      <rect x="3" y="5" width="18" height="15" rx="3" />
      <path d="M3 8V6a2 2 0 0 1 2-2l12-2v3m0 7h4v4h-4a2 2 0 0 1 0-4" />
    </>
  ),
  food: (
    <>
      <path d="M6 3v7m-3-7v5a3 3 0 0 0 6 0V3M6 11v10M17 21V3c-5 4-5 10 0 10" />
    </>
  ),
  transport: (
    <>
      <rect x="5" y="3" width="14" height="15" rx="4" />
      <path d="M5 11h14M8 18l-2 3m10-3 2 3M8 14h.01M16 14h.01" />
    </>
  ),
  shopping: (
    <>
      <path d="M5 7h14l2 14H3zM8 8V6a4 4 0 0 1 8 0v2" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="3" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 6 6" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6m0-10v.1" />
    </>
  ),
};
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] ?? paths.wallet}
    </svg>
  );
}
