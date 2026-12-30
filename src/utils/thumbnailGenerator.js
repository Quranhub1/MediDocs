const THUMBNAIL_SIZE = 1200;
const THUMBNAIL_QUALITY = 0.92;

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

export const generatePdfFirstPageThumbnail = async (file) => {
  const isPdf = Boolean(file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')));
  if (!isPdf) {
    throw new Error('A PDF file is required to generate a first-page preview.');
  }

  const pdfjs = await import(/* webpackIgnore: true */ '/lib/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/lib/pdfjs/pdf.worker.min.mjs';

  const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const pdf = await loadingTask.promise;
  try {
    if (!pdf.numPages) throw new Error('The PDF does not contain any pages.');
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, 1200 / baseViewport.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not create the PDF thumbnail canvas.');

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport }).promise;

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Could not encode the PDF first-page preview.')), 'image/jpeg', 0.92);
    });
    const safeBaseName = file.name.replace(/\\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-120) || 'document';
    const thumbnailFile = new File([blob], safeBaseName + '_page-1.jpg', { type: 'image/jpeg', lastModified: Date.now() });
    return { success: true, file: thumbnailFile, url: URL.createObjectURL(blob) };
  } finally {
    // PDF.js exposes destroy() on the loading task. Some bundled PDF.js
    // builds do not expose destroy() on the resolved PDFDocumentProxy.
    if (loadingTask && typeof loadingTask.destroy === 'function') {
      await loadingTask.destroy();
    } else if (pdf && typeof pdf.cleanup === 'function') {
      await pdf.cleanup();
    }
  }
};

export const generateThumbnail = async (file, { title, courseId } = {}) => {
  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();
  const imageExtensions = /(\.(jpg|jpeg|png|gif|webp|svg)$)/i;

  if (fileType.startsWith('image/') || imageExtensions.test(fileName)) {
    return generateImageThumbnail(file);
  }

  // PDF thumbnails must show the actual first page, not a generated title card.
  if (fileType === 'application/pdf' || fileName.endsWith('.pdf')) {
    return generatePdfFirstPageThumbnail(file);
  }

  // Keep the existing generated cover treatment for non-PDF document formats.
  const ext = fileName.split('.').pop().toLowerCase();
  const fileTypeLabel = ext === 'doc' || ext === 'docx' ? 'doc' : ext.toUpperCase();
  return generateTextThumbnail({ title: title || file.name, courseId, fileType: fileTypeLabel });
};
