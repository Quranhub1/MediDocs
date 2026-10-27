import React, { useEffect, useState } from 'react';
import BackgroundImages from './BackgroundImages';
import { useAuth } from '../context/AuthContext';
import {
  fetchTotalResourceCount,
  fetchCourses,
  fetchTotalUsersCount,
} from '../services/FirestoreService';

const BookIcon = () => (
  <svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 4.8A2.8 2.8 0 0 1 6.8 2H20v17H6.8A2.8 2.8 0 0 0 4 21.8z" />
    <path d="M4 5v16.8M8 6h8M8 10h7" />
    <path d="M4 18.5a2.8 2.8 0 0 1 2.8-2.8H20" />
  </svg>
);

const GradCapIcon = () => (
  <svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="m2 9 10-5 10 5-10 5L2 9Z" />
    <path d="M6 11v5c3.6 2.8 8.4 2.8 12 0v-5" />
    <path d="M22 9v6" />
  </svg>
);

const StethoscopeIcon = () => (
  <svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 3v5a5 5 0 0 0 10 0V3" />
    <path d="M4 3h4M14 3h4" />
    <path d="M11 13v2a5 5 0 0 0 10 0v-2" />
    <circle cx="21" cy="11" r="2" />
    <path d="M11 20H9a4 4 0 0 1-4-4v-2" />
  </svg>
);

const RobotIcon = () => (
  <svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="7" width="16" height="13" rx="3" />
    <path d="M12 3v4M9 3h6M2 12v4M22 12v4" />
    <circle cx="9" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="15" cy="12" r="1" fill="currentColor" stroke="none" />
    <path d="M9 16h6" />
  </svg>
);

const PharmacyIcon = () => (
  <svg aria-hidden="true" className="h-6 w-6 drop-shadow-sm sm:h-7 sm:w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.5 3.5a4.95 4.95 0 0 1 7 7l-6 6a4.95 4.95 0 0 1-7-7z" />
    <path d="m8 6 7 7M14 3l7 7" />
    <path d="M3.5 16.5a4.95 4.95 0 0 0 7 7l2-2" />
  </svg>
);

const ClinicalMedicineIcon = () => (
  <svg aria-hidden="true" className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 3v5a5 5 0 0 0 10 0V3" />
    <path d="M5 3h4M15 3h4" />
    <path d="M12 13v2a5 5 0 0 0 10 0v-2" />
    <circle cx="22" cy="11" r="2" />
    <path d="M7 13v2a5 5 0 0 0 5 5h2" />
  </svg>
);

const MedicalLabIcon = () => (
  <svg aria-hidden="true" className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 3h6M10 3v6l-5.5 9.2A2.5 2.5 0 0 0 6.6 22h10.8a2.5 2.5 0 0 0 2.1-3.8L14 9V3" />
    <path d="M7.5 16h9M9 13h6" />
    <circle cx="10" cy="18.5" r=".6" fill="currentColor" />
    <circle cx="14.5" cy="17.5" r=".6" fill="currentColor" />
  </svg>
);

