import React from 'react';

const Loader = ({ className = '', label = 'Loading' }) => (
  <div className={`md-square-loader ${className}`} role="status" aria-label={label}>
    {Array.from({ length: 9 }, (_, index) => (
      <span key={index} className={`md-square-loader-cell md-square-loader-cell-${index + 1}`} aria-hidden="true" />
    ))}
    <span className="sr-only">{label}…</span>
  </div>
);

export default Loader;
