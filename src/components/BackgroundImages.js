import React from 'react';

// Keep the course-navigation pages visually consistent without mounting a
// stack of large remote images and animated layers behind every scroll view.
const BackgroundImages = () => (
  <div
    className="absolute inset-0 z-0 bg-gradient-to-br from-emerald-950 via-teal-900 to-cyan-950"
    aria-hidden="true"
  />
);

export default BackgroundImages;
