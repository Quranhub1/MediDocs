import React, { useEffect, useRef } from 'react';

const PUBLISHER_ID = process.env.REACT_APP_ADSENSE_CLIENT || 'ca-pub-9651439714273887';

/**
 * Optional in-content AdSense unit. Auto ads are loaded once from index.html;
 * a manual unit is rendered only when a real slot ID is configured in Render.
 */
const AdSensePlacement = ({ slot }) => {
  const adRef = useRef(null);

  useEffect(() => {
    if (!slot || !adRef.current || !PUBLISHER_ID) return;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (error) {
      // Ad blockers and an unapproved AdSense site can prevent ad requests.
      console.info('[ADSENSE] Ad unit was not requested:', error?.message || error);
    }
  }, [slot]);

  if (!slot) return null;

  return (
    <aside className="mx-auto my-8 w-full max-w-7xl px-4 md:px-6 lg:px-8" aria-label="Advertisement">
      <div className="mx-auto min-h-[90px] max-w-5xl overflow-hidden text-center">
        <span className="mb-1 block text-[10px] uppercase tracking-wider text-gray-400">Advertisement</span>
        <ins
          ref={adRef}
          className="adsbygoogle"
          style={{ display: 'block', minHeight: '90px' }}
          data-ad-client={PUBLISHER_ID}
          data-ad-slot={slot}
          data-ad-format="auto"
          data-full-width-responsive="true"
        />
      </div>
    </aside>
  );
};

export default AdSensePlacement;
