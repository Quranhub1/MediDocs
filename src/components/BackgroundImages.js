import React, { useState, useEffect } from 'react';

  const images = [
    'https://images.unsplash.com/photo-1551434678-e076c223a692?q=80&w=1600&auto=format&fit=crop',
    'https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1559757175-57f0dea29e27?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1579684347692-39c2ca121871?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1551434678-e076c223a692?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1553934489-b97a199e553d?q=80&w=1600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1576914952771-27c1b8e3e5e5?q=80&w=1600&auto=format&fit=crop'
];

const floatingShapes = [
  { class: 'top-20 left-10 w-20 h-20', delay: '0s' },
  { class: 'top-40 right-20 w-16 h-16', delay: '2s' },
  { class: 'bottom-32 left-1/4 w-12 h-12', delay: '4s' },
  { class: 'bottom-20 right-1/3 w-24 h-24', delay: '1s' },
  { class: 'top-1/3 left-1/3 w-8 h-8', delay: '3s' }
];

const BackgroundImages = () => {
  const [currentImageIndex, setCurrentImageIndex] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentImageIndex((prevIndex) => (prevIndex + 1) % images.length);
    }, 40000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div aria-hidden="true" className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
      <div className="absolute inset-0 z-0 bg-gradient-to-br from-emerald-900 via-teal-800 to-cyan-900" />

      <div className="absolute inset-0 z-[1]">
        {images.map((image, index) => (
          <div
            key={image}
            className={`absolute inset-0 transition-[opacity,transform] duration-[2000ms] ease-in-out ${
              index === currentImageIndex ? 'opacity-100 scale-100' : 'opacity-0 scale-105'
            }`}
          >
            <img
              src={image}
              alt=""
              loading={index === 0 ? 'eager' : 'lazy'}
              className="w-full h-full object-cover"
              style={{ filter: 'brightness(0.48) saturate(1.05)' }}
            />
          </div>
        ))}
      </div>

      <div className="absolute inset-0 z-[2] bg-gradient-to-t from-black/65 via-black/15 to-black/45" />

      <div className="absolute inset-0 z-[3] overflow-hidden">
        {floatingShapes.map((shape) => (
          <div
            key={shape.class}
            className={`absolute ${shape.class} rounded-full bg-white/10 backdrop-blur-sm animate-float`}
            style={{
              animationDelay: shape.delay,
              animationDuration: '6s',
              animationIterationCount: 'infinite',
              animationTimingFunction: 'ease-in-out'
            }}
          />
        ))}
      </div>

      <div className="absolute inset-0 z-[4]">
        <div className="absolute top-1/4 left-1/4 w-2 h-2 bg-white/30 rounded-full animate-pulse" />
        <div className="absolute top-1/2 right-1/3 w-3 h-3 bg-teal-300/40 rounded-full animate-pulse" style={{ animationDelay: '1s' }} />
        <div className="absolute bottom-1/3 left-1/2 w-2 h-2 bg-emerald-300/30 rounded-full animate-pulse" style={{ animationDelay: '2s' }} />
        <div className="absolute top-1/3 right-1/4 w-2 h-2 bg-cyan-300/40 rounded-full animate-pulse" style={{ animationDelay: '0.5s' }} />
        <div className="absolute bottom-1/4 right-1/2 w-3 h-3 bg-white/30 rounded-full animate-pulse" style={{ animationDelay: '1.5s' }} />
      </div>
    </div>
  );
};

export default BackgroundImages;
