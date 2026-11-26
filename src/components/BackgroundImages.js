import React, { useEffect, useState } from 'react';

const BACKGROUND_IMAGES = [
  'https://images.unsplash.com/photo-1551434678-e076c223a692?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?q=80&w=1600&auto=format&fit=crop',
  'https://images.pexels.com/photos/30902100/pexels-photo-30902100.jpeg?auto=compress&cs=tinysrgb&w=1600',
  'https://images.unsplash.com/photo-1758691461973-553db5285280?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1758691463569-66de91d76452?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1666886573440-16ac24f89e31?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1758691462620-9018c602ed3e?auto=format&fit=crop&w=1600&q=80',
  'https://images.unsplash.com/photo-1758691462667-f2fb90a067ff?auto=format&fit=crop&w=1600&q=80'
];

const BackgroundImages = () => {
  const [currentImageIndex, setCurrentImageIndex] = useState(0);

  // Preload the full carousel so each five-second transition can display an
  // already-fetched image rather than exposing the fallback between slides.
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
    <div
      className="absolute inset-0 z-0 overflow-hidden bg-gradient-to-br from-emerald-950 via-teal-900 to-cyan-950"
      aria-hidden="true"
    >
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
            filter: 'brightness(0.48) saturate(1.05)'
          }}
        />
      ))}
      <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/20 to-black/45" />
    </div>
  );
};

export default BackgroundImages;
