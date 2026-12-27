import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  browserLocalPersistence
} from 'firebase/auth';
import { auth } from '../firebase';

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

const restoreAdminState = async (user) => {
  if (!user) return { isAdmin: false };

  try {
    const token = await user.getIdToken();
    const response = await fetch('/api/admin/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });

    if (!response.ok) {
      console.warn('Admin status check failed:', response.status);
      return { isAdmin: false };
    }

    const data = await response.json();
    return {
      isAdmin: data.isAdmin === true,
      profile: data.profile || null
    };
  } catch (error) {
    console.warn('Unable to restore admin state:', error);
    return { isAdmin: false };
  }
};

export const AuthProvider = ({ children }) => {
  const [currentUser, setCurrentUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [userProfile, setUserProfile] = useState(null);
  const [isBanned, setIsBanned] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!auth) {
      console.warn('Firebase not initialized - skipping auth state listener');
      setLoading(false);
      return;
    }

    let active = true;

    const initializeAuth = async () => {
      try {
        // Explicitly persist the Firebase session across hard refreshes and browser restarts.
        await setPersistence(auth, browserLocalPersistence);
      } catch (error) {
        console.warn('Could not enable local Firebase auth persistence:', error);
      }

      const unsubscribe = onAuthStateChanged(auth, async (user) => {
        if (!active) return;
        setCurrentUser(user);
        setIsBanned(false);
        setIsAdmin(false);

        if (user?.isAnonymous) {
          // Match Studypedia's startup model: establish a Firebase Auth
          // identity before any Firestore-dependent UI is allowed to run.
          // Anonymous users can access public resource data and collection
          // queries that require request.auth, but must not create user-scoped
          // study data or receive a Firestore profile read.
          setUserProfile(null);
          setIsBanned(false);
          setIsAdmin(false);
          if (active) setLoading(false);
          return;
        }

        if (user) {
          try {
            // The server is authoritative for admin identity. It re-applies lifetime
            // admin fields in Firestore, so a hard refresh cannot downgrade the account.
            const adminState = await restoreAdminState(user);
            if (!active) return;
            setIsAdmin(adminState.isAdmin);

            const token = await user.getIdToken();
            const response = await fetch('/api/profile', { headers: { Authorization: `Bearer ${token}` } });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success) throw new Error(result.error || 'Profile request failed');
            if (!active) return;
            const profile = result.profile || adminState.profile || null;
            setUserProfile(profile);
            setIsBanned(!!profile?.banned);
          } catch (error) {
            console.error('Error fetching user profile:', error);
            if (!active) return;
            setUserProfile(null);
            setIsBanned(false);
          }
        } else {
          setUserProfile(null);
          setIsBanned(false);
          try {
            console.info('[AUTH] No Firebase user; establishing anonymous session before rendering app data.');
            await signInAnonymously(auth);
            // onAuthStateChanged will run again with the anonymous user and
            // finish startup there. Do not mark auth ready prematurely.
            return;
          } catch (error) {
            if (error?.code === 'auth/admin-restricted-operation') {
              // Anonymous auth is disabled in this Firebase project. Public
              // content can still render; account-only features stay gated.
              console.info('[AUTH] Anonymous sign-in is disabled in Firebase Authentication; continuing without an anonymous session.');
            } else {
              console.warn('[AUTH] Anonymous sign-in unavailable:', error?.message || error);
            }
          }
        }

        if (active) setLoading(false);
      });

      return unsubscribe;
    };

    let unsubscribe;
    initializeAuth().then((cleanup) => {
      unsubscribe = cleanup;
    });

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // D1 profiles are read through the authenticated backend API. Refreshes are
  // explicit after account actions; no client-side database credentials are used.


  const register = async (email, password, name, phone = '') => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;
      
      const idToken = await user.getIdToken();
      const profileResponse = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ name, phone })
      });
      const profileResult = await profileResponse.json().catch(() => ({}));
      if (!profileResponse.ok || !profileResult.success) throw new Error(profileResult.error || 'Could not create account profile');
      setUserProfile(profileResult.profile || null);
      
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/notify/email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
          },
          body: JSON.stringify({
            to: 'kaigwaakram123@gmail.com',
            eventType: 'User Signup',
            userName: name
          })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.warn('Signup email notification failed:', data.error || response.statusText);
        }
      } catch (emailError) {
        console.error('Failed to send signup notification email:', emailError);
      }
      
      return { success: true, user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const login = async (email, password) => {
    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);

      // Update last-login metadata in D1; authentication remains successful
      // if this non-critical profile update is temporarily unavailable.
      try {
        const idToken = await userCredential.user.getIdToken();
        const response = await fetch('/api/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ lastLoginAt: true })
        });
        if (response.ok) {
          const result = await response.json().catch(() => ({}));
          if (result.profile) setUserProfile(result.profile);
        } else {
          console.warn('Could not record user last login:', response.status);
        }
      } catch (trackingError) {
        console.error('Could not record user last login:', trackingError);
      }

      try {
        const idToken = await userCredential.user.getIdToken();
        const response = await fetch('/api/notify/email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
          },
          body: JSON.stringify({
            to: 'kaigwaakram123@gmail.com',
            eventType: 'User Login',
            userName: userCredential.user.displayName || 'User'
          })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.warn('Login email notification failed:', data.error || response.statusText);
        }
      } catch (emailError) {
        console.error('Failed to send login notification email:', emailError);
      }
      
      return { success: true, user: userCredential.user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const logout = async () => {
    try {
      // Close the analytics session while the Firebase ID token is still valid.
      // The tracker cleanup is retained as a fallback for tab closes/navigation.
      const user = auth?.currentUser;
      if (user && !user.isAnonymous) {
        const storageKey = `medidocs_activity_session_${user.uid}`;
        let sessionId = '';
        try { sessionId = window.sessionStorage.getItem(storageKey) || ''; } catch {}
        if (sessionId) {
          try {
            const token = await user.getIdToken();
            const response = await fetch('/api/activity/session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ action: 'end', sessionId }),
              keepalive: true
            });
            if (!response.ok) {
              const result = await response.json().catch(() => ({}));
              console.warn('[ACTIVITY] Logout event was not accepted:', result.error || response.status);
            } else {
              console.info('[ACTIVITY] Logout event recorded.');
            }
          } catch (trackingError) {
            console.warn('[ACTIVITY] Could not record logout before sign-out:', trackingError?.message || trackingError);
          }
        }
      }
      await signOut(auth);
      setUserProfile(null);
      setIsBanned(false);
      setIsAdmin(false);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const resetPassword = async (email) => {
    try {
      await sendPasswordResetEmail(auth, email);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const createUser = async (email, password, name, phone = '') => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;
      
      const idToken = await user.getIdToken();
      const profileResponse = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ name, phone })
      });
      const profileResult = await profileResponse.json().catch(() => ({}));
      if (!profileResponse.ok || !profileResult.success) throw new Error(profileResult.error || 'Could not create account profile');
      setUserProfile(profileResult.profile || null);
      
      return { success: true, user: userCredential.user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const banUser = async (userId, banned) => {
    try {
      const nextBannedState = !banned;
      const token = await currentUser?.getIdToken();
      if (!token) throw new Error('Administrator session is required');
      const updateResponse = await fetch('/api/admin/user-profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ uid: userId, patch: { banned: nextBannedState } })
      });
      const updateResult = await updateResponse.json().catch(() => ({}));
      if (!updateResponse.ok || !updateResult.success) throw new Error(updateResult.error || 'Could not update user status');
      try {
        const token = await currentUser?.getIdToken();
        if (token) {
          const response = await fetch('/api/admin/audit-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              action: nextBannedState ? 'user.banned' : 'user.unbanned',
              targetType: 'user',
              targetId: userId
            })
          });
          if (!response.ok) console.warn('[ADMIN_AUDIT] User status change was not recorded.');
        }
      } catch (auditError) {
        console.warn('[ADMIN_AUDIT] Could not record user status change:', auditError?.message || auditError);
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const updateUserSubscription = async (userId, subscriptionData) => {
    try {
      const token = await currentUser?.getIdToken();
      if (!token) throw new Error('Administrator session is required');
      const response = await fetch('/api/admin/user-profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ uid: userId, patch: subscriptionData })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Could not update subscription');
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const refreshUserProfile = async () => {
    if (!auth || !currentUser) return null;
    try {
      const adminState = await restoreAdminState(currentUser);
      setIsAdmin(adminState.isAdmin);

      const token = await currentUser.getIdToken();
      const response = await fetch('/api/profile', { headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Profile request failed');
      const profile = result.profile || adminState.profile || null;
      setUserProfile(profile);
      setIsBanned(!!profile?.banned);
      return profile;
    } catch (error) {
      console.error('Error refreshing user profile:', error);
    }
    return null;
  };

  const value = {
    currentUser,
    isAuthenticated: !!currentUser && !currentUser.isAnonymous,
    userProfile,
    isBanned,
    isAdmin,
    refreshUserProfile,
    register,
    login,
    logout,
    resetPassword,
    createUser,
    banUser,
    updateUserSubscription,
    loading
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
