import React, { useEffect, useState } from 'react';
import BackgroundImages from './BackgroundImages';
import { useAuth } from '../context/AuthContext';
import {
  fetchTotalResourceCount,
  fetchCourses,
  fetchTotalUsersCount,
} from '../services/FirestoreService';

const MedicineIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 12h6m2 0a2 2 0 110 4 2 2 0 010-4zM3 6h18a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2z" />
  </svg>
);

const NursingIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 5v14m-7 7h14m-7-7v-7m0-7l-7 7m7-7v7m-7-7V19l7-7" />
  </svg>
);

const LabIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="14" rx="2" ry="2" />
    <line x1="8" y1="8" x2="8" y2="16" />
    <line x1="12" y1="8" x2="12" y2="16" />
    <line x1="16" y1="8" x2="16" y2="16" />
  </svg>
);

const HeroSection = ({ user, onLoginClick, onRegisterClick, onViewChange, onCategorySelect }) => {
  const { userProfile } = useAuth();
  const profilePhoto = userProfile?.photoURL || user?.photoURL || '';
  const displayName = userProfile?.name || user?.displayName || user?.email?.split('@')[0] || 'User';

  const [stats, setStats] = useState({
    documents: { number: '0', label: 'Study Materials', icon: '📚', loading: true },
    courses: { number: '0', label: 'Courses & Programs', icon: '🎓', loading: true },
    students: { number: '0', label: 'Ugandan Students', icon: '👨‍⚕️', loading: true },
    ai: { number: '24/7', label: 'AI Study Assistant', icon: '🤖', loading: false },
  });

  useEffect(() => {
    let mounted = true;

    const loadStats = async () => {
      try {
        const [countResult, coursesResult, usersResult] = await Promise.all([
          fetchTotalResourceCount(false),
          fetchCourses(false),
          fetchTotalUsersCount(false),
        ]);

        if (!mounted) return;

        setStats((prev) => ({
          ...prev,
          documents: {
            ...prev.documents,
            number: countResult.success ? String(countResult.totalDocuments) : '0',
            loading: false,
          },
          courses: {
            ...prev.courses,
            number: coursesResult.success ? String(coursesResult.data.length) : '0',
            loading: false,
          },
          students: {
            ...prev.students,
            number: usersResult.success ? String(usersResult.totalUsers) : '0',
            loading: false,
          },
        }));
      } catch (error) {
        console.error('[HERO] Failed to load stats:', error);
        if (mounted) {
          setStats((prev) => ({
            ...prev,
            documents: { ...prev.documents, loading: false },
            courses: { ...prev.courses, loading: false },
            students: { ...prev.students, loading: false },
          }));
        }
      }
    };

    void loadStats();

    return () => {
      mounted = false;
    };
  }, []);

  const categories = [
    { id: 'medicine', label: 'Medicine', icon: <MedicineIcon />, color: 'from-emerald-500 to-teal-600', bg: 'bg-emerald-500/10 border-emerald-500/20' },
    { id: 'nursing', label: 'Nursing', icon: <NursingIcon />, color: 'from-blue-500 to-indigo-600', bg: 'bg-blue-500/10 border-blue-500/20' },
    { id: 'clinical-laboratory', label: 'Clinical Laboratory', icon: <LabIcon />, color: 'from-purple-500 to-pink-600', bg: 'bg-purple-500/10 border-purple-500/20' },
  ];

  const statList = [
    stats.documents,
    stats.courses,
    stats.students,
    stats.ai,
  ];

  return (
    <section className="relative min-h-[70vh] overflow-hidden">
      <BackgroundImages />
      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 z-10">
        <div className="text-center pt-16 md:pt-24 pb-12 md:pb-20">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-sm font-semibold mb-6">
            <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
            Built for UHPAB & UVTAB students — Ugandan medical courses only
          </div>
          <div className="flex items-center justify-center gap-3 mb-6">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-500/30">
              <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9 21v-6h6v6" /></svg>
            </div>
            <span className="text-3xl md:text-4xl font-extrabold text-white tracking-tight">MediDocs<span className="text-transparent bg-gradient-to-r from-emerald-400 to-teal-500 bg-clip-text">Uganda</span></span>
          </div>
          <h1 className="text-4xl md:text-6xl font-extrabold text-white mb-6 leading-tight">
            Study smarter.{' '}
            <span className="text-transparent bg-gradient-to-r from-emerald-400 via-teal-500 to-cyan-400 bg-clip-text">Pass your medical exams.</span>
          </h1>
          <p className="text-lg md:text-xl text-white/90 mb-10 max-w-2xl mx-auto leading-relaxed">
            Medical education built for UHPAB and UVTAB students. Access course materials, quizzes, flashcards,
            and study resources for Ugandan Medicine, Nursing, and Clinical Laboratory programmes.
          </p>

          {!user ? (
            <div className="flex flex-col sm:flex-row gap-4 justify-center max-w-md mx-auto mb-10 md:mb-12">
              <button
                type="button"
                onClick={onRegisterClick}
                className="flex-1 px-8 py-4 bg-gradient-to-r from-emerald-500 to-teal-600 text-white font-semibold rounded-xl shadow-lg shadow-emerald-500/30 hover:shadow-xl hover:shadow-emerald-500/50 hover:-translate-y-1 transition-all duration-300 flex items-center justify-center gap-2"
                aria-label="Create a free MediDocs account"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8c-1.1 0-2 .9-2 2s.9 2 2 2-2 .9-2 2-2-2-2-2z" /></svg>
                <span>Create free account</span>
              </button>
              <button
                type="button"
                onClick={onLoginClick}
                className="flex-1 px-8 py-4 bg-white text-emerald-700 font-semibold rounded-xl shadow-lg hover:bg-emerald-50 hover:-translate-y-1 transition-all duration-300"
                aria-label="Log in to MediDocs"
              >
                Login
              </button>
            </div>
          ) : (
            <div className="flex justify-center items-center gap-4 mb-10 md:mb-14">
              <div className="flex items-center space-x-3 bg-white/50 backdrop-blur-md rounded-2xl px-6 py-4 border border-white/50 shadow-xl">
                <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 ring-2 ring-emerald-300 bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center justify-center text-white font-bold shadow-lg">
                  {profilePhoto ? <img src={profilePhoto} alt={`${displayName} profile`} className="w-full h-full object-cover" /> : displayName.charAt(0).toUpperCase()}
                </div>
                <div className="text-left">
                  <p className="font-semibold text-gray-900">{displayName}</p>
                  <p className="text-xs text-gray-500">{user.email}</p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 max-w-3xl mx-auto mb-14">
            {statList.map((stat) => {
              const gradients = {
                'Study Materials': 'from-emerald-500 to-teal-600',
                'Courses & Programs': 'from-blue-500 to-indigo-600',
                'Ugandan Students': 'from-purple-500 to-pink-600',
                'AI Study Assistant': 'from-amber-500 to-orange-600'
              };
              return (
                <div
                  key={stat.label}
                  className="relative p-8 rounded-3xl overflow-hidden group transition-all duration-300 hover:-translate-y-1 hover:shadow-2xl"
                >
                  <div className={`absolute inset-0 bg-gradient-to-br ${gradients[stat.label]} opacity-10 group-hover:opacity-20 transition-opacity duration-300`}></div>
                  <div className="relative z-10 flex flex-col items-start">
                    <div className="w-12 h-12 rounded-2xl bg-white/10 backdrop-blur-sm flex items-center justify-center mb-4 border border-white/10 group-hover:border-emerald-400/50 transition-colors">
                      <span className="text-xl">{stat.icon}</span>
                    </div>
                    {stat.loading ? (
                      <span className="block text-3xl font-bold text-white animate-shimmer">--</span>
                    ) : (
                      <span className="block text-4xl font-extrabold text-white">{stat.number}{stat.label === 'AI Study Assistant' ? '' : '+'}</span>
                    )}
                    <span className="mt-3 block text-sm text-white/70 font-medium tracking-wide uppercase">{stat.label}</span>
                  </div>
                  <div className="absolute top-0 right-0 w-full h-full bg-gradient-to-b from-transparent to-black/10 opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"></div>
                </div>
              );
            })}
          </div>

          <div className="max-w-3xl mx-auto mb-14">
            <h2 className="text-2xl font-bold text-white mb-6 text-center drop-shadow-md">Browse Ugandan medical courses</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {categories.map((cat) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => {
                    if (onCategorySelect) {
                      onCategorySelect(cat.id);
                    } else if (onViewChange) {
                      onViewChange('courses');
                    }
                  }}
                  aria-label={`Browse ${cat.label} learning materials`}
                  className={`min-h-48 p-6 sm:p-8 rounded-3xl border border-white/20 bg-gradient-to-br ${cat.color} hover:shadow-xl hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/80 transition-all duration-300 text-left relative overflow-hidden group`}
                >
                  <div className="absolute top-0 right-0 w-32 h-32 bg-white/5 blur-3xl rounded-full -mr-16 -mt-16 group-hover:bg-white/10 transition-all duration-500"></div>
                  <div className="relative z-10 flex flex-col">
                    <div className="w-14 h-14 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center mb-5 border border-white/30 shadow-lg">
                      {cat.icon}
                    </div>
                    <h3 className="font-extrabold text-white text-xl mb-2 leading-tight">{cat.label}</h3>
                    <span className="text-xs font-semibold text-white/90 uppercase tracking-wider group-hover:underline group-hover:text-white">Explore {cat.label} →</span>
                  </div>
                </button>
              )))}
          </div>

          <p className="text-sm text-white/70">Join thousands of Ugandan medical students achieving their dreams</p>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
