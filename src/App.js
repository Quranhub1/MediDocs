import React, { useState, useEffect } from 'react';
import './App.css';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import BottomNav from './components/BottomNav';
import MainContent from './components/MainContent';
import AdminDashboard from './components/AdminDashboard';
import SubscriptionManager from './components/SubscriptionManager';
import AdminUserRegistry from './components/AdminUserRegistry';
import UserProfile from './components/UserProfile';
import LoginModal from './components/LoginModal';
import RegisterModal from './components/RegisterModal';
import PaymentModal from './components/PaymentModal';
import ContactModal from './components/ContactModal';
import AIStudyAssistant from './components/AIStudyAssistant';
import StudyTimeTracker from './components/StudyTimeTracker';
import DashboardEnhancements, { AccessibilityControls } from './components/UIEnhancements';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { StudyProvider, useStudy } from './context/StudyContext';
import { BookmarkProvider } from './context/BookmarkContext';
import { AnomalyProvider, useAnomaly } from './context/AnomalyContext';

const PWA_PROMPT_SHOWN_KEY = 'medidocs_pwa_install_prompt_shown_v1';
const PWA_INSTALLED_KEY = 'medidocs_pwa_installed_v1';
const VIEW_STORAGE_KEY = 'medidocs_current_view';
const VALID_VIEWS = new Set(['home', 'courses', 'about', 'contact', 'privacy', 'profile', 'admin', 'semesters', 'courseunits', 'documents', 'articles']);

const SITE_URL = 'https://medidocs.onrender.com';

const VIEW_META = {
  home: {
    title: 'MediDocs Uganda | Medical Study Materials & Courses',
    description: 'MediDocs Uganda helps medical, nursing, laboratory, and health-science students study with course materials, quizzes, flashcards, clinical cases, OSCE practice, calculators, and AI-assisted learning.',
    type: 'website',
  },
  courses: {
    title: 'Courses & Study Tools | MediDocs Uganda',
    description: 'Browse medical, nursing, laboratory, and clinical medicine courses with study tools, quizzes, flashcards, and notes for Ugandan students.',
    type: 'website',
  },
  articles: {
    title: 'Medical Articles | MediDocs Uganda',
    description: 'Read medical education articles, clinical guides, and study resources written for Ugandan medical and nursing students.',
    type: 'website',
  },
  about: {
    title: 'About MediDocs Uganda',
    description: 'Learn about MediDocs Uganda, the medical education platform for Ugandan students studying medicine, nursing, and clinical laboratory technology.',
    type: 'website',
  },
  contact: {
    title: 'Contact MediDocs Uganda',
    description: 'Get in touch with MediDocs Uganda. Email kaigwaakram123@gmail.com or call +256 749 846 848.',
    type: 'website',
  },
  privacy: {
    title: 'Privacy Policy | MediDocs Uganda',
    description: 'MediDocs Uganda privacy policy - how we collect, use, and protect your personal information.',
    type: 'website',
  },
  documents: {
    title: 'Study Documents | MediDocs Uganda',
    description: 'Read online or download medical study materials, lecture notes, and past papers for Ugandan medical and nursing courses.',
    type: 'website',
  },
  semesters: {
    title: 'Semesters | MediDocs Uganda',
    description: 'Browse course semesters and units for your medical or nursing programme.',
    type: 'website',
  },
  courseunits: {
    title: 'Course Units | MediDocs Uganda',
    description: 'Browse course units and access documents, quizzes, flashcards, and notes for each unit.',
    type: 'website',
  },
  profile: {
    title: 'My Profile | MediDocs Uganda',
    description: 'Manage your MediDocs Uganda profile, subscription, and study progress.',
    type: 'website',
  },
  admin: {
    title: 'Admin Dashboard | MediDocs Uganda',
    description: 'MediDocs Uganda administrator dashboard for managing documents, users, payments, and subscriptions.',
    type: 'website',
  },
};

const getViewFromPathname = () => {
  if (typeof window === 'undefined') return 'home';
  const pathname = window.location.pathname || '/';
  const view = pathname.replace(/^\/+/, '').replace(/\/+$/, '') || 'home';
  return VALID_VIEWS.has(view) ? view : 'home';
};

// Every fresh page load starts at Home. In-app navigation can still open
// courses, documents, profiles, and other views without being reset.
const getInitialView = () => 'home';

