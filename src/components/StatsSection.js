import React from 'react';

const StatCard = ({ label, sublabel, value, tone, icon }) => {
  const cardToneClasses = {
    emerald: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/30',
    teal: 'bg-teal-500/10 text-teal-700 dark:text-teal-400 border-teal-200 dark:border-teal-900/30',
    blue: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-900/30',
    amber: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900/30',
    emeraldDark: 'bg-emerald-600 text-white border-emerald-500',
  };

  return (
    <div className="md-dashboard-card bg-white dark:bg-dark-card rounded-2xl border border-gray-200 dark:border-dark-border p-5 sm:p-6 hover:shadow-lg transition-all">
      <div className="flex items-center justify-between mb-4">
        <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${cardToneClasses[tone] || cardToneClasses.emerald}`} aria-hidden="true">
          {icon}
        </div>
      </div>
      <div className="flex items-baseline gap-1 mb-2">
        <span className="text-3xl font-black text-gray-900 dark:text-dark-text">{value}</span>
      </div>
      <h3 className="font-semibold text-gray-900 dark:text-dark-text mb-1">{label}</h3>
      <p className="text-sm text-gray-500 dark:text-dark-muted">{sublabel}</p>
    </div>
  );
};

const StatsSection = ({ totalCourses = 0, totalSemesters = 0, totalCourseUnits = 0, totalDocuments = null, statsLoading = false }) => {
  return (
    <section className="py-12 sm:py-16 px-4 bg-white dark:bg-dark-bg transition-colors duration-300">
      <div className="max-w-7xl mx-auto">
        <h2 className="text-3xl font-bold text-center text-gray-800 dark:text-dark-text mb-4">MediDocs at a Glance</h2>
        <p className="text-center text-gray-600 dark:text-dark-muted mb-10 max-w-2xl mx-auto">Medical education resources built for Ugandan students</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
          <StatCard
            label="Main Categories"
            sublabel="Courses"
            value={statsLoading ? '--' : totalCourses}
            tone="emerald"
            icon="📂"
          />
          <StatCard
            label="Academic Periods"
            sublabel="Semesters"
            value={statsLoading ? '--' : totalSemesters}
            tone="teal"
            icon="📅"
          />
          <StatCard
            label="Subject Modules"
            sublabel="Course Units"
            value={statsLoading ? '--' : totalCourseUnits}
            tone="blue"
            icon="📘"
          />
          <StatCard
            label="Study Materials"
            sublabel="Documents & Resources"
            value={statsLoading ? '--' : (totalDocuments !== null && totalDocuments !== undefined && Number.isFinite(Number(totalDocuments)) ? Number(totalDocuments) : '—')}
            tone="amber"
            icon="📄"
          />
        </div>
      </div>
    </section>
  );
};

export default StatsSection;
