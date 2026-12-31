import BackgroundImages from './components/BackgroundImages';
import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Mail, Phone, MapPin } from 'lucide-react';
import './App.css';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import BottomNav from './components/BottomNav';
import MainContent from './components/MainContent';
import AdSensePlacement from './components/AdSensePlacement';
import AdminDashboard from './components/AdminDashboard';
import SubscriptionManager from './components/SubscriptionManager';
import AdminUserRegistry from './components/AdminUserRegistry';
import UserProfile from './components/UserProfile';
import LoginModal from './components/LoginModal';
import RegisterModal from './components/RegisterModal';
import PaymentModal from './components/PaymentModal';
import SubscriptionApprovalCelebration from './components/SubscriptionApprovalCelebration';
import ContactModal from './components/ContactModal';
import AIStudyAssistant from './components/AIStudyAssistant';
import StudyTimeTracker from './components/StudyTimeTracker';
import DashboardEnhancements, { AccessibilityControls } from './components/UIEnhancements';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { StudyProvider, useStudy } from './context/StudyContext';
import { BookmarkProvider } from './context/BookmarkContext';

const PWA_PROMPT_SHOWN_KEY = 'medidocs_pwa_install_prompt_shown_v1';
const PWA_INSTALLED_KEY = 'medidocs_pwa_installed_v1';
const VIEW_STORAGE_KEY = 'medidocs_current_view';
const VALID_VIEWS = new Set(['home', 'courses', 'about', 'contact', 'privacy', 'knowledge', 'profile', 'admin', 'semesters', 'courseunits', 'documents']);

