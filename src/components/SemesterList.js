import React from 'react';
import BackgroundImages from './BackgroundImages';
import Loader from './Loader';

const SemesterList = ({
  semesters,
  selectedCourse,
  subLoading,
  subLoadError,
  onBack,
  onSemesterClick,
  onRetry,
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
            Back to Courses
          </button>
          <h2 className="text-3xl font-bold text-gray-800 dark:text-dark-text mb-6">
            {selectedCourse?.name || 'Select a Course'}
          </h2>
          {subLoading ? (
            <div className="flex justify-center py-8">
              <Loader className="text-emerald-500" label="Loading course content" />
            </div>
          ) : subLoadError ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center dark:border-amber-900 dark:bg-amber-950/30">
              <p className="text-amber-800 dark:text-amber-200">{subLoadError}</p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700"
              >
                Retry loading semesters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6">
              {semesters.map((semester) => (
                <div
                  key={semester.id}
                  onClick={() => onSemesterClick(semester)}
                  className="bg-gradient-to-br from-emerald-400 to-teal-500 p-8 md:p-10 rounded-2xl shadow-lg hover:shadow-2xl hover:scale-105 cursor-pointer transition-all duration-300 border border-emerald-300"
                >
                  <h3 className="text-2xl font-bold text-white">
                    {semester.name || semester.id}
                  </h3>
                  <p className="text-emerald-100 text-base mt-2">
                    Click to view course units
                  </p>
                </div>
              ))}
              {semesters.length === 0 && (
                <p className="text-gray-500">
                  No semesters found for this course.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SemesterList;
