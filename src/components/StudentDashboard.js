import React from 'react';
import { BookOpen, Bookmark, Clock3, Flame, FileText, Layers3, Brain, ClipboardCheck, ArrowRight, History } from 'lucide-react';

const formatStudyTime = (minutes = 0) => {
  const total = Math.max(0, Number(minutes) || 0);
  const hours = Math.floor(total / 60);
  const remaining = total % 60;
  if (hours && remaining) return `${hours}h ${remaining}m`;
  if (hours) return `${hours}h`;
  return `${remaining}m`;
};

const formatViewedAt = (value) => {
  if (!value) return 'Recently viewed';
  const date = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return 'Recently viewed';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const StudentDashboard = ({
  recentDocuments = [],
  bookmarks = [],
  streak = {},
  studyNotes = [],
  flashcards = [],
  quizzes = [],
  onOpenDocument,
  onOpenBookmark,
  onBrowseCourses,
  onOpenLearning
}) => {
  const recent = recentDocuments.slice(0, 4);
  const saved = bookmarks.slice(0, 3);

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8" aria-labelledby="student-dashboard-title">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between mb-5">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">Your learning space</p>
          <h2 id="student-dashboard-title" className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-dark-text">Welcome back</h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-dark-muted">Pick up where you left off and keep your study progress moving.</p>
        </div>
        <button type="button" onClick={onBrowseCourses} className="inline-flex items-center gap-2 self-start sm:self-auto rounded-lg border border-emerald-600 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-900/20">
          Browse courses <ArrowRight size={16} />
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-4">
          <div className="flex items-center gap-2 text-orange-600"><Flame size={18} /><span className="text-xs font-semibold uppercase tracking-wide">Study streak</span></div>
          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-dark-text">{Number(streak.current) || 0} days</p>
          <p className="text-xs text-gray-500 dark:text-dark-muted">Best: {Number(streak.longest) || 0} days</p>
        </div>
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-4">
          <div className="flex items-center gap-2 text-blue-600"><Clock3 size={18} /><span className="text-xs font-semibold uppercase tracking-wide">Study time</span></div>
          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-dark-text">{formatStudyTime(streak.totalStudyTime)}</p>
          <p className="text-xs text-gray-500 dark:text-dark-muted">Recorded learning time</p>
        </div>
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-4">
          <div className="flex items-center gap-2 text-emerald-600"><BookOpen size={18} /><span className="text-xs font-semibold uppercase tracking-wide">Documents read</span></div>
          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-dark-text">{Number(streak.documentsViewed) || 0}</p>
          <p className="text-xs text-gray-500 dark:text-dark-muted">Unique documents opened</p>
        </div>
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-4">
          <div className="flex items-center gap-2 text-violet-600"><Bookmark size={18} /><span className="text-xs font-semibold uppercase tracking-wide">Saved materials</span></div>
          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-dark-text">{bookmarks.length}</p>
          <p className="text-xs text-gray-500 dark:text-dark-muted">Your bookmarked documents</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="lg:col-span-3 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-5">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2"><History size={19} className="text-emerald-600" /><h3 className="font-bold text-gray-900 dark:text-dark-text">Recently viewed</h3></div>
            <span className="text-xs text-gray-500 dark:text-dark-muted">Last 6 documents</span>
          </div>
          {recent.length ? (
            <div className="space-y-2">
              {recent.map((item) => {
                const canReopen = typeof onOpenDocument === 'function';
                return (
                  <button
                    key={item.documentId || item.id}
                    type="button"
                    disabled={!canReopen}
                    onClick={() => onOpenDocument?.(item)}
                    className="group flex w-full items-center gap-3 rounded-xl border border-gray-100 dark:border-gray-700 p-3 text-left transition-colors hover:border-emerald-300 hover:bg-emerald-50/60 disabled:cursor-not-allowed disabled:opacity-60 dark:hover:bg-emerald-900/10"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-800">
                      {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt={item.title || "Study document thumbnail"} className="h-full w-full object-cover" loading="lazy" /> : <FileText size={19} className="text-gray-500" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-gray-900 dark:text-dark-text">{item.title || 'Study document'}</span>
                      <span className="mt-0.5 block truncate text-xs text-gray-500 dark:text-dark-muted">{[item.courseName, item.unitName].filter(Boolean).join(' · ') || 'Study material'} · {formatViewedAt(item.lastViewedAt)}</span>
                    </span>
                    <ArrowRight size={16} className="shrink-0 text-gray-400 group-hover:text-emerald-600" />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl bg-gray-50 dark:bg-gray-800/60 px-4 py-8 text-center">
              <BookOpen size={25} className="mx-auto mb-2 text-gray-400" />
              <p className="text-sm font-medium text-gray-700 dark:text-dark-text">No reading history yet</p>
              <p className="mt-1 text-xs text-gray-500 dark:text-dark-muted">Open a study document and it will appear here.</p>
              <button type="button" onClick={onBrowseCourses} className="mt-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Explore courses</button>
            </div>
          )}
        </div>

        <div className="lg:col-span-2 space-y-5">
          <div className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2"><Bookmark size={18} className="text-violet-600" /><h3 className="font-bold text-gray-900 dark:text-dark-text">Saved materials</h3></div>
              <span className="text-xs text-gray-500">{bookmarks.length} saved</span>
            </div>
            {saved.length ? (
              <div className="space-y-2">
                {saved.map((item) => (
                  <button key={item.id} type="button" onClick={() => onOpenBookmark?.(item)} className="flex w-full items-center gap-3 rounded-lg bg-gray-50 dark:bg-gray-800/60 p-3 text-left hover:bg-emerald-50 dark:hover:bg-emerald-900/20">
                    {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt={item.title || "Saved document thumbnail"} className="h-9 w-9 rounded-md object-cover" loading="lazy" /> : <FileText size={18} className="shrink-0 text-gray-500" />}
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-800 dark:text-dark-text">{item.title || 'Saved document'}</span>
                    <ArrowRight size={15} className="shrink-0 text-gray-400" />
                  </button>
                ))}
              </div>
            ) : <p className="text-sm text-gray-500 dark:text-dark-muted">Bookmark documents to keep them together here.</p>}
            <button type="button" onClick={onBrowseCourses} className="mt-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Find study materials</button>
          </div>

          <div className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-dark-card p-5">
            <div className="flex items-center gap-2 mb-3"><Layers3 size={18} className="text-blue-600" /><h3 className="font-bold text-gray-900 dark:text-dark-text">Study tools</h3></div>
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-3 text-center"><FileText size={17} className="mx-auto mb-1 text-blue-600" /><p className="text-lg font-bold text-gray-900 dark:text-dark-text">{studyNotes.length}</p><p className="text-[11px] text-gray-500">Notes</p></div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-3 text-center"><Brain size={17} className="mx-auto mb-1 text-violet-600" /><p className="text-lg font-bold text-gray-900 dark:text-dark-text">{flashcards.length}</p><p className="text-[11px] text-gray-500">Cards</p></div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-3 text-center"><ClipboardCheck size={17} className="mx-auto mb-1 text-emerald-600" /><p className="text-lg font-bold text-gray-900 dark:text-dark-text">{quizzes.length}</p><p className="text-[11px] text-gray-500">Quizzes</p></div>
            </div>
            <button type="button" onClick={onOpenLearning} className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Open study resources <ArrowRight size={15} /></button>
          </div>
        </div>
      </div>
    </section>
  );
};

export default StudentDashboard;
