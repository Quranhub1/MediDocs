const THUMBNAIL_SIZE = 200;
const THUMBNAIL_QUALITY = 0.8;

const COURSE_COLORS = {
  medicine: 'from-emerald-500 to-teal-600',
  nursing: 'from-blue-500 to-indigo-600',
  'clinical-medicine': 'from-purple-500 to-pink-600',
  'medical-lab': 'from-violet-500 to-purple-600',
  pharmacy: 'from-amber-500 to-orange-600',
};

export const generateImageThumbnail = (file) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > THUMBNAIL_SIZE) {
            height = (height * THUMBNAIL_SIZE) / width;
            width = THUMBNAIL_SIZE;
          }
        } else {
          if (height > THUMBNAIL_SIZE) {
            width = (width * THUMBNAIL_SIZE) / height;
            height = THUMBNAIL_SIZE;
          }
        }

        canvas.width = width;
        canvas.height = height;
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (blob) {
              const thumbnailFile = new File([blob], 'thumb_' + file.name, {
                type: 'image/jpeg',
                lastModified: Date.now()
              });
              resolve({ success: true, file: thumbnailFile, url: URL.createObjectURL(blob) });
            } else {
              reject(new Error('Failed to create thumbnail blob'));
            }
          },
          'image/jpeg',
          THUMBNAIL_QUALITY
        );
      };
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
};

export const generateTextThumbnail = ({ title, courseId, fileType }) => {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = THUMBNAIL_SIZE;
    canvas.height = THUMBNAIL_SIZE;
    const ctx = canvas.getContext('2d');

    const colorKey = (courseId || '').toLowerCase();
    const gradientKey = COURSE_COLORS[colorKey] || 'from-slate-600 to-slate-800';
    const [fromColor, toColor] = gradientKey.split(' ').map(c => c.replace('from-', '').replace('to-', ''));

    const tailwindColors = {
      emerald: '#10b981', teal: '#0d9488', blue: '#3b82f6', indigo: '#4f46e5',
      purple: '#a855f7', pink: '#ec4899', violet: '#8b5cf6', amber: '#f59e0b',
      orange: '#fb923c', rose: '#f43f5e', slate: '#64748b',
    };

    const c1 = tailwindColors[fromColor] || '#64748b';
    const c2 = tailwindColors[toColor] || '#475569';

    const gradient = ctx.createLinearGradient(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
    gradient.addColorStop(0, c1);
    gradient.addColorStop(1, c2);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);

    // Decorative border accent
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, THUMBNAIL_SIZE - 8, THUMBNAIL_SIZE - 8);

    // Icon placeholder (large letter based on file type)
    const typeLetter = fileType === 'pdf' ? 'PDF' : fileType === 'doc' || fileType === 'docx' ? 'DOC' : 'IMG';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillText(typeLetter, THUMBNAIL_SIZE / 2, THUMBNAIL_SIZE * 0.38);

    // Title text - wrap to fit
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 14px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const words = (title || 'Document').split(' ');
    let line = '';
    const lines = [];
    const maxWidth = THUMBNAIL_SIZE - 30;

    for (const word of words) {
      const testLine = line ? line + ' ' + word : word;
      const metrics = ctx.measureText(testLine);
      if (metrics.width > maxWidth && line !== '') {
        lines.push(line);
        line = word;
      } else {
        line = testLine;
      }
    }
    lines.push(line);

    const lineHeight = 18;
    const startY = THUMBNAIL_SIZE / 2 - ((lines.length - 1) * lineHeight) / 2 + 10;

    lines.forEach((l, i) => {
      ctx.fillText(l, THUMBNAIL_SIZE / 2, startY + i * lineHeight);
    });

    // Small file type badge
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath();
    ctx.roundRect(10, THUMBNAIL_SIZE - 30, 40, 16, 6);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(typeLetter, 30, THUMBNAIL_SIZE - 22);

    canvas.toBlob(
      (blob) => {
        if (blob) {
          const thumbnailFile = new File([blob], 'thumb_' + (title || 'document') + '.jpg', {
            type: 'image/jpeg',
            lastModified: Date.now()
          });
          resolve({ success: true, file: thumbnailFile, url: URL.createObjectURL(blob) });
        } else {
          resolve({ success: false, error: 'Failed to create thumbnail blob' });
        }
      },
      'image/jpeg',
      THUMBNAIL_QUALITY
    );
  });
};

export const generateThumbnail = async (file, { title, courseId } = {}) => {
  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();
  const imageExtensions = /(\.(jpg|jpeg|png|gif|webp|svg)$)/i;

  if (fileType.startsWith('image/') || imageExtensions.test(fileName)) {
    return generateImageThumbnail(file);
  }

  // Auto-generate text-based thumbnail for PDFs, docs, and other formats
  const ext = fileName.split('.').pop().toLowerCase();
  const fileTypeLabel = ext === 'pdf' ? 'pdf' : ext === 'doc' || ext === 'docx' ? 'doc' : ext.toUpperCase();
  return generateTextThumbnail({ title: title || file.name, courseId, fileType: fileTypeLabel });
};
