import { useEffect, useState } from 'react';
import { Globe } from '@phosphor-icons/react';

export function Favicon({ src }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const showImg = Boolean(src) && failedSrc !== src;

  useEffect(() => {
    if (!src) setFailedSrc(null);
  }, [src]);

  return (
    <span className="favicon inline-flex h-4 w-4 flex-none items-center justify-center self-center text-kumo-subtle" aria-hidden="true">
      <img
        className="favicon-img block h-4 w-4 rounded-[2px] object-contain"
        width={16}
        height={16}
        alt=""
        decoding="async"
        loading="lazy"
        draggable={false}
        src={showImg ? src : undefined}
        hidden={!showImg}
        onError={() => setFailedSrc(src)}
      />
      <Globe
        size={16}
        weight="regular"
        className="favicon-fallback icon h-4 w-4"
        hidden={showImg}
      />
    </span>
  );
}
