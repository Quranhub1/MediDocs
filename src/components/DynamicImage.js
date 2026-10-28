import React, { useState } from 'react';

const ImageLoadingSkeleton = ({ className = '' }) => (
  <div className={`md-image-skeleton ${className}`} role="status" aria-label="Loading image">
    <div className="md-image-skeleton-lines" aria-hidden="true">
      <div className="md-image-skeleton-row"><span /><span /><span /></div>
      <div className="md-image-skeleton-row md-image-skeleton-row-wide"><span /><span /><span /></div>
      <div className="md-image-skeleton-row md-image-skeleton-row-short"><span /><span /><span /></div>
      <div className="md-image-skeleton-row md-image-skeleton-row-wide"><span /><span /><span /></div>
      <div className="md-image-skeleton-row"><span /><span /><span /></div>
      <div className="md-image-skeleton-row md-image-skeleton-row-short"><span /><span /><span /></div>
    </div>
    <span className="sr-only">Loading image…</span>
  </div>
);

const DynamicImage = ({ src, alt = '', className = '', imageStyle, loading = 'lazy', ...props }) => {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return <div className={`md-image-fallback ${className}`} role="img" aria-label={alt || 'Image unavailable'} />;
  }

  return (
    <div className={`md-dynamic-image ${className}`}>
      {!loaded && <ImageLoadingSkeleton className="absolute inset-0" />}
      <img
        {...props}
        src={src}
        alt={alt}
        loading={loading}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={`md-dynamic-image-element ${loaded ? 'is-loaded' : ''}`}
        style={imageStyle}
      />
    </div>
  );
};

export default DynamicImage;
