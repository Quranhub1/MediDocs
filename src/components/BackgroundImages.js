import React from 'react';

// A single eagerly loaded hero image avoids the previous carousel's stacked
// lazy images, opacity transitions, and first-scroll paint flashes. The
// gradient remains visible while the image loads and if the remote host fails.
const BackgroundImages = () => (
  <div className="absolute inset-0 z-0 overflow-hidden bg-gradient-to-br from-emerald-950 via-teal-900 to-cyan-950" aria-hidden="true">
    <img
      src="https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?q=80&w=1920&auto=format&fit=crop"
      alt=""
      aria-hidden="true"
      fetchPriority="high"
      decoding="async"
      draggable="false"
      className="absolute inset-0 h-full w-full object-cover"
      style={{ filter: 'brightness(0.48) saturate(1.05)' }}
    />
    <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/20 to-black/45" />
  </div>
);

export default BackgroundImages;
