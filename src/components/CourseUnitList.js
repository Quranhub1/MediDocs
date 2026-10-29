import React from 'react';
import BackgroundImages from './BackgroundImages';

const CourseUnitList = ({
  courseUnits,
  selectedSemester,
  subLoading,
  onBack,
  onUnitClick,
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
            Back to Semesters
          </button>
          <h2 className="text-3xl font-bold text-gray-800 dark:text-dark-text mb-6">
            {selectedSemester?.name || 'Select a Semester'}
          </h2>
          {subLoading ? (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6">
              {courseUnits.map((unit) => (
                <div
                  key={unit.id}
                  onClick={() => onUnitClick(unit)}
                  className="bg-gradient-to-br from-emerald-400 to-teal-500 p-8 md:p-10 rounded-2xl shadow-lg hover:shadow-2xl hover:scale-105 cursor-pointer transition-all duration-300 border border-emerald-300"
                >
                  <h3 className="text-2xl font-bold text-white">
                    {unit.name || unit.id}
                  </h3>
                  <p className="text-emerald-100 text-base mt-2">
                    Click to view documents
                  </p>
                </div>
              ))}
              {courseUnits.length === 0 && (
                <p className="text-gray-500">
                  No course units found for this semester.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CourseUnitList;