const SITE_URL = (process.env.REACT_APP_SITE_URL || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/$/, '');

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
  about: {
    title: 'About MediDocs Uganda',
    description: 'Learn about MediDocs Uganda, the medical education platform for Ugandan students studying medicine, nursing, and clinical laboratory technology.',
    type: 'website',
  },
  contact: {
    title: 'Contact MediDocs Uganda',
    description: 'Get in touch with MediDocs Uganda using the contact details published on our website.',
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

// Resolve the active application view from the URL on both fresh loads and reloads.
const getInitialView = () => getViewFromPathname();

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
  // Admin and account pages are application surfaces, not public search results.
  setMeta('robots', ['admin', 'profile'].includes(view) ? 'noindex, nofollow' : 'index, follow');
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
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, isAuthenticated, userProfile, isBanned, isAdmin, logout, refreshUserProfile } = useAuth();
  const displayUser = isAuthenticated ? currentUser : null;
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
  const [siteContact, setSiteContact] = useState({ email: '', phone: '' });

  useEffect(() => {
    let active = true;
    fetch('/api/site-config')
      .then((response) => {
        if (!response.ok) throw new Error('Site configuration unavailable');
        return response.json();
      })
      .then((config) => {
        if (!active) return;
        setSiteContact({
          email: typeof config.email === 'string' ? config.email.trim() : '',
          phone: typeof config.phone === 'string' ? config.phone.trim() : '',
        });
      })
      .catch((error) => {
        console.warn('[SiteConfig] Could not load contact details:', error.message);
      });
    return () => { active = false; };
  }, []);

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
    const requestedView = getViewFromPathname();
    const normalizedPath = requestedView === 'home' ? '/' : `/${requestedView}`;

    // Unknown paths resolve safely to the home route. Valid deep links remain
    // intact, so refreshing /semesters or /documents no longer resets the view.
    if (window.location.pathname !== normalizedPath) {
      navigate('/', { replace: true });
      return;
    }

    setCurrentView(requestedView);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, requestedView);
    } catch {
      // Ignore storage errors.
    }
    updatePageMeta(requestedView);
  }, [location.pathname, location.key, navigate]);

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

  const toggleSidebar = () => setIsSidebarOpen((open) => !open);
  const closeSidebar = () => setIsSidebarOpen(false);

  const handleLogout = async () => {
    await logout();
    setShowLoginModal(false);
    setShowRegisterModal(false);
    setCurrentView('home');
    navigate('/', { replace: true });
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
    const nextPath = viewId === 'home' ? '/' : `/${viewId}`;
    if (window.location.pathname !== nextPath) {
      navigate(nextPath);
    } else {
      updatePageMeta(viewId);
    }
    // Avoid animated scrolling while the route content changes; it can look like a page flash on mobile.
    window.scrollTo({ top: 0, behavior: 'auto' });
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
  const useStarfieldBackground = ['courses', 'semesters', 'courseunits', 'documents'].includes(currentView);

  return (
    <>
      <StudyTimeTracker />
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <div className="medidocs-app-shell min-h-screen pb-16 lg:pb-0">
        <BackgroundImages variant={useStarfieldBackground ? 'starfield' : 'carousel'} />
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
              onKnowledgeClick={() => handleViewChange('knowledge')}
              onAdminClick={() => handleViewChange('admin')}
              onLoginClick={() => { closeSidebar(); setShowLoginModal(true); }}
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
            {(currentView === 'home' || currentView === 'courses') && (
              <AdSensePlacement slot={process.env.REACT_APP_ADSENSE_CONTENT_SLOT} />
            )}
          </main>

          <BottomNav
            currentView={currentView}
            onViewChange={handleViewChange}
            user={currentUser}
            userProfile={userProfile}
          />

          <footer className="md-footer relative overflow-hidden px-4 sm:px-6 py-6 sm:py-7 text-white">
            <div className="md-footer-orb md-footer-orb-one" aria-hidden="true" />
            <div className="md-footer-orb md-footer-orb-two" aria-hidden="true" />
            <div className="relative mx-auto max-w-7xl md-footer-enter">
              <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-3">
                  <span className="md-footer-logo flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg font-black text-white" aria-hidden="true">M</span>
                  <div className="min-w-0">
                    <p className="text-base font-extrabold tracking-tight text-white">MediDocs <span className="text-emerald-300">Uganda</span></p>
                    <p className="text-xs text-slate-300">Medical learning, made easier.</p>
                  </div>
                </div>

                <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                  <button onClick={() => handleViewChange('home')} className="md-footer-link">Home</button>
                  <button onClick={() => handleViewChange('courses')} className="md-footer-link">Courses</button>
                  <button onClick={() => handleViewChange('about')} className="md-footer-link">About</button>
                  <button onClick={() => handleViewChange('contact')} className="md-footer-link">Contact</button>
                  <button onClick={() => handleViewChange('privacy')} className="md-footer-link">Privacy</button>
                  <button onClick={() => handleViewChange('knowledge')} className="md-footer-link">Knowledge Centre</button>
                </nav>

                <div>
                  <h4 className="font-bold text-lg mb-4">Contact</h4>
                  <ul className="space-y-3 text-sm">
                    <li className="flex items-center gap-3">
                      <Mail className="w-5 h-5 text-emerald-400 shrink-0" aria-hidden="true" />
                      {siteContact.email ? <a className="text-emerald-100 hover:text-white break-all" href={"mailto:" + siteContact.email}>{siteContact.email}</a> : <span className="text-slate-300">Email not configured</span>}
                    </li>
                    <li className="flex items-center gap-3">
                      <svg className="w-5 h-5 text-green-500 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.08 0C5.5 0 .14 5.35.14 11.94c0 2.1.55 4.16 1.6 5.98L.04 24l6.23-1.63a11.9 11.9 0 0 0 5.8 1.48h.01c6.58 0 11.94-5.36 11.94-11.94 0-3.19-1.24-6.19-3.5-8.43ZM12.08 21.8h-.01a9.9 9.9 0 0 1-5.04-1.38l-.36-.21-3.7.97.99-3.6-.24-.37a9.88 9.88 0 0 1-1.52-5.27c0-5.46 4.44-9.9 9.9-9.9a9.82 9.82 0 0 1 7 2.9 9.82 9.82 0 0 1 2.9 7c0 5.46-4.45 9.9-9.92 9.9Zm5.43-7.42c-.3-.15-1.77-.87-2.04-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.95 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.47-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.49s1.07 2.89 1.22 3.09c.15.2 2.1 3.2 5.08 4.49.71.31 1.27.49 1.7.63.71.23 1.35.2 1.86.12.57-.08 1.77-.72 2.02-1.42.25-.7.25-1.3.17-1.42-.07-.13-.27-.2-.57-.35Z"/></svg>
                      {siteContact.phone ? <a className="text-emerald-100 hover:text-white" href={"https://wa.me/" + siteContact.phone.replace(/\D/g, '')} target="_self" rel="noreferrer">Chat on WhatsApp</a> : <span className="text-slate-300">WhatsApp not configured</span>}
                    </li>
                    <li className="flex items-center gap-3">
                      <Phone className="w-5 h-5 text-amber-500 shrink-0" aria-hidden="true" />
                      {siteContact.phone ? <a className="text-emerald-100 hover:text-white" href={"tel:" + siteContact.phone}>{siteContact.phone.replace(/^\+256/, '0')}</a> : <span className="text-slate-300">Phone not configured</span>}
                    </li>
                    <li className="flex items-center gap-3">
                      <MapPin className="w-5 h-5 text-slate-400 shrink-0" aria-hidden="true" />
                      <span className="text-emerald-100">Kampala, Uganda</span>
                    </li>
                  </ul>
                </div>
              </div>

              <div className="mt-5 flex flex-col gap-2 border-t border-white/10 pt-4 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
                <p>© {new Date().getFullYear()} MediDocs Uganda. All rights reserved.</p>
                <p className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-300" aria-hidden="true" /> Built for your learning journey.</p>
                <p>Developed by <a href="https://joestechnologies.linkpc.net" target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline-offset-4 hover:underline focus-visible:underline">Joes Technologies</a></p>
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

        <SubscriptionApprovalCelebration
          userId={currentUser?.uid}
          userProfile={userProfile}
          isAuthenticated={isAuthenticated}
          isAdmin={isAdmin}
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
              <AppContent />
            </BookmarkProvider>
          </StudyProvider>
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}

export default App;
