interface ShreejiLogoProps {
  size?: 'sm' | 'md' | 'lg';
}

export function ShreejiLogo({ size = 'md' }: ShreejiLogoProps) {
  const boxSize = size === 'sm' ? 'w-9 h-9 rounded-lg' : size === 'lg' ? 'w-12 h-12 rounded-xl' : 'w-10 h-10 rounded-xl';
  const iconSize = size === 'sm' ? 20 : size === 'lg' ? 28 : 24;

  return (
    <div
      className={`${boxSize} bg-[#A50016] text-white flex items-center justify-center shrink-0 shadow-sm`}
      aria-hidden="true"
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M21.5 10.2C21.5 7.9 19.2 6.5 16 6.5C12.7 6.5 10.5 8.1 10.5 10.5C10.5 13 12.6 14.1 16.3 15C20.4 16 22.5 17.5 22.5 20.8C22.5 23.8 19.7 25.5 15.9 25.5C12.2 25.5 9.6 23.7 9.5 20.7"
          stroke="currentColor"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        <circle cx="22.8" cy="9.2" r="1.8" fill="currentColor" opacity="0.85" />
      </svg>
    </div>
  );
}
