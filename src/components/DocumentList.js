import React from 'react';
import { BookOpen, Download, ArrowUpRight, FileText } from 'lucide-react';
import BackgroundImages from './BackgroundImages';
import { getDocumentUrl } from '../utils/documentActions';

const FILE_TYPE_COLORS = {
  pdf: { bg: 'bg-red-50 dark:bg-red-900/10', border: 'border-red-100 dark:border-red-800/30', icon: 'text-red-500 dark:text-red-400', accent: 'border-l-4 border-l-red-500' },
  doc: { bg: 'bg-blue-50 dark:bg-blue-900/10', border: 'border-blue-100 dark:border-blue-800/30', icon: 'text-blue-500 dark:text-blue-400', accent: 'border-l-4 border-l-blue-500' },
  docx: { bg: 'bg-blue-50 dark:bg-blue-900/10', border: 'border-blue-100 dark:border-blue-800/30', icon: 'text-blue-500 dark:text-blue-400', accent: 'border-l-4 border-l-blue-500' },
  ppt: { bg: 'bg-orange-50 dark:bg-orange-900/10', border: 'border-orange-100 dark:border-orange-800/30', icon: 'text-orange-500 dark:text-orange-400', accent: 'border-l-4 border-l-orange-500' },
  pptx: { bg: 'bg-orange-50 dark:bg-orange-900/10', border: 'border-orange-100 dark:border-orange-800/30', icon: 'text-orange-500 dark:text-orange-400', accent: 'border-l-4 border-l-orange-500' },
  xls: { bg: 'bg-green-50 dark:bg-green-900/10', border: 'border-green-100 dark:border-green-800/30', icon: 'text-green-500 dark:text-green-400', accent: 'border-l-4 border-l-green-500' },
  xlsx: { bg: 'bg-green-50 dark:bg-green-900/10', border: 'border-green-100 dark:border-green-800/30', icon: 'text-green-500 dark:text-green-400', accent: 'border-l-4 border-l-green-500' },
  txt: { bg: 'bg-gray-50 dark:bg-gray-900/10', border: 'border-gray-100 dark:border-gray-800/30', icon: 'text-gray-500 dark:text-gray-400', accent: 'border-l-4 border-l-gray-500' },
};

const getFileTypeStyle = (doc) => {
  const fileName = String(doc?.title || doc?.fileName || doc?.fileUrl || '');
  const ext = fileName.split('.').pop().toLowerCase();
  return FILE_TYPE_COLORS[ext] || FILE_TYPE_COLORS.txt;
};

const getFileTypeLabel = (doc) => {
  const fileName = String(doc?.title || doc?.fileName || doc?.fileUrl || '');
  const ext = fileName.split('.').pop().toUpperCase() || 'FILE';
  return ext;
};

const DocumentCard = ({ doc, onReadOnline, onDownload }) => {
  const style = getFileTypeStyle(doc);
  const hasUrl = Boolean(getDocumentUrl(doc));
  const isPremium = String(doc?.status || '').toLowerCase() === 'premium';
  const isNew = String(doc?.time || '').toLowerCase() === 'latest';
  const fileTypeLabel = getFileTypeLabel(doc);

  return (
    <article
      className={`
        rounded-2xl border ${style.border} ${style.bg} ${style.accent}
        p-5 sm:p-6 flex flex-col gap-4 transition-all duration-300
        hover:shadow-md hover:-translate-y-1 cursor-pointer group
      `}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${style.icon} bg-white/60 dark:bg-white/5`}>
              <FileText className="w-5 h-5" aria-hidden="true" />
            </div>
            {isNew && (
              <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/20 px-2 py-0.5 rounded-full uppercase tracking-tighter">
                New
              </span>
            )}
            {isPremium && (
              <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 px-2 py-0.5 rounded-full uppercase tracking-tighter">
                Premium
              </span>
            )}
          </div>
          <h3 className="text-base sm:text-lg font-bold text-gray-900 dark:text-dark-text leading-snug group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
            {doc.title || doc.id}
          </h3>
          <p className="text-sm text-gray-600 dark:text-dark-muted leading-relaxed line-clamp-2">
            {doc.description || 'No description available'}
          </p>
        </div>
        <div className="flex items-end gap-2 text-xs">
          <span className={`px-2 py-1 rounded border ${style.border} text-[10px] font-medium uppercase tracking-wider ${style.icon.replace('text-', '')}`}>
            {fileTypeLabel}
          </span>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 w-full pt-2 border-t border-t-transparent/5 sm:border-t-0 sm:border-l ${style.border} pl-0 sm:pl-4">
        <button
          onClick={() => onReadOnline(doc)}
          data-disabled={!hasUrl}
          aria-disabled={!hasUrl}
          disabled={!hasUrl}
          className="group relative isolate inline-flex min-h-11 items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 px-4 py-2.5 font-semibold text-white shadow-lg shadow-emerald-950/15 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-emerald-950/25 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-emerald-600 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-45 sm:flex-1"
        >
          <span
            className="absolute inset-0 -z-10 translate-x-[-120%] skew-x-[-18deg] bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-[120%]"
            aria-hidden="true"
          />
          <BookOpen className="h-4.5 w-4.5 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
          <span>Read Online</span>
        </button>
        <button
          onClick={() => onDownload(doc)}
          data-disabled={!hasUrl}
          aria-disabled={!hasUrl}
          disabled={!hasUrl}
          className="group inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 dark:border-dark-border bg-white/50 dark:bg-white/5 px-4 py-2.5 font-semibold text-gray-900 dark:text-dark-text shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:bg-white/70 dark:hover:bg-white/10 hover:shadow-md active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:focus-visible:ring-emerald-400 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-40 sm:flex-1"
        >
          <Download className="h-4.5 w-4.5 transition-transform duration-300 group-hover:translate-y-0.5 group-hover:scale-110" aria-hidden="true" />
          <span>Download</span>
        </button>
      </div>
    </article>
  );
};

const DocumentList = ({
  documents,
  selectedUnit,
  subLoading,
  onBack,
  onReadOnline,
  onDownload,
}) => {
  return (
    <div className="relative min-h-screen">
      <BackgroundImages />
      <div className="relative z-10 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-gray-900 dark:to-gray-800 min-h-screen py-8">
        <div className="mx-auto max-w-6xl px-4 md:px-6 lg:px-8">
          <button
            onClick={onBack}
            className="mb-6 flex items-center text-emerald-600 hover:text-emerald-700"
          >
            <svg
              className="w-5 h-5 mr-2"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M15 19l-7-7 7-7"
              />
            </svg>
            Back to Course Units
          </button>
          <h2 className="text-3xl font-bold text-gray-800 dark:text-dark-text mb-6">
            {selectedUnit?.name || 'Documents'}
          </h2>
          {documents.length > 0 && (
            <p className="text-sm text-gray-500 dark:text-dark-muted mb-6">
              {documents.length} document{documents.length !== 1 ? 's' : ''} available
            </p>
          )}
          {subLoading ? (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {documents.map((doc) => (
                <DocumentCard
                  key={doc.id}
                  doc={doc}
                  onReadOnline={onReadOnline}
                  onDownload={onDownload}
                />
              ))}
              {documents.length === 0 && (
                <div className="lg:col-span-3 flex flex-col items-center justify-center py-12 text-center">
                  <p className="text-gray-500">No documents found for this course unit.</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DocumentList;
