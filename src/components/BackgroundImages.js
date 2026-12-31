import React, { useEffect, useState } from 'react';

const BACKGROUND_IMAGES = [
  'https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?q=80&w=1600&auto=format&fit=crop',
  'https://images.pexels.com/photos/30902100/pexels-photo-30902100.jpeg?auto=compress&cs=tinysrgb&w=1600',
  'https://images.unsplash.com/photo-1758691461973-553db5285280?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1758691463569-66de91d76452?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1666886573440-16ac24f89e31?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1758691462620-9018c602ed3e?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1758691462667-f2fb90a067ff?auto=format&fit=crop&w=1600&q=80'
];

const StarfieldBackground = ({ visible }) => (
  <div className={`medidocs-starfield${visible ? '' : ' md-background-hidden'}`} aria-hidden="true">
    <div className="medidocs-stars medidocs-stars-small" />
    <div className="medidocs-stars medidocs-stars-medium" />
    <div className="medidocs-stars medidocs-stars-large" />
    <div className="medidocs-nebula" />
  </div>
);

const ImageCarouselBackground = ({ visible }) => {
  const [currentImageIndex, setCurrentImageIndex] = useState(0);

  useEffect(() => {
    const preloadedImages = BACKGROUND_IMAGES.map((src) => {
      const image = new Image();
      image.src = src;
      return image;
    });
    const intervalId = window.setInterval(() => {
      setCurrentImageIndex((index) => (index + 1) % BACKGROUND_IMAGES.length);
    }, 5000);
    return () => {
      window.clearInterval(intervalId);
      preloadedImages.forEach((image) => {
        image.onload = null;
        image.onerror = null;
      });
    };
  }, []);

  return (
    <div className={`medidocs-carousel-bg absolute inset-0 z-0 overflow-hidden bg-gradient-to-br from-blue-100 via-sky-100 to-indigo-100 dark:from-slate-950 dark:via-blue-950 dark:to-slate-900${visible ? '' : ' md-background-hidden'}`} aria-hidden="true">
      {BACKGROUND_IMAGES.map((src, index) => (
        <img
          key={src}
          src={src}
          alt=""
          aria-hidden="true"
          draggable="false"
          decoding="async"
          fetchPriority={index === 0 ? 'high' : 'auto'}
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 ease-in-out"
          style={{
            opacity: index === currentImageIndex ? 1 : 0,
            filter: 'brightness(0.78) saturate(0.92)'
          }}
        />
      ))}
      <div className="absolute inset-0 bg-gradient-to-t from-blue-950/25 via-blue-900/10 to-sky-50/15 dark:from-slate-950/45 dark:via-blue-950/25 dark:to-slate-950/30" />
    </div>
  );
};

const BackgroundImages = ({ variant = 'carousel' }) => (
  <>
    {/* Keep both layers mounted so route changes never restart the background. */}
    <StarfieldBackground visible={variant === 'starfield'} />
    <ImageCarouselBackground visible={variant !== 'starfield'} />
  </>
);

export default BackgroundImages;
