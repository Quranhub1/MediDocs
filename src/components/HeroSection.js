import React, { useEffect, useState } from 'react';
import BackgroundImages from './BackgroundImages';
import { useAuth } from '../context/AuthContext';
import { BookIcon, GradCapIcon, StethoscopeIcon, RobotIcon, MedicineCatIcon, NursingCatIcon, LabCatIcon } from './icons';
import {
  fetchTotalResourceCount,
  fetchCourses,
  fetchTotalUsersCount,
} from '../services/FirestoreService';

const HeroSection = ({ user, onLoginClick, onRegisterClick, onViewChange }) => {
  const { userProfile } = useAuth();
  const profilePhoto = userProfile?.photoURL || user?.photoURL || '';
  const displayName = userProfile?.name || user?.displayName || user?.email?.split('@')[0] || 'User';

  const [stats, setStats] = useState({
    documents: { number: '0', label: 'Study Materials', icon: <BookIcon />, color: 'from-emerald-500 to-teal-600', loading: true },
    courses: { number: '0', label: 'Courses & Programs', icon: <GradCapIcon />, color: 'from-blue-500 to-indigo-600', loading: true },
    students: { number: '0', label: 'Ugandan Students', icon: <StethoscopeIcon />, color: 'from-purple-500 to-pink-600', loading: true },
    ai: { number: '24/7', label: 'AI Study Assistant', icon: <RobotIcon />, color: 'from-amber-500 to-orange-600', loading: false },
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
    { id: 'medicine', label: 'Medicine', color: 'from-emerald-500 to-teal-600', icon: <MedicineCatIcon /> },
    { id: 'nursing', label: 'Nursing', color: 'from-blue-500 to-indigo-600', icon: <NursingCatIcon /> },
    { id: 'laboratory', label: 'Clinical Laboratory', color: 'from-purple-500 to-pink-600', icon: <LabCatIcon /> },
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
              <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9 21v-6h6v6" /></svg>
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
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8c-1.1 0-2 .9-2 2s.9 2 2 2-2 .9-2 2-2-2-2-2z" /></svg>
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
            {stats.map((stat) => (
              <div key={stat.label} className="p-8 rounded-3xl bg-white/5 border border-white/10 shadow-sm hover:shadow-md transition-all duration-300 group relative overflow-hidden">
                <div className="absolute inset-0 bg-gradient-to-br from-white/0 to-white/10 group-hover:to-white/20 transition-colors duration-300"></div>
                <div className="relative z-10 flex flex-col items-start">
                  <div className="w-14 h-14 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center mb-6 border border-white/20 shadow-lg">
                    {stat.icon}
                  </div>
                  {stat.loading || stat.number === '0' ? (
                    <span className="block text-4xl font-extrabold text-white animate-shimmer">--</span>
                  ) : (
                    <span className="block text-4xl font-extrabold text-white">{stat.number}{stat.label === 'AI Study Assistant' ? '' : '+'}</span>
                  )}
                  <span className="mt-4 block text-sm text-white/80 font-medium tracking-wide uppercase">{stat.label}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="max-w-3xl mx-auto mb-14">
            <div className="text-center mb-7">
              <p className="text-sm font-bold uppercase tracking-[0.22em] text-emerald-300 mb-2">Find your programme</p>
              <h2 className="text-2xl md:text-3xl font-extrabold text-white drop-shadow-md">Explore medical courses</h2>
              <p className="mt-2 text-sm sm:text-base text-white/70">Study resources tailored to your field.</p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-2 xl:grid-cols-4 gap-3 lg:gap-4">
              {categories.map((cat, index) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => onViewChange?.('courses')}
                  aria-label={`Browse ${cat.label} learning materials`}
                  style={{ animationDelay: `${index * 80}ms` }}
                  className={`group relative isolate min-h-36 overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-br ${cat.color} p-4 text-left shadow-md shadow-slate-950/15 transition-all duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-slate-950/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 sm:min-h-40 sm:p-4`}
                >
                  <span aria-hidden="true" className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-white/10 blur-2xl transition-transform duration-500 group-hover:scale-125" />
                  <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-24 w-24 rounded-full bg-black/10 blur-2xl" />
                  <div className="relative z-10 flex h-full flex-col">
                    <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-white/20 ${cat.iconBg} text-white shadow-inner backdrop-blur-sm transition-transform duration-300 group-hover:scale-105 group-hover:-rotate-3`}>
                      {cat.icon}
                    </div>
                    <h3 className="text-base font-extrabold leading-tight text-white sm:text-lg">{cat.label}</h3>
                    <p className="mt-1 text-xs leading-snug text-white/80 sm:text-sm">{cat.subtitle}</p>
                    <span className={`mt-3 inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.08em] ${cat.accent} sm:text-xs`}>
                      Explore programme
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19l-7-7 7-7" /></svg>
                    </span>
                  </div>
                </button>
              ))}
            )}
          </div>

          <p className="text-sm text-white/70">Join thousands of Ugandan medical students achieving their dreams</p>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