const NursingIcon = () => (
  <svg aria-hidden="true" className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20.8 8.8c0 5.8-8.8 11.2-8.8 11.2S3.2 14.6 3.2 8.8A4.8 4.8 0 0 1 12 6.2a4.8 4.8 0 0 1 8.8 2.6Z" />
    <path d="M12 8v8M8 12h8" />
  </svg>
);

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
    { id: 'pharmacy', label: 'Pharmacy', subtitle: 'Medicines, therapeutics & dispensing', color: 'from-emerald-500 to-teal-700', icon: <PharmacyIcon />, iconBg: 'bg-emerald-300/15', accent: 'text-emerald-200' },
    { id: 'clinical-medicine', label: 'Clinical Medicine', subtitle: 'Diagnosis, treatment & patient care', color: 'from-blue-500 to-indigo-700', icon: <ClinicalMedicineIcon />, iconBg: 'bg-blue-300/15', accent: 'text-blue-200' },
    { id: 'medical-lab', label: 'Medical Laboratory', subtitle: 'Diagnostics, specimens & analysis', color: 'from-violet-500 to-purple-700', icon: <MedicalLabIcon />, iconBg: 'bg-violet-300/15', accent: 'text-violet-200' },
    { id: 'nursing', label: 'Nursing', subtitle: 'Clinical skills & patient support', color: 'from-rose-500 to-pink-700', icon: <NursingIcon />, iconBg: 'bg-rose-300/15', accent: 'text-rose-200' },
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
              <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M9 21v-6h6v6" />
              </svg>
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
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 8c-1.1 0-2 .9-2 2s.9 2 2 2-2 .9-2 2-2-2-2-2z" />
                </svg>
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
            {statList.map((stat) => (
              <div key={stat.label} className="p-5 sm:p-6 rounded-2xl bg-slate-950/25 border border-white/15 shadow-md backdrop-blur-sm hover:bg-slate-950/30 hover:shadow-xl transition-all duration-300 group relative overflow-hidden">
                <div className="absolute inset-0 bg-gradient-to-br from-white/0 to-white/10 group-hover:to-white/20 transition-colors duration-300"></div>
                <div className="relative z-10 flex flex-col items-start">
                  <div className={`w-12 h-12 rounded-2xl bg-gradient-to-br ${stat.color} flex items-center justify-center mb-4 border border-white/25 shadow-lg shadow-black/15 text-white transition-transform duration-300 group-hover:scale-105` }>
                    {stat.icon}
                  </div>
                  {stat.loading || stat.number === '0' ? (
                    <span className="block text-3xl sm:text-4xl font-extrabold text-white animate-shimmer">--</span>
                  ) : (
                    <span className="block text-3xl sm:text-4xl font-extrabold text-white">{stat.number}{stat.label === 'AI Study Assistant' ? '' : '+'}</span>
                  )}
                  <span className="mt-3 block text-xs sm:text-sm text-white/80 font-semibold tracking-wide uppercase">{stat.label}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="max-w-7xl mx-auto mb-14">
            <div className="text-center mb-7">
              <p className="text-sm font-bold uppercase tracking-[0.22em] text-emerald-300 mb-2">Find your programme</p>
              <h2 className="text-2xl md:text-3xl font-extrabold text-white drop-shadow-md">Explore medical courses</h2>
              <p className="mt-2 text-sm sm:text-base text-white/70">Study resources tailored to your field.</p>
            </div>
            <div className="grid grid-cols-4 gap-2 sm:gap-3 lg:gap-4">
              {categories.map((cat, index) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => onViewChange?.('courses')}
                  aria-label={`Browse ${cat.label} learning materials`}
                  style={{ animationDelay: `${index * 80}ms` }}
                  className={`group relative isolate min-h-44 overflow-hidden rounded-2xl border border-white/20 bg-gradient-to-br ${cat.color} px-2 py-4 text-center shadow-md shadow-slate-950/15 transition-all duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-slate-950/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 sm:min-h-48 sm:px-3 sm:py-5` }
                >
                  <span aria-hidden="true" className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-white/10 blur-2xl transition-transform duration-500 group-hover:scale-125" />
                  <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-24 w-24 rounded-full bg-black/10 blur-2xl" />
                  <div className="relative z-10 flex h-full flex-col">
                    <div className={`mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-white/25 ${cat.iconBg} text-white shadow-lg shadow-black/10 backdrop-blur-sm transition-all duration-300 group-hover:scale-110 group-hover:-rotate-3 sm:h-12 sm:w-12` }>
                      {cat.icon}
                    </div>
                    <h3 className="text-xs font-extrabold leading-tight text-white sm:text-sm lg:text-base">{cat.label}</h3>
                    <p className="mt-1 hidden text-xs leading-snug text-white/80 sm:block lg:text-sm">{cat.subtitle}</p>
                    <span className={`mt-3 inline-flex items-center justify-center gap-1 text-[9px] font-extrabold uppercase tracking-tight ${cat.accent} sm:text-[10px] lg:text-xs`}>
                      Explore programme
                      <svg aria-hidden="true" className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <p className="text-sm text-white/70">Join thousands of Ugandan medical students achieving their dreams</p>
        </div>
      </div>
    </section>
  );
};

export default HeroSection;