const updatePageMeta = (view) => {
  const m = VIEW_META[view] || VIEW_META.home;
  const path = view === 'home' ? '/' : `/${view}`;
  const url = `${SITE_URL}${path}`;
  document.title = m.title;

  const setMeta = (name, value) => {
    let el = document.querySelector(`meta[name="${name}"]`);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute('name', name);
      document.head.appendChild(el);
    }
    el.setAttribute('content', value);
  };

  const setOg = (property, value) => {
    let el = document.querySelector(`meta[property="${property}"]`);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute('property', property);
      document.head.appendChild(el);
    }
    el.setAttribute('content', value);
  };

  setMeta('description', m.description);
  setOg('og:title', m.title);
  setOg('og:description', m.description);
  setOg('og:url', url);
  setOg('og:type', m.type);
  setOg('og:image', '/medidocs-icon.svg');
  setOg('og:image:alt', 'MediDocs Uganda medical education platform');
  setMeta('twitter:title', m.title);
  setMeta('twitter:description', m.description);
  setMeta('twitter:image', '/medidocs-icon.svg');
  setMeta('twitter:card', 'summary');

  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
};

function AppContent() {
  const { currentUser, isAuthenticated, userProfile, isBanned, logout, refreshUserProfile } = useAuth();
  const displayUser = isAuthenticated ? currentUser : null;
  const { checkLoginAnomaly } = useAnomaly();
  const { learningStatsByCourse, learningReviews } = useStudy();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [currentView, setCurrentView] = useState(getInitialView);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedPaymentPlan, setSelectedPaymentPlan] = useState(null);
  const [showContactModal, setShowContactModal] = useState(false);
  const [showAIChatModal, setShowAIChatModal] = useState(false);
  const [aiInitialPrompt, setAiInitialPrompt] = useState('');
  const [pwaInstallPrompt, setPwaInstallPrompt] = useState(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [installPromptSeen, setInstallPromptSeen] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;

    setIsStandalone(standalone);

    try {
      const installed = localStorage.getItem(PWA_INSTALLED_KEY) === 'true';
      const promptSeen = localStorage.getItem(PWA_PROMPT_SHOWN_KEY) === 'true';

      if (installed) {
        setIsStandalone(true);
      }
      setInstallPromptSeen(promptSeen || installed);
    } catch {
      // localStorage can be unavailable in restricted browser contexts.
    }

    const handler = (event) => {
      try {
        if (
          standalone ||
          localStorage.getItem(PWA_INSTALLED_KEY) === 'true' ||
          localStorage.getItem(PWA_PROMPT_SHOWN_KEY) === 'true'
        ) {
          return;
        }
        event.preventDefault();
        localStorage.setItem(PWA_PROMPT_SHOWN_KEY, 'true');
      } catch {
        if (standalone) return;
        event.preventDefault();
      }

      setInstallPromptSeen(true);
      setPwaInstallPrompt(event);
      setShowInstallHelp(false);
    };

    const installedHandler = () => {
      try {
        localStorage.setItem(PWA_INSTALLED_KEY, 'true');
        localStorage.setItem(PWA_PROMPT_SHOWN_KEY, 'true');
      } catch {
        // Ignore storage errors.
      }
      setPwaInstallPrompt(null);
      setShowInstallHelp(false);
      setInstallPromptSeen(true);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handler);
    window.addEventListener('appinstalled', installedHandler);

    return () => {
      window.removeEventListener('beforeinstallprompt', handler);
      window.removeEventListener('appinstalled', installedHandler);
    };
  }, []);

  useEffect(() => {
    const syncViewFromHistory = () => {
      const view = getViewFromPathname();
      setCurrentView(view);
      try {
        localStorage.setItem(VIEW_STORAGE_KEY, view);
      } catch {
        // Ignore storage errors.
      }
      updatePageMeta(view);
    };

    window.addEventListener('popstate', syncViewFromHistory);

    const initialView = getViewFromPathname();
    if (window.location.pathname !== (initialView === 'home' ? '/' : `/${initialView}`)) {
      window.history.replaceState({ view: initialView }, '', initialView === 'home' ? '/' : `/${initialView}`);
    }
    updatePageMeta(initialView);

    return () => {
      window.removeEventListener('popstate', syncViewFromHistory);
    };
  }, []);

  // Keep every normal hyperlink inside the current browser tab. Some document
  // metadata is loaded dynamically, so this guard also covers anchors created
  // after the initial render. Downloads, mail links, and phone links keep their
  // browser-native behavior.
  useEffect(() => {
    const normalizeAnchor = (anchor) => {
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.getAttribute('href') || '';
      if (!href || /^(?:mailto:|tel:|javascript:|data:|blob:)/i.test(href)) return;
      if (anchor.target && anchor.target.toLowerCase() !== '_self') {
        anchor.target = '_self';
      }
    };

    const handleClick = (event) => {
      const anchor = event.target?.closest?.('a');
      if (anchor) normalizeAnchor(anchor);
    };

    document.addEventListener('click', handleClick, true);
    document.querySelectorAll('a').forEach(normalizeAnchor);

    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          if (node.matches('a')) normalizeAnchor(node);
          node.querySelectorAll?.('a').forEach(normalizeAnchor);
        });
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      document.removeEventListener('click', handleClick, true);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (isAuthenticated && currentUser && checkLoginAnomaly) {
      checkLoginAnomaly(currentUser.email, 'unknown', navigator.userAgent);
    }
  }, [currentUser, isAuthenticated, checkLoginAnomaly]);

  const toggleSidebar = () => setIsSidebarOpen((open) => !open);
  const closeSidebar = () => setIsSidebarOpen(false);

  const handleLogout = async () => {
    await logout();
    setShowLoginModal(false);
    setShowRegisterModal(false);
    setCurrentView('home');
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, 'home');
    } catch {
      // Ignore storage errors.
    }
  };

  const handleViewChange = (viewId) => {
    if (!VALID_VIEWS.has(viewId)) return;
    setCurrentView(viewId);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, viewId);
    } catch {
      // Ignore storage errors.
    }
    updatePageMeta(viewId);
    const nextPath = viewId === 'home' ? '/' : `/${viewId}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ view: viewId }, '', nextPath);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    closeSidebar();
  };

  const handleAISearch = () => setShowAIChatModal(true);

  const openRenewal = (plan = null) => {
    setSelectedPaymentPlan(plan);
    setShowPaymentModal(true);
  };

  const installPWA = async () => {
    if (!pwaInstallPrompt) return;

    try {
      pwaInstallPrompt.prompt();
      const { outcome } = await pwaInstallPrompt.userChoice;
      setPwaInstallPrompt(null);

      if (outcome === 'accepted') {
        try {
          localStorage.setItem(PWA_INSTALLED_KEY, 'true');
          localStorage.setItem(PWA_PROMPT_SHOWN_KEY, 'true');
        } catch {
          // Ignore storage errors.
        }
        setIsStandalone(true);
        setInstallPromptSeen(true);
      }
    } catch (error) {
      console.warn('PWA installation prompt failed:', error);
      setPwaInstallPrompt(null);
    }
  };

  const canShowInstall = !isStandalone && (pwaInstallPrompt || showInstallHelp);
  const isAdminView = currentView === 'admin';

  return (
    <>
      <StudyTimeTracker />
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <div className="min-h-screen bg-gray-50 dark:bg-dark-bg pb-16 lg:pb-0 transition-colors duration-300 overflow-x-hidden">
        {isBanned && (
          <div
            className="fixed inset-0 z-50 bg-red-50 dark:bg-red-900/20 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="banned-title"
          >
            <div className="bg-white dark:bg-dark-card rounded-2xl shadow-2xl p-8 max-w-md text-center">
              <div className="text-6xl mb-4" aria-hidden="true">
                🚫
              </div>
              <h2 id="banned-title" className="text-2xl font-bold text-gray-800 dark:text-dark-text mb-2">
                Account Banned
              </h2>
              <p className="text-gray-600 dark:text-dark-muted mb-6">
                Your account has been banned. Please contact support for assistance.
              </p>
              <button onClick={handleLogout} className="touch-target px-6 py-2 bg-red-500 text-white rounded-lg">
                Logout
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-col min-h-screen">
          <Header
            user={displayUser}
            userProfile={userProfile}
            currentView={currentView}
            onViewChange={handleViewChange}
            onLoginClick={() => setShowLoginModal(true)}
            onRegisterClick={() => setShowRegisterModal(true)}
            onLogoutClick={handleLogout}
            onMenuClick={toggleSidebar}
            onAISearch={handleAISearch}
          />

          <main id="main-content" tabIndex="-1" className="flex-grow md-page-transition">
            <Sidebar
              isOpen={isSidebarOpen}
              onClose={closeSidebar}
              onHomeClick={() => handleViewChange('home')}
              onCoursesClick={() => handleViewChange('courses')}
              onAboutClick={() => handleViewChange('about')}
              onContactClick={() => handleViewChange('contact')}
              onPrivacyClick={() => handleViewChange('privacy')}
              onAdminClick={() => handleViewChange('admin')}
            />

            <div className="w-full">
              {isAdminView ? (
                <>
                  <AdminDashboard user={currentUser} onViewChange={handleViewChange} />
                  <AdminUserRegistry />
                  <SubscriptionManager />
                </>
              ) : currentView === 'profile' && displayUser ? (
                <>
                  <UserProfile
                    onViewChange={handleViewChange}
                    onLogout={handleLogout}
                    onRenew={openRenewal}
                  />
                  <AccessibilityControls />
                </>
              ) : (
                <MainContent
                  view={currentView}
                  user={currentUser}
                  userProfile={userProfile}
                  setView={handleViewChange}
                  onLoginClick={() => setShowLoginModal(true)}
                  onRegisterClick={() => setShowRegisterModal(true)}
                  onContactClick={() => setShowContactModal(true)}
                  onAIChatClick={(prompt = '') => { setAiInitialPrompt(prompt); setShowAIChatModal(true); }}
                />
              )}
            </div>
          </main>

          <BottomNav
            currentView={currentView}
            onViewChange={handleViewChange}
            user={currentUser}
            userProfile={userProfile}
          />

          <footer className="md-footer relative mt-8 overflow-hidden px-4 pb-24 pt-10 text-white sm:px-6 lg:pb-8">
            <div className="md-footer-orb md-footer-orb-one" aria-hidden="true" />
            <div className="md-footer-orb md-footer-orb-two" aria-hidden="true" />
            <div className="relative mx-auto max-w-7xl">
              <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-[1.15fr_0.8fr_1.05fr] lg:gap-12">
                <div className="md-footer-enter">
                  <div className="flex items-center gap-3">
                    <span className="md-footer-logo flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-xl font-black text-white" aria-hidden="true">M</span>
                    <div>
                      <p className="text-xl font-extrabold tracking-tight text-white">MediDocs <span className="text-emerald-300">Uganda</span></p>
                      <p className="mt-1 text-sm text-emerald-50/75">Medical learning, made easier.</p>
                    </div>
                  </div>
                  <p className="mt-5 max-w-sm text-sm leading-6 text-slate-300">A better place to learn, revise, and grow in your medical journey.</p>
                  <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-emerald-300/20 bg-white/5 px-3 py-1.5 text-xs font-semibold text-emerald-100">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-300" aria-hidden="true" />
                    Built for health-science learners
                  </div>
                </div>

                <div className="md-footer-enter md-footer-delay-one">
                  <h2 className="mb-4 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">Explore</h2>
                  <nav aria-label="Footer navigation" className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                    <button onClick={() => handleViewChange('home')} className="md-footer-link text-left">Home</button>
                    <button onClick={() => handleViewChange('courses')} className="md-footer-link text-left">Courses</button>
                    <button onClick={() => handleViewChange('about')} className="md-footer-link text-left">About us</button>
                    <button onClick={() => handleViewChange('contact')} className="md-footer-link text-left">Contact</button>
                    <button onClick={() => handleViewChange('privacy')} className="md-footer-link text-left">Privacy</button>
                  </nav>
                </div>

                <div className="md-footer-enter md-footer-delay-two">
                  <h2 className="mb-4 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">Get in touch</h2>
                  <div className="space-y-3">
                    <a href="mailto:kaigwaakram123@gmail.com" className="md-footer-contact group flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.045] p-3.5 transition-all duration-300 hover:border-emerald-300/50 hover:bg-emerald-400/10">
                      <span className="md-footer-contact-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-400/15 text-emerald-300" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-slate-400">Email support</span>
                        <span className="mt-1 block break-all text-sm font-semibold text-white group-hover:text-emerald-200">kaigwaakram123@gmail.com</span>
                      </span>
                      <svg viewBox="0 0 24 24" className="ml-auto mt-1 h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-1 group-hover:text-emerald-300" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                    </a>
                    <a href="https://wa.me/256749846848" target="_self" rel="noopener noreferrer" aria-label="Chat with MediDocs on WhatsApp" className="md-footer-contact group flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.045] p-3.5 transition-all duration-300 hover:border-green-300/50 hover:bg-green-400/10">
                      <span className="md-footer-contact-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-green-400/15 text-green-300" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M20.5 11.8a8.4 8.4 0 0 1-12.4 7.4L3 20l.9-4.8A8.4 8.4 0 1 1 20.5 11.8Z"/><path d="M8.8 8.1c.2-.5.5-.5.8-.5h.4c.2 0 .3.1.4.4l.7 1.6c.1.2.1.4-.1.6l-.5.6c-.2.2-.2.4 0 .6.4.7 1 1.3 1.7 1.7.2.1.4.1.6-.1l.6-.7c.2-.2.4-.2.6-.1l1.5.7c.3.1.4.3.4.5 0 .4-.2 1.1-.7 1.5-.5.5-1.2.7-1.8.6-1-.2-2.2-.8-3.3-1.8-1.2-1.1-2-2.5-2.2-3.4-.2-.7 0-1.4.5-1.9.2-.2.4-.3.4-.3Z"/></svg>
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-slate-400">WhatsApp support</span>
                        <span className="mt-1 block text-sm font-semibold text-white group-hover:text-green-200">Chat with us · +256 749 846 848</span>
                      </span>
                      <svg viewBox="0 0 24 24" className="ml-auto mt-1 h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-1 group-hover:text-green-300" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                    </a>
                    <a href="tel:+256749846848" className="md-footer-contact group flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.045] p-3.5 transition-all duration-300 hover:border-amber-300/50 hover:bg-amber-400/10" aria-label="Call MediDocs support at +256 749 846 848">
                      <span className="md-footer-contact-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 11.2 19a19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7l.5 3a2 2 0 0 1-.6 1.9L7.1 10.5a16 16 0 0 0 6.4 6.4l1.9-1.9a2 2 0 0 1 1.9-.6l3 .5a2 2 0 0 1 1.7 2Z"/></svg>
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-slate-400">Direct call</span>
                        <span className="mt-1 block text-sm font-semibold text-white group-hover:text-amber-200">+256 749 846 848</span>
                      </span>
                      <svg viewBox="0 0 24 24" className="ml-auto mt-1 h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-1 group-hover:text-amber-300" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                    </a>
                    <button type="button" onClick={() => setShowContactModal(true)} className="md-footer-contact group flex w-full items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.045] p-3.5 text-left transition-all duration-300 hover:border-cyan-300/50 hover:bg-cyan-400/10">
                      <span className="md-footer-contact-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-400/15 text-cyan-300" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 8.7 3.9a8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z"/></svg>
                      </span>
                      <span>
                        <span className="block text-xs font-medium text-slate-400">Contact form</span>
                        <span className="mt-1 block text-sm font-semibold text-white group-hover:text-cyan-200">Send us a message</span>
                      </span>
                      <svg viewBox="0 0 24 24" className="ml-auto mt-1 h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-1 group-hover:text-cyan-300" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                    </button>
                  </div>
                </div>
              </div>

              <div className="mt-9 flex flex-col gap-3 border-t border-white/10 pt-5 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
                <p>© {new Date().getFullYear()} MediDocs Uganda. All rights reserved.</p>
                <p className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-emerald-300" aria-hidden="true" /> Made to support your learning journey.</p>
              </div>
            </div>
          </footer>
        </div>

        {currentView === 'courses' && displayUser && <DashboardEnhancements userProfile={userProfile} />}

        <LoginModal
          show={showLoginModal}
          onClose={() => setShowLoginModal(false)}
          onSwitchToRegister={() => {
            setShowLoginModal(false);
            setShowRegisterModal(true);
          }}
          onSwitchToLogin={() => {
            setShowRegisterModal(false);
            setShowLoginModal(true);
          }}
        />

        <RegisterModal
          show={showRegisterModal}
          onClose={() => setShowRegisterModal(false)}
          onSwitchToLogin={() => {
            setShowRegisterModal(false);
            setShowLoginModal(true);
          }}
        />

        <PaymentModal
          show={showPaymentModal}
          selectedPlan={selectedPaymentPlan}
          onClose={() => setShowPaymentModal(false)}
          onPaymentSuccess={async () => {
            await refreshUserProfile();
          }}
        />

        <ContactModal show={showContactModal} onClose={() => setShowContactModal(false)} />
        <AIStudyAssistant
          show={showAIChatModal}
          onClose={() => setShowAIChatModal(false)}
          user={currentUser}
          userProfile={userProfile}
          learningStatsByCourse={learningStatsByCourse}
          learningReviews={learningReviews}
          initialPrompt={aiInitialPrompt}
        />

        <button
          type="button"
          onClick={() => setShowAIChatModal(true)}
          className="md-ai-fab touch-target fixed z-40 rounded-full flex items-center justify-center"
          aria-label="Open AI study assistant"
          title="AI Study Assistant"
        >
          <svg
            className="md-ai-icon"
            width="30"
            height="30"
            viewBox="0 0 48 48"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path d="M24 8V5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            <circle cx="24" cy="4" r="2.5" fill="currentColor" />
            <rect x="8" y="11" width="32" height="28" rx="9" stroke="currentColor" strokeWidth="3" />
            <circle cx="18" cy="24" r="3" fill="currentColor" />
            <circle cx="30" cy="24" r="3" fill="currentColor" />
            <path
              d="M16 31C18.2 33.2 20.8 34 24 34C27.2 34 29.8 33.2 32 31"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path d="M8 22H5M43 22H40" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            <path d="M13 39L10 42M35 39L38 42" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span className="md-ai-spark" aria-hidden="true">✦</span>
        </button>

        {canShowInstall && (
          <div
            className="fixed top-4 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] sm:w-96 bg-white dark:bg-dark-card rounded-xl shadow-2xl p-4 z-[60] border border-gray-200 dark:border-dark-border"
            role="dialog"
            aria-label="Install MediDocs"
          >
            <div className="flex items-start gap-3">
              <img src="/medidocs-icon.svg" alt="MediDocs app icon" className="w-12 h-12 rounded-xl flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-bold text-gray-900 dark:text-dark-text">Install MediDocs</p>
                <p className="text-xs text-gray-600 dark:text-dark-muted mt-1">
                  Install MediDocs as an app for a cleaner, standalone experience.
                </p>
              </div>
            </div>

            {pwaInstallPrompt ? (
              <div className="flex gap-2 mt-4">
                <button
                  onClick={installPWA}
                  className="touch-target flex-1 px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700"
                >
                  Install App
                </button>
                <button
                  onClick={() => setPwaInstallPrompt(null)}
                  className="touch-target px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-dark-text rounded-lg text-sm"
                >
                  Close
                </button>
              </div>
            ) : (
              <div className="mt-4 rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
                <p className="text-xs font-semibold text-gray-800 dark:text-dark-text">Add MediDocs from your browser</p>
                <p className="text-xs text-gray-600 dark:text-dark-muted mt-1">
                  Use your browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </p>
                <button
                  onClick={() => {
                    setShowInstallHelp(false);
                    setInstallPromptSeen(true);
                    try {
                      localStorage.setItem(PWA_PROMPT_SHOWN_KEY, 'true');
                    } catch {
                      // Ignore storage errors.
                    }
                  }}
                  className="touch-target mt-3 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {!isStandalone && !installPromptSeen && !pwaInstallPrompt && !showInstallHelp && (
          <button
            onClick={() => {
              setShowInstallHelp(true);
              setInstallPromptSeen(true);
              try {
                localStorage.setItem(PWA_PROMPT_SHOWN_KEY, 'true');
              } catch {
                // Ignore storage errors.
              }
            }}
            className="touch-target fixed top-4 left-1/2 -translate-x-1/2 z-40 px-3 py-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg shadow-lg text-xs font-semibold text-gray-700 dark:text-dark-text"
            aria-label="Show instructions to install MediDocs"
          >
            Install MediDocs
          </button>
        )}
      </div>
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <ToastProvider>
          <StudyProvider>
            <BookmarkProvider>
              <AnomalyProvider>
                <AppContent />
              </AnomalyProvider>
            </BookmarkProvider>
          </StudyProvider>
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}

export default App;
