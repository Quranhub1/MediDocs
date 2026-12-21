import React, { useEffect, useRef, useState } from 'react';
import BackgroundImages from './BackgroundImages';
import { useAuth } from '../context/AuthContext';
import {
  BookOpen,
  GraduationCap,
  Stethoscope,
  Bot,
  Activity,
  Microscope,
  HeartPulse,
  Plus,
  ArrowRight,
} from 'lucide-react';
import {
  fetchTotalResourceCount,
  fetchCourses,
  fetchTotalUsersCount,
} from '../services/FirestoreService';

const HeroSection = ({ user, onLoginClick, onRegisterClick, onViewChange }) => {
  const { userProfile, isAuthenticated } = useAuth();
  const profilePhoto = userProfile?.photoURL || user?.photoURL || '';
  const displayName = userProfile?.name || user?.displayName || user?.email?.split('@')[0] || 'User';

  const [stats, setStats] = useState({
    documents: { number: '0', label: 'Study Materials', icon: <BookOpen className="w-8 h-8 text-emerald-400" />, color: 'from-emerald-500 to-teal-600', loading: true },
    courses: { number: '0', label: 'Courses & Programs', icon: <GraduationCap className="w-8 h-8 text-blue-400" />, color: 'from-blue-500 to-indigo-600', loading: true },
    students: { number: '0', label: 'Ugandan Students', icon: <Stethoscope className="w-8 h-8 text-purple-400" />, color: 'from-purple-500 to-pink-600', loading: true },
    ai: { number: '24/7', label: 'AI Study Assistant', icon: <Bot className="w-8 h-8 text-amber-400" />, color: 'from-amber-500 to-orange-600', loading: false },
  });

  const [animatedStats, setAnimatedStats] = useState({
    documents: 0,
    courses: 0,
    students: 0,
    ai: 0,
  });

  const animationRefs = useRef({
    documents: null,
    courses: null,
    students: null,
    ai: null,
  });

  useEffect(() => {
    let mounted = true;

    const loadStats = async () => {
      // Fetch each stat in complete isolation so one failure cannot leak into another card
      let documentCount = '0';
      try {
        const docResult = await fetchTotalResourceCount(false);
        documentCount = docResult.success ? String(docResult.totalDocuments) : '0';
      } catch (e) {
        console.error('[HERO] Documents count failed:', e);
      }

      let courseCount = '0';
      try {
        const coursesResult = await fetchCourses(false);
        courseCount = coursesResult.success ? String(coursesResult.data.length) : '0';
      } catch (e) {
        console.error('[HERO] Courses count failed:', e);
      }

      let studentCount = null;
      try {
        const usersResult = await fetchTotalUsersCount(false);
        if (usersResult.success && Number.isFinite(Number(usersResult.totalUsers))) {
          studentCount = String(Math.max(0, Number(usersResult.totalUsers)));
        } else {
          console.warn('[HERO] Student count unavailable:', usersResult.error || 'No count returned');
        }
      } catch (e) {
        console.error('[HERO] Students count failed:', e);
      }

      if (!mounted) return;

      setStats((prevStats) => ({
        ...prevStats,
        documents: { ...prevStats.documents, number: documentCount, loading: false },
        courses: { ...prevStats.courses, number: courseCount, loading: false },
        students: studentCount === null
          ? { ...prevStats.students, loading: false }
          : { ...prevStats.students, number: studentCount, loading: false },
      }));

      // Trigger count-up animation for each stat
      const animateStat = (key, target) => {
        const targetNum = Number(target) || 0;
        const startTime = performance.now();
        const duration = 1500;

        const step = (now) => {
          if (!mounted || !animationRefs.current[key]) return;
          const elapsed = now - startTime;
          const progress = Math.min(elapsed / duration, 1);
          const current = Math.floor(progress * targetNum);
          setAnimatedStats((prev) => ({ ...prev, [key]: current }));

          if (progress < 1) {
            animationRefs.current[key] = requestAnimationFrame(step);
          } else {
            setAnimatedStats((prev) => ({ ...prev, [key]: targetNum }));
          }
        };
        animationRefs.current[key] = requestAnimationFrame(step);
      };

      if (documentCount !== '0') animateStat('documents', documentCount);
      if (courseCount !== '0') animateStat('courses', courseCount);
      if (studentCount !== null && Number(studentCount) > 0) animateStat('students', studentCount);
    };

    void loadStats();
    const activeAnimationRefs = animationRefs.current;

    return () => {
      mounted = false;
      Object.values(activeAnimationRefs).forEach((ref) => {
        if (ref) cancelAnimationFrame(ref);
      });
    };
  }, []);

  const categories = [
    { id: 'pharmacy', label: 'Pharmacy', subtitle: 'Medicines, therapeutics & dispensing', color: 'from-emerald-500 to-teal-700', icon: <Activity className="w-7 h-7 text-emerald-400" />, iconBg: 'bg-emerald-300/15', accent: 'text-emerald-200' },
    { id: 'clinical-medicine', label: 'Clinical Medicine', subtitle: 'Diagnosis, treatment & patient care', color: 'from-blue-500 to-indigo-700', icon: <Stethoscope className="w-7 h-7 text-blue-400" />, iconBg: 'bg-blue-300/15', accent: 'text-blue-200' },
    { id: 'medical-lab', label: 'Medical Laboratory', subtitle: 'Diagnostics, specimens & analysis', color: 'from-violet-500 to-purple-600', icon: <Microscope className="w-7 h-7 text-purple-400" />, iconBg: 'bg-violet-300/15', accent: 'text-violet-200' },
    { id: 'nursing', label: 'Nursing', subtitle: 'Clinical skills & patient support', color: 'from-rose-500 to-pink-700', icon: <HeartPulse className="w-7 h-7 text-rose-400" />, iconBg: 'bg-rose-300/15', accent: 'text-rose-200' },
  ];

  const statList = [
    stats.documents,
    stats.courses,
    stats.students,
    stats.ai,
  ];

  const getDisplayNumber = (key, stat) => {
    if (stats[key].loading || stats[key].number === '0') return '--';
    const targetNum = Number(stat.number) || 0;
    return key === 'ai' ? '24/7' : String(Math.round(animatedStats[key]) || targetNum) + (targetNum === 0 ? '' : '+');
  };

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
              <BookOpen className="w-8 h-8 text-white" />
            </div>
            <span className="text-3xl md:text-4xl font-extrabold text-white tracking-tight">MediDocs<span className="text-transparent bg-gradient-to-r from-emerald-400 to-teal-500 bg-clip-text">Uganda</span></span>
          </div>
          <h1 className="text-4xl md:text-6xl font-extrabold text-white mb-6 leading-tight">
            Study smarter.{' '}
            <span className="text-transparent bg-gradient-to-r from-emerald-400 via-teal-500 to-cyan-400 bg-clip-text">Pass your medical exams.</span>
          </h1>
          <p className="text-lg md:text-xl text-white/90 mb-10 max-w-2xl mx-auto leading-relaxed">
            Built for UHPAB & UVTAB students. Access course materials, quizzes, flashcards,
            and study resources for Ugandan Medicine, Nursing, and Clinical Laboratory programmes.
          </p>

          {!isAuthenticated ? (
            <div className="flex flex-col sm:flex-row gap-4 justify-center max-w-lg mx-auto mb-10 md:mb-12">
              <button
                type="button"
                onClick={onRegisterClick}
                className="hero-cta-btn flex-1 inline-flex items-center justify-center gap-2 whitespace-nowrap"
                aria-label="Create a free MediDocs account"
              >
                <Plus className="w-5 h-5 shrink-0" />
                <span>Create free account</span>
              </button>
              <button
                type="button"
                onClick={onLoginClick}
                className="hero-cta-btn flex-1 whitespace-nowrap"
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
              const key = stat.label === 'Study Materials' ? 'documents' : stat.label === 'Courses & Programs' ? 'courses' : stat.label === 'Ugandan Students' ? 'students' : 'ai';
              return (
                <div key={stat.label} className="p-8 rounded-3xl bg-white/20 border border-white/20 shadow-md hover:shadow-xl transition-all duration-300 group relative overflow-hidden">
                  <div className="absolute inset-0 bg-gradient-to-br from-white/0 to-white/10 group-hover:to-white/20 transition-colors duration-300"></div>
                  <div className="relative z-10 flex flex-col items-start">
                    <div className="w-14 h-14 rounded-2xl bg-white/30 backdrop-blur-sm flex items-center justify-center mb-6 border border-white/30 shadow-lg">
                      {stat.icon}
                    </div>
                    {stats[key].loading ? (
                      <span className="block text-4xl font-extrabold text-white animate-shimmer">--</span>
                    ) : (key !== 'ai' && Number(stat.number) === 0) ? (
                      <span className="block text-4xl font-extrabold text-white/80">—</span>
                    ) : (key !== 'ai' && Number(stat.number) === 0) ? (
                      <span className="block text-4xl font-extrabold text-white/80">—</span>
                    ) : (
                      <span className="block text-4xl font-extrabold text-white">{getDisplayNumber(key, stat)}</span>
                    )}
                    <span className="mt-4 block text-sm text-white/80 font-medium tracking-wide uppercase">{stat.label}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="max-w-7xl mx-auto mb-14">
            <div className="text-center mb-7">
              <p className="text-sm font-bold uppercase tracking-[0.22em] text-emerald-300 mb-2">Find your programme</p>
              <h2 className="text-2xl md:text-3xl font-extrabold text-white drop-shadow-md">Explore medical courses</h2>
              <p className="mt-2 text-sm sm:text-base text-white/70">Study resources tailored to your field.</p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 items-stretch gap-3 lg:gap-4">
              {categories.map((cat, index) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => onViewChange?.('courses')}
                  aria-label={`Browse ${cat.label} learning materials`}
                  style={{ animationDelay: `${index * 80}ms` }}
                  className={`group relative isolate flex h-full min-h-44 flex-col overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-br ${cat.color} p-4 text-left shadow-md shadow-slate-950/15 transition-all duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-slate-950/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 sm:min-h-48 sm:p-5`}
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
                      <ArrowRight className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" />
                    </span>
                  </div>
                </button>
              ))}
          </div>

          <p className="text-sm text-white/70">Join thousands of Ugandan medical students achieving their dreams</p>
        </div>
      </div>
      </div>
    </section>
  );
};

export default HeroSection;
