import React from 'react';
import { BookOpen, Download, ArrowUpRight } from 'lucide-react';
import BackgroundImages from './BackgroundImages';
import { getDocumentUrl } from '../utils/documentActions';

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
          {subLoading ? (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-8">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="bg-gradient-to-br from-emerald-500 to-teal-600 p-8 md:p-10 rounded-2xl shadow-lg hover:shadow-2xl transition-all border border-emerald-400"
                >
                  <h3 className="text-2xl font-bold text-white mb-3">
                    {doc.title || doc.id}
                  </h3>
                  <p className="text-emerald-100 text-base mb-6">
                    {doc.description || 'No description'}
                  </p>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <button
                      onClick={() => onReadOnline(doc)}
                      data-disabled={!getDocumentUrl(doc)}
                      aria-disabled={!getDocumentUrl(doc)}
                      className="group relative isolate inline-flex min-h-12 items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 px-5 py-3 font-bold text-white shadow-lg shadow-emerald-950/15 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-emerald-950/25 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-emerald-600 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-45"
                    >
                      <span
                        className="absolute inset-0 -z-10 translate-x-[-120%] skew-x-[-18deg] bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-[120%]"
                        aria-hidden="true"
                      />
                      <BookOpen
                        className="h-5 w-5 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110"
                        aria-hidden="true"
                      />
                      <span>Read Online</span>
                      <ArrowUpRight
                        className="h-4 w-4 opacity-70 transition-all duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      onClick={() => onDownload(doc)}
                      data-disabled={!getDocumentUrl(doc)}
                      aria-disabled={!getDocumentUrl(doc)}
                      className="group inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/50 bg-emerald-950/25 px-5 py-3 font-bold text-white shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:bg-emerald-950/40 hover:shadow-lg active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-emerald-600 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-45"
                    >
                      <Download
                        className="h-5 w-5 transition-transform duration-300 group-hover:translate-y-0.5 group-hover:scale-110"
                        aria-hidden="true"
                      />
                      <span>Download</span>
                    </button>
                  </div>
                </div>
              ))}
              {documents.length === 0 && (
                <p className="text-gray-500">
                  No documents found for this course unit.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DocumentList;
