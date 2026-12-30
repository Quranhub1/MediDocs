import React from 'react';
import { useStudy } from '../context/StudyContext';

const getCourseAccent = (courseId) => {
  if (courseId === 'clt1') return 'from-emerald-400 to-teal-500';
  if (courseId === 'clt2') return 'from-teal-400 to-cyan-500';
  if (courseId === 'dip1') return 'from-cyan-400 to-blue-500';
  return 'from-blue-400 to-indigo-500';
};

const getIconBackground = (courseId) => {
  if (courseId === 'clt1') return 'from-emerald-100 to-teal-100 dark:from-emerald-900/40 dark:to-teal-900/30';
  if (courseId === 'clt2') return 'from-teal-100 to-cyan-100 dark:from-teal-900/40 dark:to-cyan-900/30';
  if (courseId === 'dip1') return 'from-cyan-100 to-blue-100 dark:from-cyan-900/40 dark:to-blue-900/30';
  return 'from-blue-100 to-indigo-100 dark:from-blue-900/40 dark:to-indigo-900/30';
};

const getIconColor = (courseId) => {
  if (courseId === 'clt1') return 'text-emerald-600 dark:text-emerald-400';
  if (courseId === 'clt2') return 'text-teal-600 dark:text-teal-400';
  if (courseId === 'dip1') return 'text-cyan-600 dark:text-cyan-400';
  return 'text-blue-600 dark:text-blue-400';
};

const getButtonClass = (courseId) => {
  if (courseId === 'clt1') return 'bg-emerald-500 hover:bg-emerald-600 text-white';
  if (courseId === 'clt2') return 'bg-teal-500 hover:bg-teal-600 text-white';
  if (courseId === 'dip1') return 'bg-cyan-500 hover:bg-cyan-600 text-white';
  return 'bg-blue-500 hover:bg-blue-600 text-white';
};

