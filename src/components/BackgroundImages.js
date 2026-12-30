import React from 'react';

// CSS-only adaptation of the Uiverse starfield card background. Keeping this
// component image-free avoids network requests and lets the stars sit behind
// every course, semester, course-unit, and document view.
const BackgroundImages = () => (
  <div className="medidocs-starfield" aria-hidden="true">
    <div className="medidocs-stars medidocs-stars-small" />
    <div className="medidocs-stars medidocs-stars-medium" />
    <div className="medidocs-stars medidocs-stars-large" />
    <div className="medidocs-nebula" />
  </div>
);

export default BackgroundImages;
