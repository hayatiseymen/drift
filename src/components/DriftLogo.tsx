export interface DriftLogoProps {
  size?: number;
  className?: string;
}

export function DriftLogo({ size = 28, className }: DriftLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
    >
      <rect
        x="0.5"
        y="0.5"
        width="31"
        height="31"
        rx="7.5"
        fill="#09090b"
        stroke="currentColor"
        strokeOpacity="0.14"
      />
      <path
        d="M9 22 C16.5 22 15.5 10 23 10"
        fill="none"
        stroke="#fafafa"
        strokeWidth="2.75"
        strokeLinecap="round"
      />
      <circle cx="9" cy="22" r="3" fill="#fafafa" />
      <circle cx="23" cy="10" r="3" fill="#fafafa" />
    </svg>
  );
}