const CourseGrid = ({ courses, onBrowseClick, emptyMessage }) => {
  const courseList = Array.isArray(courses) ? courses : [];
  const { streak } = useStudy();
  const activityByCourse = streak?.activityByCourse || {};

  const getCourseProgress = (course) => {
    const courseId = String(course?.id || '');
    const courseName = String(course?.name || '');
    const safeKey = (value) => value.replaceAll('.', '_').replaceAll('/', '_').replaceAll('\\\\', '_').slice(0, 120);
    const activity = activityByCourse[safeKey(courseId)] ||
      activityByCourse[safeKey(courseName)] ||
      Object.values(activityByCourse).find((item) =>
        String(item?.courseId || '') === courseId ||
        String(item?.courseName || '') === courseName
      );
    const viewed = Math.max(0, Number(activity?.viewed) || 0);
    const total = Math.max(0, Number(course?.documentCount ?? course?.resourceCount) || 0);
    if (!viewed || !total) return null;
    return Math.min(100, Math.round((viewed / total) * 100));
  };

  return (
    <section className="md-section md-courses-section py-12 px-4 sm:px-6" aria-labelledby="courses-title">
      <div className="max-w-7xl mx-auto">
        <div className="md-section-heading text-center mb-8 sm:mb-10">
          <span className="md-eyebrow">Learn with MediDocs</span>
          <h2 id="courses-title" className="text-3xl sm:text-4xl font-extrabold text-gray-800 dark:text-dark-text mt-2 mb-3">
            Our Courses
          </h2>
          <p className="text-gray-600 dark:text-dark-muted max-w-2xl mx-auto leading-relaxed">
            Choose from medical education programs and study materials designed for Ugandan students.
          </p>
        </div>

        {courseList.length > 0 ? (
          <div className="md-course-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5 lg:gap-6">
            {courseList.map((course, index) => {
              const accent = getCourseAccent(course.id);
              const iconBackground = getIconBackground(course.id);
              const iconColor = getIconColor(course.id);
              const buttonClass = getButtonClass(course.id);

              return (
                <article
                  key={course.id}
                  className="md-course-card bg-white dark:bg-dark-card rounded-2xl shadow-sm hover:shadow-xl transition-all duration-300 border border-gray-100 dark:border-dark-border overflow-hidden group flex flex-col h-full"
                  style={{ '--md-delay': Math.min(index, 7) * 60 + 'ms' }}
                >
                  <div className={'h-1.5 bg-gradient-to-r ' + accent} />

                  <div className="p-5 sm:p-6 flex flex-col flex-1">
                    <div
                      className={'w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br ' + iconBackground + ' flex items-center justify-center mb-4 group-hover:scale-105 transition-transform duration-300'}
                      aria-hidden="true"
                    >
                      <svg className={'w-7 h-7 ' + iconColor} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M4 19.5A2.5 2.5 0 016.5 17H20M6.5 2H20v17H6.5A2.5 2.5 0 014 16.5v-12A2.5 2.5 0 016.5 2z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M8 6h8M8 10h8M8 14h5" />
                      </svg>
                    </div>

                    <div className="mb-2">
                      {(course.code || course.courseCode || course.courseId) && (
                        <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-900/30 px-2 py-1 text-xs font-semibold tracking-wide text-blue-700 dark:text-blue-300 mb-2">
                          Code: {course.code || course.courseCode || course.courseId}
                        </span>
                      )}
                      <h3 className="text-base sm:text-lg font-bold text-gray-800 dark:text-dark-text leading-snug group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                        {course.name}
                      </h3>
                    </div>

                    <p className="text-gray-600 dark:text-dark-muted text-sm mb-4 leading-relaxed line-clamp-2">
                      {course.description || `${course.unitCount || 0} study units across ${course.semesters || 0} semesters`}
                    </p>

                    {(() => {
                      const progress = getCourseProgress(course);
                      return progress !== null ? (
                        <div className="mb-4" aria-label={`Course progress: ${progress}%`}>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-gray-500 dark:text-dark-muted">Progress</span>
                            <span className="font-medium text-gray-900 dark:text-dark-text">{progress}%</span>
                          </div>
                          <div
                            className="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden"
                            role="progressbar"
                            aria-valuenow={progress}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`Course progress ${progress}%`}
                          >
                            <div className="h-full bg-emerald-500 dark:bg-emerald-400 transition-[width] duration-300" style={{ width: `${progress}%` }} />
                          </div>
                        </div>
                      ) : null;
                    })()}

                    <div className="flex flex-wrap gap-2 mb-5" aria-label="Course details">
                      {(course.level || course.qualification || course.award) && (
                        <span className="px-2.5 py-1 rounded text-[10px] font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 uppercase tracking-wider">
                          {course.level || course.qualification || course.award}
                        </span>
                      )}
                      {(course.duration || course.durationText || Number(course.semesters) > 0) && (
                        <span className="px-2.5 py-1 rounded text-[10px] font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 uppercase tracking-wider">
                          {course.duration || course.durationText || `${course.semesters} Semesters`}
                        </span>
                      )}
                      {(Number(course.documentCount ?? course.resourceCount) > 0) && (
                        <span className="px-2.5 py-1 rounded text-[10px] font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 uppercase tracking-wider">
                          {Number(course.documentCount ?? course.resourceCount)} Materials
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      className={'mt-auto w-full min-h-12 py-3 px-4 rounded-xl font-semibold transition-all duration-200 shadow-sm hover:shadow-md active:scale-[.98] ' + buttonClass}
                      onClick={() => {
                        if (typeof onBrowseClick === 'function') {
                          onBrowseClick(course);
                        }
                      }}
                    >
                      Browse materials
                      <span aria-hidden="true" className="ml-1">→</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="md-empty-state bg-white dark:bg-dark-card border border-dashed border-gray-200 dark:border-dark-border rounded-2xl p-8 text-center">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 flex items-center justify-center text-2xl" aria-hidden="true">📚</div>
            <h3 className="font-bold text-gray-800 dark:text-dark-text mt-4">{emptyMessage ? 'No matching courses' : 'Courses are being prepared'}</h3>
            <p className="text-sm text-gray-500 dark:text-dark-muted mt-1">{emptyMessage || 'New learning materials will appear here when they are available.'}</p>
          </div>
        )}
      </div>
    </section>
  );
};

export default CourseGrid;
