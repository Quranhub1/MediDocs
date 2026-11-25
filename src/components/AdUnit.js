import React, { useEffect } from 'react';

const AdUnit = ({ adUnitId, className = 'ad-unit', placement = 'article' }) => {
  useEffect(() => {
    if (!adUnitId) return;

    // Remove any existing ad to prevent duplicates on re-render
    const existing = document.getElementById(`mediadocs-ad-${placement}`);
    if (existing) existing.remove();

    const container = document.createElement('div');
    container.id = `mediadocs-ad-${placement}`;
    container.className = className;
    document.body.appendChild(container);

    // Media.net ad script (replace with your actual ad unit code)
    window.$$mb = window.$$mb || [];
    window.$$mb.push({
      id: adUnitId,
      autoload: true,
      target: `mediadocs-ad-${placement}`
    });

    const script = document.createElement('script');
    script.src = `https://contextual.media.net/dmedianet.js?cid=${adUnitId}`;
    script.async = true;
    document.head.appendChild(script);

    return () => {
      if (container.parentNode) container.parentNode.removeChild(container);
      if (script.parentNode) script.parentNode.removeChild(script);
    };
  }, [adUnitId, className, placement]);

  return (
    <div id={`mediadocs-ad-${placement}`} className={className} style={{ minHeight: '280px', margin: '20px 0' }} />
  );
};

export default AdUnit;
