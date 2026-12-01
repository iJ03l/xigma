export function XigmaLogo({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Xigma logo"
    >
      <defs>
        <linearGradient id="xigmaTeal" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14B8A6" />
          <stop offset="100%" stopColor="#0F766E" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="12" fill="url(#xigmaTeal)" />
      {/* Continuous bell curve + X-crossing loop */}
      <path
        d="M7 28.5C11.2 28.5 13.5 11.5 20 11.5C26.5 11.5 28.8 28.5 33 28.5"
        stroke="white"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M12.5 15.5L27.5 28.5M27.5 15.5L12.5 28.5"
        stroke="rgba(255,255,255,0.45)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="20" cy="11.5" r="2.75" fill="white" />
    </svg>
  );
}
