interface BrandMarkProps {
  size?: number;
}

export default function BrandMark({ size = 34 }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="7" fill="#B1E5E6" />
      <path
        d="M9 23C12 13 18 11 27 13"
        stroke="#1E2A2B"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M9 17C14 25 22 25 27 18"
        stroke="#CCFBFA"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="27" cy="13" r="2.2" fill="#1E2A2B" />
    </svg>
  );
}
